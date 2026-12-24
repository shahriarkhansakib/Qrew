/** Invoice records and the repository ports the use cases depend on. */
import type {
  ComputedInvoice,
  InvoiceDocument,
  InvoiceDocumentType,
  InvoiceHeaderValues,
  InvoiceKind,
  InvoiceNumbering,
  InvoiceStatus,
  InvoiceTemplateStatus,
  ListInvoicesQuery,
  NumberResetPeriod,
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
  /** Set exactly when `kind` is `file`. */
  readonly fileId: string | null;
  readonly status: InvoiceStatus;
  readonly draftNumber: string;
  readonly issuedNumber: string | null;
  readonly clientId: string | null;
  readonly recipientName: string | null;
  readonly document: InvoiceDocument;
  readonly headerValues: InvoiceHeaderValues;
  /** What was printed: set on issue (or on voiding a draft). `null` while a draft. */
  readonly computedSnapshot: ComputedInvoice | null;
  readonly documentType: InvoiceDocumentType;
  readonly totalMinor: number;
  readonly currency: string;
  /** Its amounts are office-currency amounts; else `currency` is fixed. */
  readonly inOfficeCurrency: boolean;
  /** While set, the due date is this many days after the issue date. */
  readonly dueDays: number | null;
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
    | 'fileId'
    | 'clientId'
    | 'recipientName'
    | 'document'
    | 'totalMinor'
    | 'currency'
    | 'dueDate'
    | 'paymentTerms'
    | 'documentType'
    | 'inOfficeCurrency'
    | 'dueDays'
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
    | 'dueDays'
    | 'currency'
    | 'paymentTerms'
    | 'status'
    | 'issuedNumber'
    | 'computedSnapshot'
    | 'revisionNo'
    | 'voidReason'
    | 'voidedAt'
    | 'voidedBy'
  >
>;

/** One saved state of an issued invoice; `0` is the invoice as issued. */
export interface InvoiceRevisionRecord {
  readonly id: string;
  readonly invoiceId: string;
  readonly revisionNo: number;
  readonly document: InvoiceDocument;
  readonly computedSnapshot: ComputedInvoice;
  readonly totalMinor: number;
  readonly reason: string | null;
  /** Tenant membership id of the actor. */
  readonly authorId: string | null;
  readonly createdAt: Date;
}

export type NewInvoiceRevision = InvoiceOfficeRef & Omit<InvoiceRevisionRecord, 'id' | 'createdAt'>;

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
    tx?: TransactionContext,
  ): Promise<boolean>;
  /** The invoice of the office that has this issued number. */
  findByIssuedNumber(
    office: InvoiceOfficeRef,
    number: string,
    tx: TransactionContext,
  ): Promise<{ readonly id: string; readonly draftNumber: string } | null>;
  findInvoiceKind(office: InvoiceOfficeRef, id: string): Promise<InvoiceKind | null>;
  insertInvoice(input: NewInvoice, tx: TransactionContext): Promise<InvoiceRecord>;
  /** Applies the changes and moves `lockVersion` up by one. */
  updateInvoice(
    office: InvoiceOfficeRef,
    id: string,
    changes: InvoiceChanges,
    tx: TransactionContext,
  ): Promise<InvoiceRecord>;
  insertRevision(input: NewInvoiceRevision, tx: TransactionContext): Promise<void>;
  /** Oldest first. */
  listRevisions(
    office: InvoiceOfficeRef,
    invoiceId: string,
  ): Promise<readonly InvoiceRevisionRecord[]>;
  findRevision(
    office: InvoiceOfficeRef,
    invoiceId: string,
    revisionNo: number,
  ): Promise<InvoiceRevisionRecord | null>;
}

export interface InvoiceTemplateRecord {
  readonly id: string;
  readonly kind: InvoiceKind;
  readonly name: string;
  readonly code: string;
  readonly status: InvoiceTemplateStatus;
  readonly documentType: InvoiceDocumentType;
  /** `null`: the office currency. */
  readonly currency: string | null;
  readonly numberSeriesId: string | null;
  readonly numbering: InvoiceNumbering;
  readonly defaultPaymentTerms: string | null;
  readonly defaultDueDays: number | null;
}

export interface PublishedVersionRecord {
  readonly id: string;
  readonly versionNo: number;
  readonly document: InvoiceDocument;
}

export interface InvoiceSeriesRecord {
  readonly id: string;
  readonly name: string;
  readonly prefix: string;
  readonly resetPeriod: NumberResetPeriod;
}

/** Read side of templates; templates are written by their own use cases. */
export interface PublishedTemplateReaderPort {
  findTemplate(
    office: InvoiceOfficeRef,
    templateId: string,
    tx?: TransactionContext,
  ): Promise<InvoiceTemplateRecord | null>;
  /** Keeps the template's currency, type and series as read until the transaction ends. */
  lockTemplate(
    office: InvoiceOfficeRef,
    templateId: string,
    tx: TransactionContext,
  ): Promise<InvoiceTemplateRecord | null>;
  findSeries(
    office: InvoiceOfficeRef,
    seriesId: string,
    tx?: TransactionContext,
  ): Promise<InvoiceSeriesRecord | null>;
  /** `null` until the template is first published. */
  findLatestVersion(
    office: InvoiceOfficeRef,
    templateId: string,
    tx?: TransactionContext,
  ): Promise<PublishedVersionRecord | null>;
  findVersionById(
    office: InvoiceOfficeRef,
    versionId: string,
    tx?: TransactionContext,
  ): Promise<PublishedVersionRecord | null>;
}
