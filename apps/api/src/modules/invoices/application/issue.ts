/** Issue and void: the two changes of status, each posting to the client ledger. */
import type { InvoiceDto, IssueInvoiceRequest, VoidInvoiceRequest } from '@qrew/contracts';
import { AppError, ConflictError, ValidationError } from '../../../shared/errors.js';
import { getTodayDateString } from '../../../shared/timezone.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { assertFileClient, loadInvoiceFile } from './invoice-file.js';
import { takeInvoiceNumber } from './invoice-numbers.js';
import {
  assertVersion,
  compute,
  type InvoiceOfficeDecision,
  type InvoiceUseCaseDeps,
  readClient,
  readInvoice,
  recordAudit,
  toDto,
} from './invoices.js';
import { assertDueDate, requireComputed, requireTotalNotNegative } from './rules.js';

const SOURCE = 'invoice';

/** Today's date in office time (`Asia/Dhaka` until offices have their own time zone). */
export function officeToday(deps: InvoiceUseCaseDeps): string {
  return getTodayDateString((deps.now ?? (() => new Date()))());
}

/**
 * Posts one invoice movement on a client the caller has locked. A free-standing invoice and a zero
 * total post nothing. It posts whether or not the office has `finances` switched on, so the balance
 * is right if it is switched on later.
 */
export async function postToLedger(
  deps: InvoiceUseCaseDeps,
  decision: InvoiceOfficeDecision,
  entry: {
    readonly kind: 'charge' | 'charge_reversal';
    readonly clientId: string | null;
    readonly invoiceId: string;
    /** The invoice total; the sign follows from the kind. */
    readonly totalMinor: number;
    readonly occurredOn: string;
    readonly reason?: string;
  },
  tx: TransactionContext,
): Promise<void> {
  if (!entry.clientId || entry.totalMinor === 0) return;
  await deps.ledgerService.post(tx, decision.scope, {
    clientId: entry.clientId,
    kind: entry.kind,
    amountMinor: entry.kind === 'charge' ? entry.totalMinor : -entry.totalMinor,
    occurredOn: entry.occurredOn,
    reason: entry.reason ?? null,
    sourceType: SOURCE,
    sourceId: entry.invoiceId,
    createdBy: decision.actorMembershipId,
  });
}

export class IssueInvoiceUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly invoiceId: string;
    readonly request: IssueInvoiceRequest;
  }): Promise<InvoiceDto> {
    const { decision, invoiceId, request } = input;
    const { deps } = this;
    return deps.unitOfWork.execute(async (tx) => {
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
      assertDueDate(issueDate, invoice.dueDate);
      const file = await loadInvoiceFile(deps, decision, invoice, tx);
      /* The file may have moved to another client since the draft was made. */
      if (file) assertFileClient(file.record, invoice.clientId);
      /* Locks the client, so the balance and the printed values cannot move under the issue. */
      const client = await readClient(deps, decision, invoice.clientId, { choosing: false, tx });
      const dated = { ...invoice, issueDate };
      /* Refuse before a number is taken; it is taken last. */
      requireComputed(compute(dated, client, file?.values));

      const template = await deps.templates.findTemplate(decision.scope, invoice.templateId, tx);
      if (!template) throw new Error('An invoice has no template');
      /* The numbering service works in UTC, so it gets the issue date and not the clock. */
      const issuedNumber = await takeInvoiceNumber(deps, decision.scope, template, 'issued', tx, {
        now: new Date(`${issueDate}T00:00:00Z`),
        fileNo: file?.record.displayNumber,
      });
      const computed = requireComputed(compute({ ...dated, issuedNumber }, client, file?.values));
      requireTotalNotNegative(computed.totalMinor);

      const saved = await deps.invoices.updateInvoice(
        decision.scope,
        invoiceId,
        {
          status: 'issued',
          issuedNumber,
          issueDate,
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
          clientId: saved.clientId,
          invoiceId,
          totalMinor: computed.totalMinor,
          occurredOn: issueDate,
        },
        tx,
      );
      await recordAudit(deps, decision, 'issue', saved, { issuedNumber, issueDate }, tx);
      return toDto(deps, decision, saved, client, tx);
    });
  }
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
      const computed = invoice.computedSnapshot ?? compute(invoice, client, file?.values).computed;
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
            clientId: invoice.clientId,
            invoiceId,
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
