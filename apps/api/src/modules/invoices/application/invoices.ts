/** Draft invoices: list, read, create, edit, preview and move to a newer template version. */
import {
  type ApplyInvoiceTemplateUpgradeRequest,
  AVAILABLE_INVOICE_KINDS,
  type ComputedInvoice,
  type CreateInvoiceRequest,
  type InvoiceDocument,
  InvoiceDocumentSchema,
  type InvoiceDto,
  type InvoiceListDto,
  type InvoiceListItemDto,
  type InvoicePreviewDto,
  type InvoiceTemplateUpgradeDto,
  type ListInvoicesQuery,
  type UpdateInvoiceRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors.js';
import { addCalendarDays, getTodayDateString } from '../../../shared/timezone.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import {
  type AuthorizationDecision,
  type OfficeId,
  PERMISSIONS,
  type Permission,
  type TenantId,
} from '../../authz/index.js';
import {
  type CustomerRecord,
  type CustomerRepositoryPort,
  type OfficeRef,
  type OfficeSettingsRepositoryPort,
  officeSettingsNotFound,
} from '../../commerce/index.js';
import type { LedgerService } from '../../finances/index.js';
import type { NumberingService } from '../../numbering/index.js';
import type { TenancyRepositoryPort } from '../../tenancy/index.js';
import {
  classifyInvoiceChanges,
  findLockedRowChange,
  type InvoiceChangeKind,
  normalizeDocument,
} from '../domain/changes.js';
import { computeInvoice, type FrozenClient, keepInputValues } from '../domain/compute.js';
import type { InvoiceRendererPort, InvoiceRenderMeta } from '../domain/invoice-renderer.js';
import type {
  InvoiceRecord,
  InvoiceRepositoryPort,
  PublishedTemplateReaderPort,
  PublishedVersionRecord,
} from '../domain/invoices.js';
import { describeDifferences, upgradeDocument } from '../domain/upgrade.js';
import { takeInvoiceNumber } from './invoice-numbers.js';

export type InvoiceOfficeDecision = AuthorizationDecision<{
  readonly kind: 'office';
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}>;

export interface InvoiceUseCaseDeps {
  readonly invoices: InvoiceRepositoryPort;
  readonly templates: PublishedTemplateReaderPort;
  readonly customers: Pick<CustomerRepositoryPort, 'findCustomer' | 'findCustomerNamesByIds'>;
  readonly officeSettings: Pick<OfficeSettingsRepositoryPort, 'lockCurrencyForRead'>;
  readonly numbering: Pick<NumberingService, 'take'>;
  readonly offices: Pick<TenancyRepositoryPort, 'findOfficeById'>;
  readonly renderer: InvoiceRendererPort;
  readonly ledgerService: Pick<LedgerService, 'post'>;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
  /** The clock; replaced in tests. */
  readonly now?: () => Date;
}

/** Throws `403` unless the actor also holds `permission` in this office. */
export type RequirePermission = (permission: Permission) => Promise<void>;

/** `values` needs only the route's own `update` key. */
export const CHANGE_PERMISSIONS: Readonly<
  Record<Exclude<InvoiceChangeKind, 'values'>, Permission>
> = {
  'rows.reserved': PERMISSIONS.OFFICE_INVOICE_ROWS_RESERVED,
  'rows.custom': PERMISSIONS.OFFICE_INVOICE_ROWS_CUSTOM,
  'rows.arrange': PERMISSIONS.OFFICE_INVOICE_ROWS_ARRANGE,
  'structure.formulas': PERMISSIONS.OFFICE_INVOICE_STRUCTURE_FORMULAS,
  'structure.sections': PERMISSIONS.OFFICE_INVOICE_STRUCTURE_SECTIONS,
  'structure.columns': PERMISSIONS.OFFICE_INVOICE_STRUCTURE_COLUMNS,
};

const invoiceNotFound = () =>
  new NotFoundError('INVOICE_NOT_FOUND', 'Invoice was not found in this office');

function assertDraft(invoice: InvoiceRecord): void {
  if (invoice.status !== 'draft') {
    throw new ConflictError('INVOICE_NOT_DRAFT', 'Only a draft invoice can be changed here');
  }
}

export function assertVersion(invoice: InvoiceRecord, lockVersion: number): void {
  if (invoice.lockVersion !== lockVersion) {
    throw new ConflictError(
      'INVOICE_VERSION_CONFLICT',
      'The invoice was changed by someone else; reload it and try again',
    );
  }
}

export async function demand(require: RequirePermission, permission: Permission): Promise<void> {
  try {
    await require(permission);
  } catch (error) {
    if (error instanceof ForbiddenError && error.code === 'FORBIDDEN') {
      throw new ForbiddenError('FORBIDDEN', `Missing permission: ${permission}`);
    }
    throw error;
  }
}

function clientFields(document: InvoiceDocument): string[] {
  return document.header.cells.flatMap((cell) =>
    cell.source.kind === 'client' ? [cell.source.field] : [],
  );
}

export async function readInvoice(
  deps: InvoiceUseCaseDeps,
  decision: InvoiceOfficeDecision,
  invoiceId: string,
  tx?: TransactionContext,
): Promise<InvoiceRecord> {
  const invoice = await deps.invoices.findInvoice(decision.scope, invoiceId, tx);
  if (!invoice) throw invoiceNotFound();
  return invoice;
}

/** A client of this office; a newly chosen one must be active. */
export async function readClient(
  deps: InvoiceUseCaseDeps,
  decision: InvoiceOfficeDecision,
  clientId: string | null,
  options: { readonly choosing: boolean; readonly tx?: TransactionContext },
): Promise<CustomerRecord | null> {
  if (!clientId) return null;
  const client = await deps.customers.findCustomer(
    decision.scope as OfficeRef,
    clientId,
    options.tx,
  );
  if (!client) {
    throw new NotFoundError('CLIENT_NOT_FOUND', 'Client was not found in this office');
  }
  if (options.choosing && client.status === 'archived') {
    throw new ConflictError('RECORD_ARCHIVED', 'Cannot invoice an archived client');
  }
  return client;
}

/** An issued or void invoice says what was printed, whatever the client is called now. */
function toListItem(invoice: InvoiceRecord, clientName: string | null): InvoiceListItemDto {
  const snapshot = invoice.computedSnapshot;
  return {
    id: invoice.id,
    kind: invoice.kind,
    templateId: invoice.templateId,
    status: invoice.status,
    draftNumber: invoice.draftNumber,
    issuedNumber: invoice.issuedNumber,
    clientId: invoice.clientId,
    recipientName: invoice.recipientName,
    billedTo: snapshot
      ? snapshot.billedTo
      : ((invoice.status === 'void' ? null : clientName) ?? invoice.recipientName),
    totalMinor: invoice.totalMinor,
    currency: invoice.currency,
    issueDate: invoice.issueDate,
    dueDate: invoice.dueDate,
    revisionNo: invoice.revisionNo,
    createdAt: invoice.createdAt.toISOString(),
    updatedAt: invoice.updatedAt.toISOString(),
  };
}

/** Everything `computeInvoice` needs from a stored or about-to-be-stored invoice. */
type Computable = Pick<
  InvoiceRecord,
  | 'document'
  | 'headerValues'
  | 'recipientName'
  | 'draftNumber'
  | 'issuedNumber'
  | 'issueDate'
  | 'dueDate'
  | 'paymentTerms'
  | 'exchangeRate'
  | 'currency'
>;

export function compute(invoice: Computable, client: CustomerRecord | null, frozen?: FrozenClient) {
  return computeInvoice({
    ...invoice,
    client,
    number: invoice.issuedNumber ?? invoice.draftNumber,
    frozen,
  });
}

/**
 * A draft is computed; an issued or void invoice says only what was stored. A draft voided with
 * formula errors has no snapshot, and is not computed afterwards.
 */
export function printedOrComputed(invoice: InvoiceRecord, client: CustomerRecord | null) {
  return invoice.status === 'draft'
    ? compute(invoice, client)
    : { computed: invoice.computedSnapshot, problems: [] };
}

/** The names a PDF prints beside the computed invoice; read live. */
export async function renderMeta(
  deps: InvoiceUseCaseDeps,
  decision: InvoiceOfficeDecision,
  invoice: InvoiceRecord,
  computed: ComputedInvoice,
  revisionNo: number,
  tx?: TransactionContext,
): Promise<InvoiceRenderMeta> {
  const { tenantId, officeId } = decision.scope;
  const office = await deps.offices.findOfficeById(tenantId, officeId, tx);
  const template = await deps.templates.findTemplate(decision.scope, invoice.templateId, tx);
  if (!office || !template) throw new Error('An invoice has no office or template');
  return {
    officeName: office.name,
    templateName: template.name,
    number: invoice.issuedNumber ?? invoice.draftNumber,
    status: invoice.status,
    issueDate: computed.issueDate,
    dueDate: computed.dueDate,
    paymentTerms: computed.paymentTerms,
    revisionNo,
    voidReason: invoice.voidReason,
  };
}

export async function toDto(
  deps: InvoiceUseCaseDeps,
  decision: InvoiceOfficeDecision,
  invoice: InvoiceRecord,
  client: CustomerRecord | null,
  tx?: TransactionContext,
): Promise<InvoiceDto> {
  const { computed, problems } = printedOrComputed(invoice, client);
  const pdfWarnings = computed
    ? deps.renderer.unsupportedTextFields(
        computed,
        await renderMeta(deps, decision, invoice, computed, invoice.revisionNo, tx),
      )
    : [];
  return {
    ...toListItem(invoice, client?.name ?? null),
    templateVersionId: invoice.templateVersionId,
    templateVersionNo: invoice.templateVersionNo,
    document: invoice.document,
    headerValues: invoice.headerValues,
    computed,
    problems,
    paymentTerms: invoice.paymentTerms,
    exchangeRate: invoice.exchangeRate,
    lockVersion: invoice.lockVersion,
    voidReason: invoice.voidReason,
    voidedAt: invoice.voidedAt?.toISOString() ?? null,
    voidedBy: invoice.voidedBy,
    pdfWarnings,
  };
}

export function recordAudit(
  deps: InvoiceUseCaseDeps,
  decision: InvoiceOfficeDecision,
  action: 'create' | 'update' | 'template_upgrade' | 'issue' | 'revise' | 'void',
  invoice: InvoiceRecord,
  metadata: Record<string, unknown>,
  tx: TransactionContext,
): Promise<void> {
  return deps.auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId: decision.scope.tenantId,
      officeId: decision.scope.officeId,
      scopeType: 'office',
      action: `office.invoice.${action}`,
      targetType: 'invoice',
      targetId: invoice.id,
      metadata: {
        actorKind: decision.actorKind,
        actorMembershipId: decision.actorMembershipId,
        draftNumber: invoice.draftNumber,
        totalMinor: invoice.totalMinor,
        ...metadata,
      },
    },
    tx,
  );
}

export class ListInvoicesUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  async execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly query: ListInvoicesQuery;
  }): Promise<InvoiceListDto> {
    const { decision, query } = input;
    const { items, totalItems } = await this.deps.invoices.listInvoices(decision.scope, query);
    const names = await this.deps.customers.findCustomerNamesByIds(decision.scope as OfficeRef, [
      ...new Set(items.flatMap((invoice) => invoice.clientId ?? [])),
    ]);
    return {
      items: items.map((invoice) =>
        toListItem(invoice, (invoice.clientId && names.get(invoice.clientId)) || null),
      ),
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }
}

export class GetInvoiceUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  async execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly invoiceId: string;
  }): Promise<InvoiceDto> {
    const invoice = await readInvoice(this.deps, input.decision, input.invoiceId);
    const client = await readClient(this.deps, input.decision, invoice.clientId, {
      choosing: false,
    });
    return toDto(this.deps, input.decision, invoice, client);
  }
}

export class CreateInvoiceUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  async execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly request: CreateInvoiceRequest;
  }): Promise<InvoiceDto> {
    const { decision, request } = input;
    const { templates, officeSettings, invoices, unitOfWork } = this.deps;
    return unitOfWork.execute(async (tx) => {
      const template = await templates.findTemplate(decision.scope, request.templateId, tx);
      if (!template) {
        throw new NotFoundError(
          'INVOICE_TEMPLATE_NOT_FOUND',
          'Invoice template was not found in this office',
        );
      }
      if (template.status === 'archived') {
        throw new ConflictError('INVOICE_TEMPLATE_ARCHIVED', 'The template is archived');
      }
      if (!(AVAILABLE_INVOICE_KINDS as readonly string[]).includes(template.kind)) {
        throw new ValidationError(`Invoices of kind ${template.kind} are not available yet`);
      }
      const version = await templates.findLatestVersion(decision.scope, template.id, tx);
      if (!version) {
        throw new ConflictError(
          'INVOICE_TEMPLATE_NOT_PUBLISHED',
          'Publish the template before creating an invoice from it',
        );
      }
      const client = await readClient(this.deps, decision, request.clientId ?? null, {
        choosing: true,
        tx,
      });
      const currency = await officeSettings.lockCurrencyForRead(decision.scope as OfficeRef, tx);
      if (!currency) {
        throw officeSettingsNotFound();
      }
      const number = await takeInvoiceNumber(this.deps, decision.scope, template, 'draft', tx);

      /* A copy of the version's document: rows are the template's, the catalog is `reserved`. */
      const document: InvoiceDocument = {
        ...version.document,
        sections: version.document.sections.map((section) => ({
          ...section,
          rows: section.rows.map((row) => ({ ...row, origin: 'template' as const })),
        })),
        reservedRows: version.document.reservedRows.map((row) => ({
          ...row,
          origin: 'reserved' as const,
        })),
      };
      const draft = {
        document,
        headerValues: {},
        recipientName: request.recipientName ?? null,
        draftNumber: number,
        issuedNumber: null,
        issueDate: null,
        dueDate:
          template.defaultDueDays === null
            ? null
            : addCalendarDays(getTodayDateString(), template.defaultDueDays),
        paymentTerms: template.defaultPaymentTerms,
        exchangeRate: null,
        currency,
      };
      const invoice = await invoices.insertInvoice(
        {
          ...decision.scope,
          kind: template.kind,
          templateId: template.id,
          templateVersionId: version.id,
          draftNumber: number,
          clientId: client?.id ?? null,
          recipientName: draft.recipientName,
          document,
          totalMinor: compute(draft, client).computed?.totalMinor ?? 0,
          currency,
          dueDate: draft.dueDate,
          paymentTerms: draft.paymentTerms,
        },
        tx,
      );
      await recordAudit(this.deps, decision, 'create', invoice, { templateId: template.id }, tx);
      return toDto(this.deps, decision, invoice, client, tx);
    });
  }
}

/** The stored invoice with a submitted body applied: what a save writes and a preview computes. */
export function applyRequest(stored: InvoiceRecord, request: UpdateInvoiceRequest) {
  const document = normalizeDocument(stored.document, request.document);
  /* The catalog is put back from the stored document, so ids are checked again. */
  const checked = InvoiceDocumentSchema.safeParse(document);
  if (!checked.success) {
    throw new ValidationError(
      'Request validation failed',
      checked.error.issues.map((issue) => ({
        field: ['document', ...issue.path].join('.'),
        message: issue.message,
      })),
    );
  }
  if (findLockedRowChange(stored.document, document)) {
    throw new AppError({
      code: 'INVOICE_ROW_LOCKED',
      message: 'The values of a locked row cannot be changed',
      statusCode: 422,
    });
  }
  return {
    ...stored,
    document,
    headerValues: keepInputValues(document, request.headerValues),
    clientId: request.clientId,
    recipientName: request.recipientName,
    issueDate: request.issueDate,
    dueDate: request.dueDate,
    paymentTerms: request.paymentTerms,
    exchangeRate: request.exchangeRate,
  };
}

export class UpdateInvoiceUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  async execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly invoiceId: string;
    readonly request: UpdateInvoiceRequest;
    readonly requirePermission: RequirePermission;
  }): Promise<InvoiceDto> {
    const { decision, invoiceId, request, requirePermission } = input;

    /*
     * Permissions are checked outside the write transaction, which would otherwise need a second
     * database connection. `lockVersion` is checked again under the lock, so what was authorized
     * is what gets saved.
     */
    const before = await readInvoice(this.deps, decision, invoiceId);
    assertDraft(before);
    assertVersion(before, request.lockVersion);
    const changes = classifyInvoiceChanges(before.document, applyRequest(before, request).document);
    for (const change of changes) {
      if (change !== 'values') await demand(requirePermission, CHANGE_PERMISSIONS[change]);
    }

    return this.deps.unitOfWork.execute(async (tx) => {
      const stored = await readInvoice(this.deps, decision, invoiceId, tx);
      assertDraft(stored);
      assertVersion(stored, request.lockVersion);
      const next = applyRequest(stored, request);
      const client = await readClient(this.deps, decision, next.clientId, {
        choosing: next.clientId !== stored.clientId,
        tx,
      });
      const saved = await this.deps.invoices.updateInvoice(
        decision.scope,
        invoiceId,
        {
          document: next.document,
          headerValues: next.headerValues,
          clientId: next.clientId,
          recipientName: next.recipientName,
          issueDate: next.issueDate,
          dueDate: next.dueDate,
          paymentTerms: next.paymentTerms,
          exchangeRate: next.exchangeRate,
          totalMinor: compute(next, client).computed?.totalMinor ?? 0,
        },
        tx,
      );
      await recordAudit(
        this.deps,
        decision,
        'update',
        saved,
        { changes: [...changes], previousTotalMinor: stored.totalMinor },
        tx,
      );
      return toDto(this.deps, decision, saved, client, tx);
    });
  }
}

export class PreviewInvoiceUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  async execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly invoiceId: string;
    readonly request: UpdateInvoiceRequest;
    readonly requirePermission: RequirePermission;
  }): Promise<InvoicePreviewDto> {
    const stored = await readInvoice(this.deps, input.decision, input.invoiceId);
    assertDraft(stored);
    const next = applyRequest(stored, input.request);
    /*
     * Reading invoices does not open the client list: another client, or a client field the
     * invoice does not show yet, needs the key that saving it would need.
     */
    if (next.clientId !== stored.clientId) {
      await demand(input.requirePermission, PERMISSIONS.OFFICE_INVOICE_GENERAL_UPDATE);
    }
    const shown = new Set(clientFields(stored.document));
    if (clientFields(next.document).some((field) => !shown.has(field))) {
      await demand(input.requirePermission, PERMISSIONS.OFFICE_INVOICE_STRUCTURE_SECTIONS);
    }
    const client = await readClient(this.deps, input.decision, next.clientId, {
      choosing: next.clientId !== stored.clientId,
    });
    return compute(next, client);
  }
}

function buildUpgrade(
  invoice: InvoiceRecord,
  client: CustomerRecord | null,
  version: PublishedVersionRecord,
) {
  /* Nothing newer: the invoice stays as it is, edits of its structure included. */
  const newer = version.versionNo > invoice.templateVersionNo;
  const document = newer ? upgradeDocument(invoice.document, version.document) : invoice.document;
  if (!InvoiceDocumentSchema.safeParse(document).success) {
    throw new ConflictError(
      'INVOICE_UPGRADE_INVALID',
      'The upgraded invoice would exceed the document limits; remove some rows first',
    );
  }
  const next = {
    ...invoice,
    document,
    headerValues: keepInputValues(document, invoice.headerValues),
  };
  return { newer, next, before: compute(invoice, client), after: compute(next, client) };
}

async function latestVersionOf(
  deps: InvoiceUseCaseDeps,
  decision: InvoiceOfficeDecision,
  invoice: InvoiceRecord,
  tx?: TransactionContext,
): Promise<PublishedVersionRecord> {
  const version = await deps.templates.findLatestVersion(decision.scope, invoice.templateId, tx);
  if (!version) throw new Error('The template of an invoice has no published version');
  return version;
}

export class GetTemplateUpgradeUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  async execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly invoiceId: string;
  }): Promise<InvoiceTemplateUpgradeDto> {
    const invoice = await readInvoice(this.deps, input.decision, input.invoiceId);
    assertDraft(invoice);
    const version = await latestVersionOf(this.deps, input.decision, invoice);
    const client = await readClient(this.deps, input.decision, invoice.clientId, {
      choosing: false,
    });
    const { next, before, after } = buildUpgrade(invoice, client, version);
    return {
      versionId: version.id,
      versionNo: version.versionNo,
      document: next.document,
      ...after,
      differences: describeDifferences(
        { ...invoice, computed: before.computed },
        { ...next, computed: after.computed },
      ),
    };
  }
}

export class ApplyTemplateUpgradeUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  async execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly invoiceId: string;
    readonly request: ApplyInvoiceTemplateUpgradeRequest;
  }): Promise<InvoiceDto> {
    const { decision, invoiceId, request } = input;
    return this.deps.unitOfWork.execute(async (tx) => {
      const invoice = await readInvoice(this.deps, decision, invoiceId, tx);
      assertDraft(invoice);
      assertVersion(invoice, request.lockVersion);
      const version = await latestVersionOf(this.deps, decision, invoice, tx);
      const client = await readClient(this.deps, decision, invoice.clientId, {
        choosing: false,
        tx,
      });
      const { newer, next, after } = buildUpgrade(invoice, client, version);
      if (!newer) {
        throw new ConflictError(
          'INVOICE_TEMPLATE_UP_TO_DATE',
          'The invoice already uses the latest template version',
        );
      }
      const saved = await this.deps.invoices.updateInvoice(
        decision.scope,
        invoiceId,
        {
          templateVersionId: version.id,
          document: next.document,
          headerValues: next.headerValues,
          totalMinor: after.computed?.totalMinor ?? 0,
        },
        tx,
      );
      await recordAudit(
        this.deps,
        decision,
        'template_upgrade',
        saved,
        {
          fromVersionNo: invoice.templateVersionNo,
          toVersionNo: version.versionNo,
          previousTotalMinor: invoice.totalMinor,
        },
        tx,
      );
      return toDto(this.deps, decision, saved, client, tx);
    });
  }
}
