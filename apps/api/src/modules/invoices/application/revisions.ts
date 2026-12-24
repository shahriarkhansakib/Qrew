/** Editing an issued invoice: each saved edit is one numbered revision with a reason. */
import { isDeepStrictEqual } from 'node:util';
import type {
  ComputedInvoice,
  CreateInvoiceRevisionRequest,
  InvoiceDifference,
  InvoiceDto,
  InvoiceRevisionDto,
  InvoiceRevisionListDto,
  InvoiceRevisionListItemDto,
  InvoiceRevisionPreviewDto,
  PreviewInvoiceRevisionRequest,
} from '@qrew/contracts';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { CustomerRecord, OfficeRef } from '../../commerce/index.js';
import { classifyInvoiceChanges } from '../domain/changes.js';
import { frozenValues } from '../domain/compute.js';
import type { InvoiceFile } from '../domain/file-values.js';
import type { InvoiceRecord, InvoiceRevisionRecord } from '../domain/invoices.js';
import { describeDifferences, describeMoves } from '../domain/upgrade.js';
import { loadInvoiceFile, officeCurrencyOf } from './invoice-file.js';
import {
  applyRequest,
  assertVersion,
  CHANGE_PERMISSIONS,
  compute,
  demand,
  type InvoiceOfficeDecision,
  type InvoiceUseCaseDeps,
  type RequirePermission,
  readClient,
  readInvoice,
  readTemplateRows,
  recordAudit,
  type TemplateRows,
  toDto,
} from './invoices.js';
import { officeToday, postToLedger } from './issue.js';
import { invoicePermission } from './kind-permissions.js';
import { assertDueDate, requireComputed, requireTotalNotNegative } from './rules.js';

function assertIssued(invoice: InvoiceRecord): void {
  if (invoice.status !== 'issued') {
    throw new ConflictError('INVOICE_NOT_ISSUED', 'Only an issued invoice can be revised');
  }
}

function printedOf(invoice: InvoiceRecord): ComputedInvoice {
  if (!invoice.computedSnapshot) throw new Error('An issued invoice has no snapshot');
  return invoice.computedSnapshot;
}

/** The issued invoice with a submitted body applied; client, number and issue date stay. */
function applyRevision(stored: InvoiceRecord, request: PreviewInvoiceRevisionRequest) {
  if (stored.clientId && request.recipientName !== null) {
    throw new ValidationError('Request validation failed', [
      { field: 'recipientName', message: 'The invoice has a client; it takes no recipient name' },
    ]);
  }
  const { refreshHeader: _refresh, reason: _reason, ...editable } = request;
  const next = applyRequest(stored, {
    ...editable,
    clientId: stored.clientId,
    issueDate: stored.issueDate,
  });
  assertDueDate(next.issueDate, next.dueDate);
  return next;
}

/** Which keys the edit needs beyond `revise.values`, which the route already checked. */
async function authorizeRevision(
  stored: InvoiceRecord,
  request: PreviewInvoiceRevisionRequest,
  requirePermission: RequirePermission,
): Promise<ReadonlySet<string>> {
  const changes = classifyInvoiceChanges(stored.document, applyRevision(stored, request).document);
  for (const change of changes) {
    if (change === 'values') continue;
    await demand(requirePermission, invoicePermission(stored.kind, 'reviseStructure'));
    await demand(requirePermission, CHANGE_PERMISSIONS[change]);
  }
  return changes;
}

function computeRevision(
  stored: InvoiceRecord,
  officeCurrency: string,
  request: PreviewInvoiceRevisionRequest,
  client: CustomerRecord | null,
  templateRows: TemplateRows,
  file: InvoiceFile | null,
) {
  const applied = applyRevision(stored, request);
  /* An office-currency invoice reprints in the currency the office has now (ADR-0011 §7). */
  const next = applied.inOfficeCurrency ? { ...applied, currency: officeCurrency } : applied;
  const frozen = request.refreshHeader
    ? undefined
    : frozenValues(stored.document, next.document, printedOf(stored));
  return { next, result: compute(next, client, templateRows, file, frozen) };
}

/** The expense totals that would change; a cell or a row shows the rest. */
function expenseDifferences(
  stored: InvoiceRecord,
  computed: ComputedInvoice | null,
): InvoiceDifference[] {
  const before = printedOf(stored).expenseValues ?? {};
  return Object.entries(computed?.expenseValues ?? {}).flatMap(([token, after]) =>
    before[token] === undefined || before[token] === after
      ? []
      : [
          {
            kind: 'changed' as const,
            target: 'field' as const,
            id: null,
            label: token,
            before: before[token],
            after,
          },
        ],
  );
}

/** What a revision can edit, besides what it prints. */
const editableOf = (invoice: InvoiceRecord) => ({
  document: invoice.document,
  headerValues: invoice.headerValues,
  recipientName: invoice.recipientName,
  dueDate: invoice.dueDate,
  paymentTerms: invoice.paymentTerms,
  exchangeRate: invoice.exchangeRate,
  currency: invoice.currency,
});

const FIELDS = [
  ['billedTo', 'Billed to'],
  ['currency', 'Currency'],
  ['dueDate', 'Due date'],
  ['paymentTerms', 'Payment terms'],
  ['exchangeRate', 'Exchange rate'],
] as const;

function fieldDifferences(
  stored: InvoiceRecord,
  next: InvoiceRecord,
  computed: ComputedInvoice | null,
): InvoiceDifference[] {
  const printed = printedOf(stored);
  const after = {
    billedTo: computed ? computed.billedTo : (next.recipientName ?? printed.billedTo),
    currency: computed ? computed.currency : next.currency,
    dueDate: next.dueDate,
    paymentTerms: next.paymentTerms,
    exchangeRate: next.exchangeRate,
  };
  return FIELDS.flatMap(([field, label]) =>
    printed[field] === after[field]
      ? []
      : [
          {
            kind: 'changed' as const,
            target: 'field' as const,
            id: null,
            label,
            before: printed[field],
            after: after[field],
          },
        ],
  );
}

export class PreviewInvoiceRevisionUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  async execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly invoiceId: string;
    readonly request: PreviewInvoiceRevisionRequest;
    readonly requirePermission: RequirePermission;
  }): Promise<InvoiceRevisionPreviewDto> {
    const { decision, request } = input;
    const stored = await readInvoice(this.deps, decision, input.invoiceId);
    assertIssued(stored);
    assertVersion(stored, request.lockVersion);
    await authorizeRevision(stored, request, input.requirePermission);
    const file = await loadInvoiceFile(this.deps, decision, stored);
    const client = await readClient(this.deps, decision, stored.clientId, { choosing: false });
    const officeCurrency = await officeCurrencyOf(this.deps, decision);
    const values = file?.values ?? null;
    const applied = applyRevision(stored, request);
    const templateRows = await readTemplateRows(this.deps, decision, applied);
    const { next, result } = computeRevision(
      stored,
      officeCurrency,
      request,
      client,
      templateRows,
      values,
    );
    const before = {
      document: stored.document,
      headerValues: stored.headerValues,
      computed: printedOf(stored),
    };
    const after = {
      document: next.document,
      headerValues: next.headerValues,
      computed: result.computed,
    };
    return {
      ...result,
      differences: [
        ...describeDifferences(before, after),
        ...describeMoves(before, after),
        ...fieldDifferences(stored, next, result.computed),
        ...expenseDifferences(stored, result.computed),
      ],
    };
  }
}

export class CreateInvoiceRevisionUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  async execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly invoiceId: string;
    readonly request: CreateInvoiceRevisionRequest;
    readonly requirePermission: RequirePermission;
  }): Promise<InvoiceDto> {
    const { decision, invoiceId, request } = input;
    const { deps } = this;

    /*
     * As on a draft save: permissions are checked before the transaction, and `lockVersion` again
     * under the lock, so what was authorized is what gets saved.
     */
    const before = await readInvoice(deps, decision, invoiceId);
    assertIssued(before);
    assertVersion(before, request.lockVersion);
    const changes = await authorizeRevision(before, request, input.requirePermission);

    return deps.unitOfWork.execute(async (tx) => {
      /* First, so a relabel waits for this and cannot deadlock with it. */
      await deps.officeSettings.lockCurrencyForRead(decision.scope as OfficeRef, tx);
      const stored = await readInvoice(deps, decision, invoiceId, tx);
      assertIssued(stored);
      assertVersion(stored, request.lockVersion);
      const file = await loadInvoiceFile(deps, decision, stored, tx);
      const client = await readClient(deps, decision, stored.clientId, { choosing: false, tx });
      const officeCurrency = await officeCurrencyOf(deps, decision, tx);
      const values = file?.values ?? null;
      const applied = applyRevision(stored, request);
      const templateRows = await readTemplateRows(deps, decision, applied, tx);
      const { next, result } = computeRevision(
        stored,
        officeCurrency,
        request,
        client,
        templateRows,
        values,
      );
      const computed = requireComputed(result);
      requireTotalNotNegative(computed.totalMinor);
      /* The snapshot was read back from JSON, so compare like with like. */
      if (
        isDeepStrictEqual(editableOf(stored), editableOf(next)) &&
        isDeepStrictEqual(printedOf(stored), JSON.parse(JSON.stringify(computed)))
      ) {
        throw new ConflictError('INVOICE_REVISION_NO_CHANGES', 'Nothing was changed');
      }

      const revisionNo = stored.revisionNo + 1;
      const saved = await deps.invoices.updateInvoice(
        decision.scope,
        invoiceId,
        {
          ...editableOf(next),
          computedSnapshot: computed,
          totalMinor: computed.totalMinor,
          revisionNo,
        },
        tx,
      );
      await deps.invoices.insertRevision(
        {
          ...decision.scope,
          invoiceId,
          revisionNo,
          document: saved.document,
          computedSnapshot: computed,
          totalMinor: computed.totalMinor,
          reason: request.reason,
          authorId: decision.actorMembershipId,
        },
        tx,
      );
      if (computed.totalMinor !== stored.totalMinor) {
        const movement = {
          invoice: stored,
          occurredOn: officeToday(deps),
          reason: request.reason,
        };
        await postToLedger(
          deps,
          decision,
          { ...movement, kind: 'charge_reversal', totalMinor: stored.totalMinor },
          tx,
        );
        await postToLedger(
          deps,
          decision,
          { ...movement, kind: 'charge', totalMinor: computed.totalMinor },
          tx,
        );
      }
      await recordAudit(
        deps,
        decision,
        'revise',
        saved,
        {
          revisionNo,
          reason: request.reason,
          refreshHeader: request.refreshHeader,
          changes: [...changes],
          previousTotalMinor: stored.totalMinor,
        },
        tx,
      );
      const dto = await toDto(deps, decision, saved, client, tx);
      return { ...dto, formulaWarnings: result.formulaWarnings };
    });
  }
}

function toListItem(revision: InvoiceRevisionRecord): InvoiceRevisionListItemDto {
  return {
    id: revision.id,
    invoiceId: revision.invoiceId,
    revisionNo: revision.revisionNo,
    reason: revision.reason,
    totalMinor: revision.totalMinor,
    authorId: revision.authorId,
    createdAt: revision.createdAt.toISOString(),
  };
}

export const revisionNotFound = () =>
  new NotFoundError('INVOICE_REVISION_NOT_FOUND', 'The invoice has no such revision');

export class ListInvoiceRevisionsUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  async execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly invoiceId: string;
  }): Promise<InvoiceRevisionListDto> {
    await readInvoice(this.deps, input.decision, input.invoiceId);
    const revisions = await this.deps.invoices.listRevisions(input.decision.scope, input.invoiceId);
    return { items: revisions.map(toListItem) };
  }
}

export class GetInvoiceRevisionUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  async execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly invoiceId: string;
    readonly revisionNo: number;
  }): Promise<InvoiceRevisionDto> {
    await readInvoice(this.deps, input.decision, input.invoiceId);
    const revision = await this.deps.invoices.findRevision(
      input.decision.scope,
      input.invoiceId,
      input.revisionNo,
    );
    if (!revision) throw revisionNotFound();
    return {
      ...toListItem(revision),
      document: revision.document,
      computed: revision.computedSnapshot,
    };
  }
}
