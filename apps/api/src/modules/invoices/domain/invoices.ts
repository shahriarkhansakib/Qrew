/** Invoice records and the repository ports the use cases depend on. */
import type {
  InvoiceDocument,
  InvoiceHeaderValues,
  InvoiceKind,
  InvoiceNumbering,
  InvoiceStatus,
  InvoiceTemplateStatus,
  ListInvoicesQuery,
} from '@qrew/contracts';
import type { TransactionContext } from '../../../shared/unit-of-work.js';

export interface InvoiceOfficeRef {
  readonly tenantId: string;
  readonly officeId: string;
}

export interface InvoiceRecord extends InvoiceOfficeRef {
  readonly id: string;
  readonly kind: InvoiceKind;
  readonly templateId: string;
  readonly templateVersionId: string;
  readonly templateVersionNo: number;
  readonly status: InvoiceStatus;
  readonly draftNumber: string;
  readonly issuedNumber: string | null;
  readonly clientId: string | null;
  readonly recipientName: string | null;
  readonly document: InvoiceDocument;
  readonly headerValues: InvoiceHeaderValues;
  readonly totalMinor: number;
  readonly currency: string;
  readonly exchangeRate: string | null;
  readonly issueDate: string | null;
  readonly dueDate: string | null;
  readonly paymentTerms: string | null;
  readonly revisionNo: number;
  readonly lockVersion: number;
  readonly voidReason: string | null;
  readonly voidedAt: Date | null;
  readonly voidedBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type NewInvoice = InvoiceOfficeRef &
  Pick<
    InvoiceRecord,
    | 'kind'
    | 'templateId'
    | 'templateVersionId'
    | 'draftNumber'
    | 'clientId'
    | 'recipientName'
    | 'document'
    | 'totalMinor'
    | 'currency'
    | 'dueDate'
    | 'paymentTerms'
  >;

export type InvoiceChanges = Partial<
  Pick<
    InvoiceRecord,
    | 'templateVersionId'
    | 'clientId'
    | 'recipientName'
    | 'document'
    | 'headerValues'
    | 'totalMinor'
    | 'exchangeRate'
    | 'issueDate'
    | 'dueDate'
    | 'paymentTerms'
  >
>;

export interface InvoiceRepositoryPort {
  listInvoices(
    office: InvoiceOfficeRef,
    query: ListInvoicesQuery,
  ): Promise<{ readonly items: readonly InvoiceRecord[]; readonly totalItems: number }>;
  /** With `tx`, locks the invoice row until the transaction ends. */
  findInvoice(
    office: InvoiceOfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<InvoiceRecord | null>;
  /** Whether any invoice of the office, void ones included, has this draft or issued number. */
  isNumberUsed(
    office: InvoiceOfficeRef,
    series: keyof InvoiceNumbering,
    number: string,
    tx: TransactionContext,
  ): Promise<boolean>;
  insertInvoice(input: NewInvoice, tx: TransactionContext): Promise<InvoiceRecord>;
  /** Applies the changes and moves `lockVersion` up by one. */
  updateInvoice(
    office: InvoiceOfficeRef,
    id: string,
    changes: InvoiceChanges,
    tx: TransactionContext,
  ): Promise<InvoiceRecord>;
}

export interface InvoiceTemplateRecord {
  readonly id: string;
  readonly kind: InvoiceKind;
  readonly code: string;
  readonly status: InvoiceTemplateStatus;
  readonly numbering: InvoiceNumbering;
  readonly defaultPaymentTerms: string | null;
  readonly defaultDueDays: number | null;
}

export interface PublishedVersionRecord {
  readonly id: string;
  readonly versionNo: number;
  readonly document: InvoiceDocument;
}

/** Read side of templates; templates are written by their own use cases. */
export interface PublishedTemplateReaderPort {
  findTemplate(
    office: InvoiceOfficeRef,
    templateId: string,
    tx?: TransactionContext,
  ): Promise<InvoiceTemplateRecord | null>;
  /** `null` until the template is first published. */
  findLatestVersion(
    office: InvoiceOfficeRef,
    templateId: string,
    tx?: TransactionContext,
  ): Promise<PublishedVersionRecord | null>;
}
