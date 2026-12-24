/** Issue and void: the two changes of status, each posting to the client ledger. */
import type {
  ComputedInvoice,
  InvoiceDocumentType,
  InvoiceDto,
  InvoiceIssueWarning,
  IssuedInvoiceDto,
  IssueInvoiceRequest,
  VoidInvoiceRequest,
} from '@qrew/contracts';
import { AppError, ConflictError, ValidationError } from '../../../shared/errors.js';
import { addCalendarDays, getTodayDateString } from '../../../shared/timezone.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { PERMISSIONS } from '../../authz/index.js';
import type { OfficeRef } from '../../commerce/index.js';
import type { InvoiceRecord } from '../domain/invoices.js';
import { assertFileClient, loadInvoiceFile } from './invoice-file.js';
import { takeInvoiceNumber } from './invoice-numbers.js';
import {
  assertVersion,
  compute,
  demand,
  type InvoiceOfficeDecision,
  type InvoiceUseCaseDeps,
  type RequirePermission,
  readClient,
  readInvoice,
  readTemplateRows,
  recordAudit,
  toDto,
} from './invoices.js';
import { invoiceNumberLockKey } from './office-locks.js';
import { assertDueDate, requireComputed, requireTotalNotNegative } from './rules.js';

const SOURCE = 'invoice';

/** Today's date in office time (`Asia/Dhaka` until offices have their own time zone). */
export function officeToday(deps: InvoiceUseCaseDeps): string {
  return getTodayDateString((deps.now ?? (() => new Date()))());
}

/**
 * Posts one invoice movement on a client the caller has locked. An estimate, a free-standing
 * invoice and a zero total post nothing. It posts whether or not the office has `finances` switched on, so the balance
 * is right if it is switched on later.
 */
export async function postToLedger(
  deps: InvoiceUseCaseDeps,
  decision: InvoiceOfficeDecision,
  entry: {
    readonly kind: 'charge' | 'charge_reversal';
    readonly invoice: Pick<InvoiceRecord, 'id' | 'clientId' | 'currency' | 'inOfficeCurrency'> & {
      readonly documentType: InvoiceDocumentType;
    };
    /** The invoice total; the sign follows from the kind. */
    readonly totalMinor: number;
    readonly occurredOn: string;
    readonly reason?: string;
  },
  tx: TransactionContext,
): Promise<void> {
  const { invoice } = entry;
  if (invoice.documentType === 'estimate') return;
  if (!invoice.clientId || entry.totalMinor === 0) return;
  await deps.ledgerService.post(tx, decision.scope, {
    clientId: invoice.clientId,
    currency: invoice.inOfficeCurrency ? null : invoice.currency,
    kind: entry.kind,
    amountMinor: entry.kind === 'charge' ? entry.totalMinor : -entry.totalMinor,
    occurredOn: entry.occurredOn,
    reason: entry.reason ?? null,
    sourceType: SOURCE,
    sourceId: invoice.id,
    createdBy: decision.actorMembershipId,
  });
}

/** What is worth saying about an issue without refusing it. */
function issueWarnings(invoice: InvoiceRecord, computed: ComputedInvoice): InvoiceIssueWarning[] {
  const warnings: InvoiceIssueWarning[] = [];
  if (!invoice.clientId && !invoice.recipientName) warnings.push('NO_RECIPIENT');
  if (computed.sections.every((section) => section.rows.length === 0)) warnings.push('NO_LINES');
  if (computed.totalMinor === 0) warnings.push('ZERO_TOTAL');
  return warnings;
}

export class IssueInvoiceUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  async execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly invoiceId: string;
    readonly request: IssueInvoiceRequest;
    readonly requirePermission: RequirePermission;
  }): Promise<IssuedInvoiceDto> {
    const { decision, invoiceId, request } = input;
    const { deps } = this;
    const typed = request.number;
    /* Checked before the transaction, which must not wait for a second connection. */
    if (typed !== undefined) {
      await demand(input.requirePermission, PERMISSIONS.OFFICE_INVOICE_NUMBER_TYPE);
    }
    /* One issue at a time per office, so a typed and a counted number cannot collide. */
    const lock = invoiceNumberLockKey(decision.scope.officeId);
    return deps.unitOfWork.executeWithAdvisoryLock(lock, async (tx) => {
      /* First, so a relabel waits for this and cannot deadlock with it. */
      await deps.officeSettings.lockCurrencyForRead(decision.scope as OfficeRef, tx);
      const invoice = await readInvoice(deps, decision, invoiceId, tx);
      if (invoice.status !== 'draft') {
        throw new ConflictError('INVOICE_NOT_DRAFT', 'Only a draft invoice can be issued');
      }
      assertVersion(invoice, request.lockVersion);

      const today = officeToday(deps);
      const issueDate = request.issueDate ?? today;
      if (issueDate > today) {
        throw new ValidationError('Request validation failed', [
          { field: 'issueDate', message: 'The issue date cannot be in the future' },
        ]);
      }
      const dueDate =
        invoice.dueDays === null ? invoice.dueDate : addCalendarDays(issueDate, invoice.dueDays);
      assertDueDate(issueDate, dueDate);
      const file = await loadInvoiceFile(deps, decision, invoice, tx);
      /* The file may have moved to another client since the draft was made. */
      if (file) assertFileClient(file.record, invoice.clientId);
      /* Locks the client, so the balance and the printed values cannot move under the issue. */
      const client = await readClient(deps, decision, invoice.clientId, { choosing: false, tx });
      const dated = { ...invoice, issueDate, dueDate };
      /* Refuse before a number is taken; it is taken last. */
      const templateRows = await readTemplateRows(deps, decision, invoice, tx);
      requireComputed(compute(dated, client, templateRows, file?.values));

      let issuedNumber = typed;
      if (issuedNumber === undefined) {
        const template = await deps.templates.findTemplate(decision.scope, invoice.templateId, tx);
        if (!template) throw new Error('An invoice has no template');
        const series = template.numberSeriesId
          ? await deps.templates.findSeries(decision.scope, template.numberSeriesId, tx)
          : null;
        /* The issue date is the office's date, and picks the year and month of the number. */
        issuedNumber = await takeInvoiceNumber(deps, decision.scope, template, 'issued', tx, {
          now: new Date(`${issueDate}T00:00:00Z`),
          fileNo: file?.record.displayNumber,
          series,
        });
      } else {
        const holder = await deps.invoices.findByIssuedNumber(decision.scope, issuedNumber, tx);
        if (holder) throw numberTaken(issuedNumber, holder);
      }
      const result = compute({ ...dated, issuedNumber }, client, templateRows, file?.values);
      const computed = requireComputed(result);
      requireTotalNotNegative(computed.totalMinor);

      const saved = await deps.invoices.updateInvoice(
        decision.scope,
        invoiceId,
        {
          status: 'issued',
          issuedNumber,
          issueDate,
          dueDate,
          dueDays: null,
          computedSnapshot: computed,
          totalMinor: computed.totalMinor,
        },
        tx,
      );
      await deps.invoices.insertRevision(
        {
          ...decision.scope,
          invoiceId,
          revisionNo: 0,
          document: saved.document,
          computedSnapshot: computed,
          totalMinor: computed.totalMinor,
          reason: null,
          authorId: decision.actorMembershipId,
        },
        tx,
      );
      await postToLedger(
        deps,
        decision,
        {
          kind: 'charge',
          invoice: saved,
          totalMinor: computed.totalMinor,
          occurredOn: issueDate,
        },
        tx,
      );
      const audit = { issuedNumber, issueDate, ...(typed ? { numberTyped: true } : {}) };
      await recordAudit(deps, decision, 'issue', saved, audit, tx);
      const dto = await toDto(deps, decision, saved, client, tx);
      return {
        ...dto,
        formulaWarnings: result.formulaWarnings,
        warnings: issueWarnings(saved, computed),
      };
    });
  }
}

function numberTaken(
  number: string,
  holder: { readonly id: string; readonly draftNumber: string },
): AppError {
  return new AppError({
    code: 'INVOICE_NUMBER_TAKEN',
    message: `Number ${number} is already used by invoice ${holder.draftNumber}`,
    statusCode: 409,
    exposeMessage: true,
    details: [{ field: 'number', message: holder.id, code: 'INVOICE_ID' }],
  });
}

export class VoidInvoiceUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly invoiceId: string;
    readonly request: VoidInvoiceRequest;
  }): Promise<InvoiceDto> {
    const { decision, invoiceId, request } = input;
    const { deps } = this;
    return deps.unitOfWork.execute(async (tx) => {
      /* First, so a relabel waits for this and cannot deadlock with it. */
      await deps.officeSettings.lockCurrencyForRead(decision.scope as OfficeRef, tx);
      /* The row lock makes the second of two voids see the first. */
      const invoice = await readInvoice(deps, decision, invoiceId, tx);
      if (invoice.status === 'void') {
        throw new AppError({
          code: 'INVOICE_ALREADY_VOID',
          message: 'This invoice is already void',
          statusCode: 409,
          exposeMessage: true,
        });
      }
      assertVersion(invoice, request.lockVersion);
      const file = await loadInvoiceFile(deps, decision, invoice, tx);
      const client = await readClient(deps, decision, invoice.clientId, { choosing: false, tx });

      /* A draft gets its snapshot now, so what its VOID copy prints is frozen too. */
      const templateRows = await readTemplateRows(deps, decision, invoice, tx);
      const computed =
        invoice.computedSnapshot ?? compute(invoice, client, templateRows, file?.values).computed;
      const saved = await deps.invoices.updateInvoice(
        decision.scope,
        invoiceId,
        {
          status: 'void',
          voidReason: request.reason,
          voidedAt: new Date(),
          voidedBy: decision.actorMembershipId,
          computedSnapshot: computed,
          /* A file draft that does not compute shows 0, so that is what stays. */
          totalMinor: computed?.totalMinor ?? (file ? 0 : invoice.totalMinor),
        },
        tx,
      );
      if (invoice.status === 'issued') {
        await postToLedger(
          deps,
          decision,
          {
            kind: 'charge_reversal',
            invoice,
            totalMinor: invoice.totalMinor,
            occurredOn: officeToday(deps),
            reason: request.reason,
          },
          tx,
        );
      }
      await recordAudit(
        deps,
        decision,
        'void',
        saved,
        {
          previousStatus: invoice.status,
          issuedNumber: saved.issuedNumber,
          reason: request.reason,
        },
        tx,
      );
      return toDto(deps, decision, saved, client, tx);
    });
  }
}
