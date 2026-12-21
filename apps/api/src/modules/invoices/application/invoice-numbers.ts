import type { InvoiceNumbering } from '@qrew/contracts';
import { ConflictError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { NumberingService } from '../../numbering/index.js';
import type {
  InvoiceOfficeRef,
  InvoiceRepositoryPort,
  InvoiceTemplateRecord,
} from '../domain/invoices.js';

/** Two queries per skipped number, so the search has to stop somewhere. */
const MAX_ATTEMPTS = 1000;

/**
 * Takes the template's next draft or issued number, skipping numbers an invoice already has. A
 * changed code, format or reset period can print an old number again, and because a failed insert
 * also rolls the counter back, every later attempt would fail on that same number.
 */
export async function takeInvoiceNumber(
  deps: {
    readonly numbering: Pick<NumberingService, 'take'>;
    readonly invoices: Pick<InvoiceRepositoryPort, 'isNumberUsed'>;
  },
  office: InvoiceOfficeRef,
  template: Pick<InvoiceTemplateRecord, 'id' | 'code' | 'numbering'>,
  series: keyof InvoiceNumbering,
  tx: TransactionContext,
  now?: Date,
): Promise<string> {
  const { format, resetPeriod } = template.numbering[series];
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const { number } = await deps.numbering.take(
      office,
      {
        scope: `invoice_template:${template.id}:${series}`,
        format,
        resetPeriod,
        prefix: template.code,
        ...(now ? { now } : {}),
      },
      tx,
    );
    if (!(await deps.invoices.isNumberUsed(office, series, number, tx))) return number;
  }
  throw new ConflictError(
    'INVOICE_NUMBERS_TAKEN',
    'The next numbers of this template are already used; change its code or number format',
  );
}
