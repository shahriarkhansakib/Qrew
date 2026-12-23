/**
 * The file of a `file` invoice. Inside a transaction `findFile` locks the row, so a use case
 * takes it after the invoice and before the client, the order expenses, payments and file
 * edits lock in.
 */
import { AppError, ConflictError, NotFoundError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { type OfficeRef, officeSettingsNotFound } from '../../commerce/index.js';
import type { FileRecord } from '../../files/index.js';
import { type InvoiceFile, minorToDecimal } from '../domain/file-values.js';
import type { InvoiceOfficeDecision, InvoiceUseCaseDeps } from './invoices.js';

export interface LoadedFile {
  readonly record: FileRecord;
  readonly values: InvoiceFile;
}

export async function findInvoiceFile(
  deps: InvoiceUseCaseDeps,
  decision: InvoiceOfficeDecision,
  fileId: string,
  tx?: TransactionContext,
): Promise<FileRecord> {
  const file = await deps.files.findFile(decision.scope, fileId, tx);
  if (!file) throw new NotFoundError('FILE_NOT_FOUND', 'File was not found in this office');
  return file;
}

/** A new invoice is not made for a file that is over with. A completed one can still be billed. */
export function assertFileBillable(file: FileRecord): void {
  if (file.archivedAt !== null) {
    throw new ConflictError('RECORD_ARCHIVED', 'Cannot invoice an archived file');
  }
  if (file.lifecycle === 'cancelled') {
    throw new ConflictError('FILE_CANCELLED', 'Cannot invoice a cancelled file');
  }
}

/** While the file has a client, its invoice can be moved to that client only. */
export function assertFileClient(file: FileRecord, clientId: string | null): void {
  if (file.clientId !== null && clientId !== file.clientId) {
    throw new AppError({
      code: 'FILE_CLIENT_MISMATCH',
      message: 'The invoice of a file is billed to the file client',
      statusCode: 422,
      details: [{ field: 'clientId', message: 'Use the client of the file' }],
      exposeMessage: true,
    });
  }
}

/** The office currency, which expenses are recorded in. */
export async function officeCurrencyOf(
  deps: InvoiceUseCaseDeps,
  decision: InvoiceOfficeDecision,
  tx?: TransactionContext,
): Promise<string> {
  const currency = await deps.officeSettings.findCurrency(decision.scope as OfficeRef, tx);
  if (!currency) throw officeSettingsNotFound();
  return currency;
}

/** Expense totals are integers in the office currency. */
export async function readFileValues(
  deps: InvoiceUseCaseDeps,
  decision: InvoiceOfficeDecision,
  file: FileRecord,
  tx?: TransactionContext,
  known?: readonly { readonly token: string }[],
): Promise<InvoiceFile> {
  const office = decision.scope as OfficeRef;
  const currency = await officeCurrencyOf(deps, decision, tx);
  const categories = known ?? (await deps.expenses.listCategories(office, tx));
  const totals = await deps.expenses.totalsByCategoryForFile(office, file.id, {}, tx);
  const totalOf = new Map(totals.map((total) => [total.token, total.totalMinor]));
  const names = file.clientId
    ? await deps.customers.findCustomerNamesByIds(office, [file.clientId], tx)
    : null;
  return {
    currency,
    number: file.displayNumber,
    title: file.title,
    stage: file.stageName,
    clientName: (file.clientId && names?.get(file.clientId)) || null,
    fields: file.fields,
    expenses: Object.fromEntries(
      categories.map(({ token }) => [
        `EXP_${token}`,
        minorToDecimal(totalOf.get(token) ?? 0, currency),
      ]),
    ),
  };
}

/** `null` for an invoice without a file. */
export async function loadInvoiceFile(
  deps: InvoiceUseCaseDeps,
  decision: InvoiceOfficeDecision,
  invoice: { readonly fileId: string | null },
  tx?: TransactionContext,
): Promise<LoadedFile | null> {
  if (!invoice.fileId) return null;
  const record = await findInvoiceFile(deps, decision, invoice.fileId, tx);
  return {
    record,
    values: await readFileValues(deps, decision, record, tx),
  };
}
