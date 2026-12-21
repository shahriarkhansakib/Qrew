import type {
  InvoiceDocument,
  InvoiceKind,
  InvoiceNumbering,
  InvoiceTemplateStatus,
} from '@qrew/contracts';
import type { TransactionContext } from '../../../shared/unit-of-work.js';

export interface InvoiceOfficeRef {
  readonly tenantId: string;
  readonly officeId: string;
}

export interface InvoiceTemplateRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly officeId: string;
  readonly kind: InvoiceKind;
  readonly name: string;
  readonly code: string;
  readonly description: string;
  readonly status: InvoiceTemplateStatus;
  readonly isDefault: boolean;
  /** The working draft. */
  readonly document: InvoiceDocument;
  readonly lockVersion: number;
  /** `0` until first published. */
  readonly latestVersionNo: number;
  readonly numbering: InvoiceNumbering;
  readonly defaultPaymentTerms: string | null;
  readonly defaultDueDays: number | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface InvoiceTemplateVersionRecord {
  readonly id: string;
  readonly templateId: string;
  readonly versionNo: number;
  readonly document: InvoiceDocument;
  readonly note: string | null;
  readonly publishedBy: string | null;
  readonly publishedAt: Date;
}

export type NewInvoiceTemplate = InvoiceOfficeRef &
  Pick<
    InvoiceTemplateRecord,
    | 'kind'
    | 'name'
    | 'code'
    | 'description'
    | 'document'
    | 'numbering'
    | 'defaultPaymentTerms'
    | 'defaultDueDays'
  >;

export type InvoiceTemplatePatch = Partial<
  Pick<
    InvoiceTemplateRecord,
    | 'name'
    | 'code'
    | 'description'
    | 'status'
    | 'isDefault'
    | 'document'
    | 'lockVersion'
    | 'latestVersionNo'
    | 'numbering'
    | 'defaultPaymentTerms'
    | 'defaultDueDays'
  >
>;

export type NewInvoiceTemplateVersion = InvoiceOfficeRef &
  Pick<
    InvoiceTemplateVersionRecord,
    'templateId' | 'versionNo' | 'document' | 'note' | 'publishedBy'
  >;

/** Every method is scoped to one office: another office's record is not found. */
export interface InvoiceTemplatesRepositoryPort {
  /** Archived templates too, oldest first. */
  listTemplates(
    office: InvoiceOfficeRef,
    tx?: TransactionContext,
  ): Promise<InvoiceTemplateRecord[]>;
  findTemplate(
    office: InvoiceOfficeRef,
    templateId: string,
    tx?: TransactionContext,
  ): Promise<InvoiceTemplateRecord | null>;
  insertTemplate(
    template: NewInvoiceTemplate,
    tx: TransactionContext,
  ): Promise<InvoiceTemplateRecord>;
  updateTemplate(
    office: InvoiceOfficeRef,
    templateId: string,
    patch: InvoiceTemplatePatch,
    tx: TransactionContext,
  ): Promise<InvoiceTemplateRecord | null>;
  insertVersion(
    version: NewInvoiceTemplateVersion,
    tx: TransactionContext,
  ): Promise<InvoiceTemplateVersionRecord>;
  /** Newest first. */
  listVersions(
    office: InvoiceOfficeRef,
    templateId: string,
  ): Promise<InvoiceTemplateVersionRecord[]>;
  findVersion(
    office: InvoiceOfficeRef,
    templateId: string,
    versionNo: number,
    tx?: TransactionContext,
  ): Promise<InvoiceTemplateVersionRecord | null>;
}
