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
  type AuthorizationEnginePort,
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
import type { FilesRepositoryPort } from '../../files/index.js';
import type { LedgerService } from '../../finances/index.js';
import type { NumberingService } from '../../numbering/index.js';
import type { TenancyRepositoryPort } from '../../tenancy/index.js';
import type { ExpenseTotalsPort } from '../../wallets/index.js';
import {
  classifyInvoiceChanges,
  findLockedRowChange,
  type InvoiceChangeKind,
  normalizeDocument,
} from '../domain/changes.js';
import { computeInvoice, type FrozenValues, keepInputValues } from '../domain/compute.js';
import { rowLabels } from '../domain/document.js';
import {
  expenseTokens,
  fileCellFields,
  type InvoiceFile,
  namesMissingToken,
  referencedTokens,
  usesFileValues,
} from '../domain/file-values.js';
import type { InvoiceRendererPort, InvoiceRenderMeta } from '../domain/invoice-renderer.js';
import type {
  InvoiceRecord,
  InvoiceRepositoryPort,
  PublishedTemplateReaderPort,
  PublishedVersionRecord,
} from '../domain/invoices.js';
import { describeDifferences, upgradeDocument } from '../domain/upgrade.js';
import {
  assertFileBillable,
  assertFileClient,
  findInvoiceFile,
  loadInvoiceFile,
  readFileValues,
} from './invoice-file.js';
import { takeInvoiceNumber } from './invoice-numbers.js';
import { invoicePermission } from './kind-permissions.js';

export type InvoiceOfficeDecision = AuthorizationDecision<{
  readonly kind: 'office';
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}>;

export interface InvoiceUseCaseDeps {
  readonly invoices: InvoiceRepositoryPort;
  readonly templates: PublishedTemplateReaderPort;
  readonly customers: Pick<CustomerRepositoryPort, 'findCustomer' | 'findCustomerNamesByIds'>;
  readonly officeSettings: Pick<
    OfficeSettingsRepositoryPort,
    'findCurrency' | 'lockCurrencyForRead'
  >;
  readonly numbering: Pick<NumberingService, 'take'>;
  readonly offices: Pick<TenancyRepositoryPort, 'findOfficeById'>;
  readonly authorizationEngine: Pick<AuthorizationEnginePort, 'assertModuleUsable'>;
  readonly files: Pick<FilesRepositoryPort, 'findFile' | 'findFilesByIds'>;
  readonly expenses: ExpenseTotalsPort;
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

/** `next` without the rows that carry a formula of the stored catalog as it is. */
function withoutCatalogRows(stored: InvoiceDocument, next: InvoiceDocument): InvoiceDocument {
  const catalog = new Set(stored.reservedRows.map((row) => row.formula));
  return {
    ...next,
    sections: next.sections.map((section) => ({
      ...section,
      rows: section.rows.filter((row) => row.origin !== 'reserved' || !catalog.has(row.formula)),
    })),
  };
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
function toListItem(
  invoice: InvoiceRecord,
  clientName: string | null,
  fileNumber: string | null,
): InvoiceListItemDto {
  const snapshot = invoice.computedSnapshot;
  return {
    id: invoice.id,
    kind: invoice.kind,
    templateId: invoice.templateId,
    fileId: invoice.fileId,
    fileNumber,
    status: invoice.status,
    draftNumber: invoice.draftNumber,
    issuedNumber: invoice.issuedNumber,
    clientId: invoice.clientId,
    recipientName: invoice.recipientName,
    billedTo: snapshot
      ? snapshot.billedTo
      : ((invoice.status === 'void' ? null : clientName) ?? invoice.recipientName),
    documentType: invoice.documentType,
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

export type TemplateRows = Readonly<Record<string, string>>;

/**
 * The rows of the invoice's template version, which formulas may still name after one is removed.
 * Read only when a formula names something the document does not hold.
 */
export async function readTemplateRows(
  deps: InvoiceUseCaseDeps,
  decision: InvoiceOfficeDecision,
  invoice: Pick<InvoiceRecord, 'document' | 'templateVersionId'>,
  tx?: TransactionContext,
): Promise<TemplateRows> {
  if (!namesMissingToken(invoice.document)) return {};
  const version = await deps.templates.findVersionById(
    decision.scope,
    invoice.templateVersionId,
    tx,
  );
  if (!version) throw new Error('An invoice has no template version');
  return rowLabels(version.document);
}

export function compute(
  invoice: Computable,
  client: CustomerRecord | null,
  templateRows: TemplateRows,
  file?: InvoiceFile | null,
  frozen?: FrozenValues,
) {
  return computeInvoice({
    ...invoice,
    client,
    templateRows,
    file,
    number: invoice.issuedNumber ?? invoice.draftNumber,
    frozen,
  });
}

/**
 * A draft is computed; an issued or void invoice says only what was stored. A draft voided with
 * formula errors has no snapshot, and is not computed afterwards.
 */
export function printedOrComputed(
  invoice: InvoiceRecord,
  client: CustomerRecord | null,
  templateRows: TemplateRows,
  file: InvoiceFile | null,
) {
  return invoice.status === 'draft'
    ? compute(invoice, client, templateRows, file)
    : { computed: invoice.computedSnapshot, problems: [], formulaWarnings: [] };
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
    documentType: invoice.documentType,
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
  const file = invoice.fileId ? await findInvoiceFile(deps, decision, invoice.fileId, tx) : null;
  /* Only a draft reads the live values. */
  const values =
    file && invoice.status === 'draft' ? await readFileValues(deps, decision, file, tx) : null;
  const templateRows =
    invoice.status === 'draft' ? await readTemplateRows(deps, decision, invoice, tx) : {};
  const { computed, problems, formulaWarnings } = printedOrComputed(
    invoice,
    client,
    templateRows,
    values,
  );
  const pdfWarnings = computed
    ? deps.renderer.unsupportedTextFields(
        computed,
        await renderMeta(deps, decision, invoice, computed, invoice.revisionNo, tx),
      )
    : [];
  return {
    ...toListItem(invoice, client?.name ?? null, file?.displayNumber ?? null),
    /* A file draft's stored total is as old as its last save. */
    totalMinor:
      invoice.status === 'draft' && file ? (computed?.totalMinor ?? 0) : invoice.totalMinor,
    templateVersionId: invoice.templateVersionId,
    templateVersionNo: invoice.templateVersionNo,
    document: invoice.document,
    headerValues: invoice.headerValues,
    computed,
    problems,
    formulaWarnings,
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
    const rows = await this.listItems(decision, items, names);
    return {
      items: rows,
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  /**
   * File drafts are computed here too, so the list shows what reading one would. Files, clients
   * and categories are read once for the page; only the expense totals are read per file.
   */
  private async listItems(
    decision: InvoiceOfficeDecision,
    items: readonly InvoiceRecord[],
    names: ReadonlyMap<string, string>,
  ): Promise<InvoiceListItemDto[]> {
    const fileIds = [...new Set(items.flatMap((invoice) => invoice.fileId ?? []))];
    const found = await this.deps.files.findFilesByIds(decision.scope, fileIds);
    const files = new Map(found.map((file) => [file.id, file]));
    const categories = items.some((invoice) => invoice.fileId && invoice.status === 'draft')
      ? await this.deps.expenses.listCategories(decision.scope as OfficeRef)
      : [];
    const clients = new Map<string, CustomerRecord | null>();
    const values = new Map<string, InvoiceFile>();

    const rows: InvoiceListItemDto[] = [];
    for (const invoice of items) {
      const clientName = (invoice.clientId && names.get(invoice.clientId)) || null;
      const file = invoice.fileId ? files.get(invoice.fileId) : undefined;
      const item = toListItem(invoice, clientName, file?.displayNumber ?? null);
      if (!file || invoice.status !== 'draft') {
        rows.push(item);
        continue;
      }
      const read =
        values.get(file.id) ??
        (await readFileValues(this.deps, decision, file, undefined, categories));
      values.set(file.id, read);
      let client: CustomerRecord | null = null;
      if (invoice.clientId) {
        client = clients.has(invoice.clientId)
          ? (clients.get(invoice.clientId) ?? null)
          : await readClient(this.deps, decision, invoice.clientId, { choosing: false });
        clients.set(invoice.clientId, client);
      }
      const templateRows = await readTemplateRows(this.deps, decision, invoice);
      const { computed } = compute(invoice, client, templateRows, read);
      rows.push({ ...item, totalMinor: computed?.totalMinor ?? 0 });
    }
    return rows;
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
    readonly requirePermission: RequirePermission;
  }): Promise<InvoiceDto> {
    const { decision, request } = input;
    const { templates, officeSettings, invoices, unitOfWork } = this.deps;
    await this.authorizeKind(decision, request, input.requirePermission);
    return unitOfWork.execute(async (tx) => {
      const template = await templates.lockTemplate(decision.scope, request.templateId, tx);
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
      const file = request.fileId
        ? await findInvoiceFile(this.deps, decision, request.fileId, tx)
        : null;
      let clientId = request.clientId ?? null;
      if (file) {
        assertFileBillable(file);
        if (file.clientId) {
          /* Left out, the file's client is taken; a typed recipient is not a client. */
          clientId ??= request.recipientName ? null : file.clientId;
          assertFileClient(file, clientId);
        }
      }
      const client = await readClient(this.deps, decision, clientId, { choosing: true, tx });
      const officeCurrency = await officeSettings.lockCurrencyForRead(
        decision.scope as OfficeRef,
        tx,
      );
      if (!officeCurrency) {
        throw officeSettingsNotFound();
      }
      const currency = template.currency ?? officeCurrency;
      const number = await takeInvoiceNumber(this.deps, decision.scope, template, 'draft', tx, {
        fileNo: file?.displayNumber,
      });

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
      const inOfficeCurrency = template.currency === null;
      const invoice = await invoices.insertInvoice(
        {
          ...decision.scope,
          kind: template.kind,
          documentType: template.documentType,
          inOfficeCurrency,
          dueDays: template.defaultDueDays,
          templateId: template.id,
          templateVersionId: version.id,
          fileId: file?.id ?? null,
          draftNumber: number,
          clientId: client?.id ?? null,
          recipientName: draft.recipientName,
          document,
          totalMinor:
            /* A copy of the version, so no row of it is missing. */
            compute(
              draft,
              client,
              {},
              file && (await readFileValues(this.deps, decision, file, tx)),
            ).computed?.totalMinor ?? 0,
          currency,
          dueDate: draft.dueDate,
          paymentTerms: draft.paymentTerms,
        },
        tx,
      );
      await recordAudit(
        this.deps,
        decision,
        'create',
        invoice,
        { templateId: template.id, ...(file ? { fileId: file.id } : {}) },
        tx,
      );
      return toDto(this.deps, decision, invoice, client, tx);
    });
  }

  /** The key follows from the template's kind, which never changes; checked outside the write. */
  private async authorizeKind(
    decision: InvoiceOfficeDecision,
    request: CreateInvoiceRequest,
    requirePermission: RequirePermission,
  ): Promise<void> {
    const template = await this.deps.templates.findTemplate(decision.scope, request.templateId);
    if (!template) {
      throw new NotFoundError(
        'INVOICE_TEMPLATE_NOT_FOUND',
        'Invoice template was not found in this office',
      );
    }
    await demand(requirePermission, invoicePermission(template.kind, 'create'));
    const needsFile = template.kind === 'file';
    if (needsFile !== Boolean(request.fileId)) {
      const message = needsFile
        ? 'A file invoice needs a file'
        : 'Only a file template takes a file';
      throw new ValidationError('Request validation failed', [{ field: 'fileId', message }]);
    }
    if (needsFile) {
      await this.deps.authorizationEngine.assertModuleUsable(decision.scope, 'ops_files');
    }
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
  if (stored.kind !== 'file' && usesFileValues(document)) {
    throw new ValidationError('Request validation failed', [
      { field: 'document', message: 'Only a file invoice can read file values or expenses' },
    ]);
  }
  /* Changing the due date takes it off the template's rule; moving the issue date does not. */
  const dueDays = request.dueDate === stored.dueDate ? stored.dueDays : null;
  const moved = request.issueDate !== null && request.issueDate !== stored.issueDate;
  return {
    ...stored,
    document,
    headerValues: keepInputValues(document, request.headerValues),
    clientId: request.clientId,
    recipientName: request.recipientName,
    issueDate: request.issueDate,
    dueDays,
    dueDate:
      dueDays !== null && moved && request.issueDate
        ? addCalendarDays(request.issueDate, dueDays)
        : request.dueDate,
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
      const file = await loadInvoiceFile(this.deps, decision, stored, tx);
      if (file && next.clientId !== stored.clientId) assertFileClient(file.record, next.clientId);
      const client = await readClient(this.deps, decision, next.clientId, {
        choosing: next.clientId !== stored.clientId,
        tx,
      });
      const templateRows = await readTemplateRows(this.deps, decision, next, tx);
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
          dueDays: next.dueDays,
          paymentTerms: next.paymentTerms,
          exchangeRate: next.exchangeRate,
          totalMinor: compute(next, client, templateRows, file?.values).computed?.totalMinor ?? 0,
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
      await demand(input.requirePermission, invoicePermission(stored.kind, 'update'));
    }
    const shown = new Set(clientFields(stored.document));
    if (clientFields(next.document).some((field) => !shown.has(field))) {
      await demand(input.requirePermission, PERMISSIONS.OFFICE_INVOICE_STRUCTURE_SECTIONS);
    }
    /* The same for the file: a field or an expense total the invoice does not read yet. */
    const fields = new Set(fileCellFields(stored.document));
    if (fileCellFields(next.document).some((field) => !fields.has(field))) {
      await demand(input.requirePermission, PERMISSIONS.OFFICE_INVOICE_STRUCTURE_SECTIONS);
    }
    const read = referencedTokens(stored.document);
    const isNew = (token: string) => !read.has(token);
    if (expenseTokens(referencedTokens(next.document)).some(isNew)) {
      /* A token that only inserted catalog rows bring needs what inserting them needs. */
      const written = referencedTokens(withoutCatalogRows(stored.document, next.document));
      await demand(
        input.requirePermission,
        expenseTokens(written).some(isNew)
          ? PERMISSIONS.OFFICE_INVOICE_STRUCTURE_FORMULAS
          : PERMISSIONS.OFFICE_INVOICE_ROWS_RESERVED,
      );
    }
    const file = await loadInvoiceFile(this.deps, input.decision, stored);
    if (file && next.clientId !== stored.clientId) assertFileClient(file.record, next.clientId);
    const client = await readClient(this.deps, input.decision, next.clientId, {
      choosing: next.clientId !== stored.clientId,
    });
    const templateRows = await readTemplateRows(this.deps, input.decision, next);
    return compute(next, client, templateRows, file?.values);
  }
}

function buildUpgrade(
  invoice: InvoiceRecord,
  client: CustomerRecord | null,
  file: InvoiceFile | null,
  version: PublishedVersionRecord,
  templateRows: TemplateRows,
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
  const before = compute(invoice, client, templateRows, file);
  const after = compute(next, client, rowLabels(version.document), file);
  return { newer, next, before, after };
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
    const file = await loadInvoiceFile(this.deps, input.decision, invoice);
    const templateRows = await readTemplateRows(this.deps, input.decision, invoice);
    const { next, before, after } = buildUpgrade(
      invoice,
      client,
      file?.values ?? null,
      version,
      templateRows,
    );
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
      const file = await loadInvoiceFile(this.deps, decision, invoice, tx);
      const client = await readClient(this.deps, decision, invoice.clientId, {
        choosing: false,
        tx,
      });
      const templateRows = await readTemplateRows(this.deps, decision, invoice, tx);
      const { newer, next, after } = buildUpgrade(
        invoice,
        client,
        file?.values ?? null,
        version,
        templateRows,
      );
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
