import { type ReceiptContentType, ReceiptContentTypeSchema } from '@qrew/contracts';
import { AppError, ConflictError, NotFoundError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeRef } from './wallets.js';

/** How long a signed upload or read link stays valid. */
export const RECEIPT_URL_TTL_SECONDS = 5 * 60;

export interface ReceiptRecord {
  readonly id: string;
  readonly expenseId: string;
  readonly storageKey: string;
  readonly contentType: ReceiptContentType;
  readonly bytes: number;
  readonly uploadedBy: string | null;
  readonly createdAt: Date;
}

export interface ReceiptRepositoryPort {
  listByExpense(
    office: OfficeRef,
    expenseId: string,
    tx?: TransactionContext,
  ): Promise<readonly ReceiptRecord[]>;
  find(
    office: OfficeRef,
    expenseId: string,
    id: string,
    tx?: TransactionContext,
  ): Promise<ReceiptRecord | null>;
  insert(
    office: OfficeRef,
    receipt: Omit<ReceiptRecord, 'createdAt'>,
    tx: TransactionContext,
  ): Promise<ReceiptRecord>;
  delete(office: OfficeRef, id: string, tx: TransactionContext): Promise<void>;
}

export const receiptNotFound = () => new NotFoundError('RECEIPT_NOT_FOUND', 'Receipt not found');
export const receiptAlreadyAdded = () =>
  new ConflictError('RECEIPT_ALREADY_ADDED', 'This upload is already attached');
export const receiptRejected = (code: string, message: string, statusCode = 422) =>
  new AppError({ code, message, statusCode });
export const receiptsNotConfigured = () =>
  new AppError({
    code: 'RECEIPTS_NOT_CONFIGURED',
    message: 'Receipt storage is not configured',
    statusCode: 503,
    exposeMessage: true,
  });

const EXTENSIONS: Readonly<Record<ReceiptContentType, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

/** Enough of a file to hold the longest signature below. */
export const SIGNATURE_BYTES = 12;

const matches = (content: Uint8Array, signature: string, offset = 0) =>
  [...signature].every((char, index) => content[offset + index] === char.charCodeAt(0));

/** The type the first bytes of a file say it is, or `null` for anything not accepted. */
export function detectContentType(start: Uint8Array): ReceiptContentType | null {
  if (matches(start, '\xff\xd8\xff')) return 'image/jpeg';
  if (matches(start, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (matches(start, 'RIFF') && matches(start, 'WEBP', 8)) return 'image/webp';
  if (matches(start, '%PDF-')) return 'application/pdf';
  return null;
}

const prefixOf = (area: string, office: OfficeRef, expenseId: string) =>
  `${area}/${office.tenantId}/${office.officeId}/${expenseId}/`;

const fileName = (id: string, contentType: ReceiptContentType) =>
  `${id}.${EXTENSIONS[contentType]}`;

/** Where the browser uploads to. A signed `PUT` URL is only ever issued for this area. */
export const uploadKey = (
  office: OfficeRef,
  expenseId: string,
  id: string,
  contentType: ReceiptContentType,
) => prefixOf('uploads/receipts', office, expenseId) + fileName(id, contentType);

/** Where a checked receipt is kept, out of reach of every upload URL. */
export const receiptKey = (
  office: OfficeRef,
  expenseId: string,
  id: string,
  contentType: ReceiptContentType,
) => prefixOf('receipts', office, expenseId) + fileName(id, contentType);

const UPLOAD_NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12})\.([a-z]+)$/;

/** The id and type of an upload key issued for this expense, or `null`. */
export function parseUploadKey(
  key: string,
  office: OfficeRef,
  expenseId: string,
): { readonly id: string; readonly contentType: ReceiptContentType } | null {
  const prefix = prefixOf('uploads/receipts', office, expenseId);
  const [, id, extension] = UPLOAD_NAME.exec(key.slice(prefix.length)) ?? [];
  const contentType = ReceiptContentTypeSchema.options.find(
    (type) => EXTENSIONS[type] === extension,
  );
  return key.startsWith(prefix) && id && contentType ? { id, contentType } : null;
}
