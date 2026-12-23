import { isDeepStrictEqual } from 'node:util';
import {
  AVAILABLE_INVOICE_KINDS,
  type CreateInvoiceTemplateRequest,
  DEFAULT_INVOICE_NUMBERING,
  type InvoiceDocument,
  type InvoiceDocumentType,
  type InvoiceKind,
  type InvoiceNumbering,
  type InvoiceNumberPreviewDto,
  type InvoiceTemplateDto,
  type InvoiceTemplateListDto,
  type InvoiceTemplateListItemDto,
  type InvoiceTemplateVersionDto,
  type InvoiceTemplateVersionListDto,
  type InvoiceTemplateVersionListItemDto,
  numberFormatNeedsFileNo,
  numberResetProblem,
  type PublishInvoiceTemplateRequest,
  parseNumberFormat,
  type UpdateInvoiceTemplateDraftRequest,
  type UpdateInvoiceTemplateRequest,
} from '@qrew/contracts';
import { validateDocument } from '@qrew/formula';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import {
  type AuthorizationDecision,
  type OfficeId,
  PERMISSIONS,
  type Permission,
  type TenantId,
} from '../../authz/index.js';
import type { OfficeRef, OfficeSettingsRepositoryPort } from '../../commerce/index.js';
import { officeSettingsNotFound } from '../../commerce/index.js';
import type { NumberingService } from '../../numbering/index.js';
import { blankInvoiceDocument, copyInvoiceDocument, problemPath } from '../domain/documents.js';
import { changedDraftParts, type DraftPart } from '../domain/draft-changes.js';
import { toValidationDocument, usesFileValues } from '../domain/file-values.js';
import type { InvoiceRepositoryPort } from '../domain/invoices.js';
import { numberingsConflict } from '../domain/number-overlap.js';
import type {
  InvoiceTemplatePatch,
  InvoiceTemplateRecord,
  InvoiceTemplatesRepositoryPort,
  InvoiceTemplateVersionRecord,
  NumberSeriesRecord,
} from '../domain/templates.js';
import { invoiceNumberRequest } from './invoice-numbers.js';
import { templateLockKey } from './office-locks.js';

export type InvoiceOfficeDecision = AuthorizationDecision<{
  readonly kind: 'office';
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}>;

export type InvoiceTemplateActor =
  | InvoiceOfficeDecision
  | {
      readonly scopeType: 'platform';
      readonly actorUserId: string;
      readonly actorMembershipId: null;
      readonly scope: { readonly tenantId: TenantId; readonly officeId: OfficeId };
    };

/** Rejects (`403`) unless the caller holds the permission in this office. */
export type RequirePermission = (permission: Permission) => Promise<unknown>;

export interface InvoiceTemplatesUseCaseDeps {
  readonly templates: InvoiceTemplatesRepositoryPort;
  readonly numbering: Pick<NumberingService, 'previewNext' | 'nextSequence' | 'setNextSequence'>;
  readonly invoices: Pick<InvoiceRepositoryPort, 'isNumberUsed'>;
  readonly officeSettings: Pick<
    OfficeSettingsRepositoryPort,
    'findCurrency' | 'lockCurrencyForRead'
  >;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
}

const DRAFT_PART_PERMISSIONS: Record<DraftPart, Permission> = {
  header_fields: PERMISSIONS.OFFICE_INVOICE_TEMPLATE_HEADER_FIELDS,
  rows: PERMISSIONS.OFFICE_INVOICE_TEMPLATE_ROWS,
  reserved_items: PERMISSIONS.OFFICE_INVOICE_TEMPLATE_RESERVED_ITEMS,
  layout: PERMISSIONS.OFFICE_INVOICE_TEMPLATE_LAYOUT,
};

function templateNotFound(): NotFoundError {
  return new NotFoundError('INVOICE_TEMPLATE_NOT_FOUND', 'Invoice template was not found');
}

function assertActive(template: InvoiceTemplateRecord): void {
  if (template.status === 'archived') {
    throw new ConflictError('RECORD_ARCHIVED', 'This invoice template is archived');
  }
}

function assertLockVersion(template: InvoiceTemplateRecord, lockVersion: number): void {
  if (template.lockVersion !== lockVersion) {
    throw new ConflictError(
      'STALE_LOCK_VERSION',
      'The draft changed since you loaded it. Reload and try again',
    );
  }
}

function problemsOf(kind: InvoiceKind, document: InvoiceDocument) {
  return validateDocument(toValidationDocument(document), { kind }).map(
    ({ code, message, location }) => ({
      code,
      message,
      location,
    }),
  );
}

function assertKindAllows(kind: InvoiceKind, document: InvoiceDocument): void {
  if (kind !== 'file' && usesFileValues(document)) {
    throw new ValidationError('Only a file template can read file values or expenses', [
      { field: 'document', message: 'Remove the file cells and EXP_ tokens' },
    ]);
  }
}

/** What a template's DTO needs beside its row. */
interface TemplateContext {
  readonly officeCurrency: string;
  readonly withInvoices: ReadonlySet<string>;
}

function toListItemDto(
  t: InvoiceTemplateRecord,
  context: TemplateContext,
): InvoiceTemplateListItemDto {
  return {
    id: t.id,
    kind: t.kind,
    documentType: t.documentType,
    currency: t.currency ?? context.officeCurrency,
    canChangeCurrencyAndType: !context.withInvoices.has(t.id),
    numberSeriesId: t.numberSeriesId,
    name: t.name,
    code: t.code,
    description: t.description,
    status: t.status,
    isDefault: t.isDefault,
    latestVersionNo: t.latestVersionNo,
    lockVersion: t.lockVersion,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

function toTemplateDto(t: InvoiceTemplateRecord, context: TemplateContext): InvoiceTemplateDto {
  return {
    ...toListItemDto(t, context),
    document: t.document,
    numbering: t.numbering,
    defaultPaymentTerms: t.defaultPaymentTerms,
    defaultDueDays: t.defaultDueDays,
    problems: problemsOf(t.kind, t.document),
  };
}

function toVersionListItemDto(v: InvoiceTemplateVersionRecord): InvoiceTemplateVersionListItemDto {
  return {
    id: v.id,
    templateId: v.templateId,
    versionNo: v.versionNo,
    note: v.note,
    publishedBy: v.publishedBy,
    publishedAt: v.publishedAt.toISOString(),
  };
}

function toVersionDto(v: InvoiceTemplateVersionRecord): InvoiceTemplateVersionDto {
  return { ...toVersionListItemDto(v), document: v.document };
}

export class InvoiceTemplatesService {
  constructor(private readonly deps: InvoiceTemplatesUseCaseDeps) {}

  async list(decision: InvoiceTemplateActor): Promise<InvoiceTemplateListDto> {
    const templates = await this.deps.templates.listTemplates(decision.scope);
    const context = await this.context(decision);
    return { items: templates.map((template) => toListItemDto(template, context)) };
  }

  async get(decision: InvoiceTemplateActor, templateId: string): Promise<InvoiceTemplateDto> {
    return this.dto(decision, await this.require(decision, templateId));
  }

  async listVersions(
    decision: InvoiceTemplateActor,
    templateId: string,
  ): Promise<InvoiceTemplateVersionListDto> {
    await this.require(decision, templateId);
    const versions = await this.deps.templates.listVersions(decision.scope, templateId);
    return { items: versions.map(toVersionListItemDto) };
  }

  async getVersion(
    decision: InvoiceTemplateActor,
    templateId: string,
    versionNo: number,
  ): Promise<InvoiceTemplateVersionDto> {
    const version = await this.deps.templates.findVersion(decision.scope, templateId, versionNo);
    if (!version) {
      throw new NotFoundError('INVOICE_TEMPLATE_VERSION_NOT_FOUND', 'Version was not found');
    }
    return toVersionDto(version);
  }

  /** The next numbers as they would print. Nothing is consumed. */
  async previewNumbers(
    decision: InvoiceTemplateActor,
    templateId: string,
  ): Promise<InvoiceNumberPreviewDto> {
    const template = await this.require(decision, templateId);
    const series = await this.seriesOf(decision, template.numberSeriesId);
    const preview = async (which: keyof InvoiceNumbering) => {
      const request = invoiceNumberRequest(
        this.deps.invoices,
        decision.scope,
        template,
        which,
        series,
        /* A sample: the real value is the number of the invoice's file. */
        template.kind === 'file' ? { fileNo: 'FILE-0001' } : {},
      );
      return (await this.deps.numbering.previewNext(decision.scope, request)).number;
    };
    return { draft: await preview('draft'), issued: await preview('issued') };
  }

  async create(
    decision: InvoiceTemplateActor,
    request: CreateInvoiceTemplateRequest,
  ): Promise<InvoiceTemplateDto> {
    if (!(AVAILABLE_INVOICE_KINDS as readonly InvoiceKind[]).includes(request.kind)) {
      throw new ValidationError('Only general and file templates can be created for now', [
        { field: 'kind', message: `${request.kind} templates are not available yet` },
      ]);
    }
    return this.write(decision, async (tx) => {
      const source = request.sourceTemplateId
        ? await this.require(decision, request.sourceTemplateId, tx)
        : null;
      if (source) assertKindAllows(request.kind, source.document);
      // A copy gets the default formats: the source's own could print the source's numbers.
      await this.assertCodeAndNumbersFree(
        decision,
        { id: null, code: request.code, numbering: DEFAULT_INVOICE_NUMBERING },
        tx,
      );
      const officeCurrency = await this.officeCurrency(decision, tx);
      const documentType = request.documentType ?? source?.documentType ?? 'bill';
      const currency = request.currency ?? source?.currency ?? null;
      const created = await this.deps.templates.insertTemplate(
        {
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          kind: request.kind,
          documentType,
          /* The office currency is stored as none, so a relabel moves it. */
          currency: currency === officeCurrency ? null : currency,
          name: request.name,
          code: request.code,
          description: request.description ?? source?.description ?? '',
          document: source ? copyInvoiceDocument(source.document) : blankInvoiceDocument(),
          numbering: DEFAULT_INVOICE_NUMBERING,
          defaultPaymentTerms: source?.defaultPaymentTerms ?? null,
          defaultDueDays: source?.defaultDueDays ?? null,
        },
        tx,
      );
      await this.audit(decision, 'create', created.id, tx, {
        code: created.code,
        documentType,
        currency: created.currency ?? officeCurrency,
        ...(source ? { sourceTemplateId: source.id } : {}),
      });
      return this.dto(decision, created, tx);
    });
  }

  /**
   * Permissions are checked before the locked transaction: the authorization engine reads on its
   * own connection, and waiting for one while holding the lock can exhaust the pool. Only a draft
   * save changes the document, and it bumps `lockVersion`, so the diff still holds inside.
   */
  async saveDraft(
    decision: InvoiceTemplateActor,
    templateId: string,
    request: UpdateInvoiceTemplateDraftRequest,
    requirePermission: RequirePermission,
  ): Promise<InvoiceTemplateDto> {
    const seen = await this.require(decision, templateId);
    assertActive(seen);
    assertLockVersion(seen, request.lockVersion);
    assertKindAllows(seen.kind, request.document);
    const parts = changedDraftParts(seen.document, request.document);
    for (const part of parts) {
      await requirePermission(DRAFT_PART_PERMISSIONS[part]);
    }
    return this.write(decision, async (tx) => {
      const existing = await this.require(decision, templateId, tx);
      assertActive(existing);
      assertLockVersion(existing, request.lockVersion);
      if (isDeepStrictEqual(existing.document, request.document)) {
        return this.dto(decision, existing, tx);
      }
      const saved = await this.update(
        decision,
        templateId,
        { document: request.document, lockVersion: existing.lockVersion + 1 },
        tx,
      );
      await this.audit(decision, 'update_draft', templateId, tx, {
        changed: parts,
        lockVersion: saved.lockVersion,
      });
      return this.dto(decision, saved, tx);
    });
  }

  async updateDetails(
    decision: InvoiceTemplateActor,
    templateId: string,
    request: UpdateInvoiceTemplateRequest,
    requirePermission: RequirePermission,
  ): Promise<InvoiceTemplateDto> {
    /* The code is the prefix of the numbers, and the series is what they count on. */
    const seen = await this.require(decision, templateId);
    const renumbers =
      (request.code !== undefined && request.code !== seen.code) ||
      (request.numberSeriesId !== undefined && request.numberSeriesId !== seen.numberSeriesId);
    if (renumbers) {
      await requirePermission(PERMISSIONS.OFFICE_INVOICE_TEMPLATE_NUMBERING);
    }
    return this.write(decision, async (tx) => {
      const officeCurrency = await this.officeCurrency(decision, tx);
      await this.deps.templates.lockTemplateForUpdate(decision.scope, templateId, tx);
      const existing = await this.require(decision, templateId, tx);
      /* What was authorized is what gets saved. */
      const moves =
        (request.code !== undefined && request.code !== existing.code) ||
        (request.numberSeriesId !== undefined &&
          request.numberSeriesId !== existing.numberSeriesId);
      if (!renumbers && moves) {
        throw new ConflictError('STALE_TEMPLATE', 'The template changed. Reload and try again');
      }
      const documentType = request.documentType ?? existing.documentType;
      const retyped = documentType !== existing.documentType;
      const recurrency =
        request.currency !== undefined &&
        request.currency !== (existing.currency ?? officeCurrency);
      if (retyped || recurrency) {
        const used = await this.deps.templates.templateIdsWithInvoices(decision.scope, tx);
        if (used.has(templateId)) {
          const what = retyped ? 'type (bill or estimate)' : 'currency';
          throw new ConflictError(
            'TEMPLATE_HAS_INVOICES',
            `The ${what} cannot change: this template already has invoices`,
          );
        }
      }
      const numberSeriesId =
        request.numberSeriesId === undefined ? existing.numberSeriesId : request.numberSeriesId;
      if (request.isDefault) {
        assertActive(existing);
        if (existing.latestVersionNo === 0) {
          throw new ConflictError(
            'TEMPLATE_NOT_PUBLISHED',
            'Publish the template before making it the default',
          );
        }
      }
      const code = request.code ?? existing.code;
      if (code !== existing.code || numberSeriesId !== existing.numberSeriesId) {
        await this.assertSeriesFits(decision, numberSeriesId, existing.numbering, tx);
        await this.assertCodeAndNumbersFree(
          decision,
          { id: templateId, code, numbering: existing.numbering, numberSeriesId },
          tx,
        );
      }
      /* One default per kind and type, so a moved or newly chosen default replaces it. */
      let isDefault = request.isDefault ?? existing.isDefault;
      if (isDefault && (!existing.isDefault || retyped)) {
        const current = await this.findDefault(decision, existing.kind, documentType, tx);
        if (current && current.id !== templateId) {
          if (request.isDefault) {
            await this.update(decision, current.id, { isDefault: false }, tx);
          } else {
            isDefault = false;
          }
        }
      }
      const saved = await this.update(
        decision,
        templateId,
        {
          ...(request.name !== undefined ? { name: request.name } : {}),
          ...(request.code !== undefined ? { code: request.code } : {}),
          ...(request.description !== undefined ? { description: request.description } : {}),
          ...(request.defaultPaymentTerms !== undefined
            ? { defaultPaymentTerms: request.defaultPaymentTerms }
            : {}),
          ...(request.defaultDueDays !== undefined
            ? { defaultDueDays: request.defaultDueDays }
            : {}),
          ...(isDefault !== existing.isDefault ? { isDefault } : {}),
          ...(retyped ? { documentType } : {}),
          ...(recurrency
            ? {
                currency: request.currency === officeCurrency ? null : (request.currency ?? null),
              }
            : {}),
          ...(request.numberSeriesId !== undefined ? { numberSeriesId } : {}),
        },
        tx,
      );
      await this.audit(decision, 'update', templateId, tx, {
        fields: Object.keys(request),
        ...(recurrency ? { currency: request.currency } : {}),
        ...(retyped ? { documentType } : {}),
        ...(numberSeriesId !== existing.numberSeriesId ? { numberSeriesId } : {}),
      });
      return this.dto(decision, saved, tx);
    });
  }

  async publish(
    decision: InvoiceTemplateActor,
    templateId: string,
    request: PublishInvoiceTemplateRequest,
  ): Promise<InvoiceTemplateVersionDto> {
    return this.write(decision, async (tx) => {
      const existing = await this.require(decision, templateId, tx);
      assertActive(existing);
      assertLockVersion(existing, request.lockVersion);
      const problems = problemsOf(existing.kind, existing.document);
      if (problems.length > 0) {
        throw new ValidationError(
          'Fix the problems in the draft before publishing',
          problems.map((p) => ({
            field: problemPath(p.location),
            message: p.message,
            code: p.code,
          })),
        );
      }
      if (existing.latestVersionNo > 0) {
        const latest = await this.deps.templates.findVersion(
          decision.scope,
          templateId,
          existing.latestVersionNo,
          tx,
        );
        if (latest && isDeepStrictEqual(latest.document, existing.document)) {
          throw new ConflictError('NOTHING_TO_PUBLISH', 'The draft has not changed');
        }
      }
      const version = await this.deps.templates.insertVersion(
        {
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          templateId,
          versionNo: existing.latestVersionNo + 1,
          document: existing.document,
          note: request.note ?? null,
          publishedBy: decision.actorMembershipId,
        },
        tx,
      );
      const becomesDefault = !(await this.findDefault(
        decision,
        existing.kind,
        existing.documentType,
        tx,
      ));
      await this.update(
        decision,
        templateId,
        {
          latestVersionNo: version.versionNo,
          ...(becomesDefault ? { isDefault: true } : {}),
        },
        tx,
      );
      await this.audit(decision, 'publish', templateId, tx, { versionNo: version.versionNo });
      return toVersionDto(version);
    });
  }

  async saveNumbering(
    decision: InvoiceTemplateActor,
    templateId: string,
    numbering: InvoiceNumbering,
  ): Promise<InvoiceTemplateDto> {
    return this.write(decision, async (tx) => {
      const existing = await this.require(decision, templateId, tx);
      for (const series of ['draft', 'issued'] as const) {
        const parsed = parseNumberFormat(numbering[series].format);
        if (existing.kind !== 'file' && parsed.ok && numberFormatNeedsFileNo(parsed.parts)) {
          throw new ValidationError('{FILE_NO} is only for file templates', [
            { field: `${series}.format`, message: '{FILE_NO} is only for file templates' },
          ]);
        }
      }
      const { numberSeriesId } = existing;
      await this.assertSeriesFits(decision, numberSeriesId, numbering, tx);
      await this.assertCodeAndNumbersFree(
        decision,
        { id: templateId, code: existing.code, numbering, numberSeriesId },
        tx,
      );
      const saved = await this.update(decision, templateId, { numbering }, tx);
      await this.audit(decision, 'numbering', templateId, tx, { numbering });
      return this.dto(decision, saved, tx);
    });
  }

  /** Archiving also clears the default. Repeating either call changes nothing. */
  async setStatus(
    decision: InvoiceTemplateActor,
    templateId: string,
    status: InvoiceTemplateRecord['status'],
  ): Promise<InvoiceTemplateDto> {
    return this.write(decision, async (tx) => {
      const existing = await this.require(decision, templateId, tx);
      if (existing.status === status) {
        return this.dto(decision, existing, tx);
      }
      const saved = await this.update(
        decision,
        templateId,
        { status, ...(status === 'archived' ? { isDefault: false } : {}) },
        tx,
      );
      const action = status === 'archived' ? 'archive' : 'restore';
      await this.audit(decision, action, templateId, tx, {});
      return this.dto(decision, saved, tx);
    });
  }

  private write<T>(
    decision: InvoiceTemplateActor,
    work: (tx: TransactionContext) => Promise<T>,
  ): Promise<T> {
    const lock = templateLockKey(decision.scope.officeId);
    return this.deps.unitOfWork.executeWithAdvisoryLock(lock, work);
  }

  private async require(
    decision: InvoiceTemplateActor,
    templateId: string,
    tx?: TransactionContext,
  ): Promise<InvoiceTemplateRecord> {
    const template = await this.deps.templates.findTemplate(decision.scope, templateId, tx);
    if (!template) {
      throw templateNotFound();
    }
    return template;
  }

  private async update(
    decision: InvoiceTemplateActor,
    templateId: string,
    patch: InvoiceTemplatePatch,
    tx: TransactionContext,
  ): Promise<InvoiceTemplateRecord> {
    const saved = await this.deps.templates.updateTemplate(decision.scope, templateId, patch, tx);
    if (!saved) {
      throw templateNotFound();
    }
    return saved;
  }

  private async officeCurrency(
    decision: InvoiceTemplateActor,
    tx?: TransactionContext,
  ): Promise<string> {
    const office = decision.scope as OfficeRef;
    const currency = tx
      ? await this.deps.officeSettings.lockCurrencyForRead(office, tx)
      : await this.deps.officeSettings.findCurrency(office);
    if (!currency) throw officeSettingsNotFound();
    return currency;
  }

  private async context(
    decision: InvoiceTemplateActor,
    tx?: TransactionContext,
  ): Promise<TemplateContext> {
    return {
      officeCurrency: await this.officeCurrency(decision, tx),
      withInvoices: await this.deps.templates.templateIdsWithInvoices(decision.scope, tx),
    };
  }

  private async dto(
    decision: InvoiceTemplateActor,
    template: InvoiceTemplateRecord,
    tx?: TransactionContext,
  ): Promise<InvoiceTemplateDto> {
    return toTemplateDto(template, await this.context(decision, tx));
  }

  private async seriesOf(
    decision: InvoiceTemplateActor,
    seriesId: string | null,
    tx?: TransactionContext,
  ): Promise<NumberSeriesRecord | null> {
    if (!seriesId) return null;
    const all = await this.deps.templates.listSeries(decision.scope, tx);
    const series = all.find((candidate) => candidate.id === seriesId);
    if (!series) {
      throw new NotFoundError('INVOICE_SERIES_NOT_FOUND', 'Number series was not found');
    }
    return series;
  }

  /** The issued format must work with the reset period of the series it counts on. */
  private async assertSeriesFits(
    decision: InvoiceTemplateActor,
    seriesId: string | null,
    numbering: InvoiceNumbering,
    tx: TransactionContext,
  ): Promise<void> {
    const series = await this.seriesOf(decision, seriesId, tx);
    const parsed = parseNumberFormat(numbering.issued.format);
    const problem =
      series && parsed.ok ? numberResetProblem(parsed.parts, series.resetPeriod) : null;
    if (problem) {
      throw new ValidationError(problem, [{ field: 'issued.format', message: problem }]);
    }
  }

  private async findDefault(
    decision: InvoiceTemplateActor,
    kind: InvoiceKind,
    documentType: InvoiceDocumentType,
    tx: TransactionContext,
  ): Promise<InvoiceTemplateRecord | undefined> {
    const templates = await this.deps.templates.listTemplates(decision.scope, tx);
    return templates.find((t) => t.kind === kind && t.documentType === documentType && t.isDefault);
  }

  /** Numbers are unique per office, so no other template, archived or not, may print the same. */
  private async assertCodeAndNumbersFree(
    decision: InvoiceTemplateActor,
    candidate: {
      id: string | null;
      code: string;
      numbering: InvoiceNumbering;
      numberSeriesId?: string | null;
    },
    tx: TransactionContext,
  ): Promise<void> {
    const templates = await this.deps.templates.listTemplates(decision.scope, tx);
    const series = await this.deps.templates.listSeries(decision.scope, tx);
    const numbered = (t: {
      code: string;
      numbering: InvoiceNumbering;
      numberSeriesId?: string | null;
    }) => ({ ...t, series: series.find((candidate) => candidate.id === t.numberSeriesId) });
    const others = templates.filter((t) => t.id !== candidate.id);
    if (others.some((t) => t.code.toLowerCase() === candidate.code.toLowerCase())) {
      throw new ConflictError('TEMPLATE_CODE_TAKEN', 'Another template already uses this code');
    }
    const clash = others.find((t) => numberingsConflict(numbered(candidate), numbered(t)));
    if (clash) {
      throw new ConflictError(
        'INVOICE_NUMBER_FORMAT_CONFLICT',
        `These number formats could print the same numbers as template ${clash.code}`,
      );
    }
  }

  private async audit(
    decision: InvoiceTemplateActor,
    action: string,
    templateId: string,
    tx: TransactionContext,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    const scopeType = 'scopeType' in decision ? decision.scopeType : 'office';
    const actorMeta =
      'scopeType' in decision
        ? {}
        : {
            actorKind: decision.actorKind,
            actorMembershipId: decision.actorMembershipId,
          };
    await this.deps.auditLog.record(
      {
        actorUserId: decision.actorUserId,
        tenantId: decision.scope.tenantId,
        officeId: decision.scope.officeId,
        scopeType,
        action: `office.invoice_template.${action}`,
        targetType: 'invoice_template',
        targetId: templateId,
        metadata: {
          ...actorMeta,
          ...metadata,
        },
      },
      tx,
    );
  }
}
