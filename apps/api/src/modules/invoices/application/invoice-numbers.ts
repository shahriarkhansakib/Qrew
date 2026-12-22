import type { InvoiceNumbering } from '@qrew/contracts';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { NumberingService } from '../../numbering/index.js';
import type {
  InvoiceOfficeRef,
  InvoiceRepositoryPort,
  InvoiceTemplateRecord,
} from '../domain/invoices.js';

/**
 * Takes the template's next draft or issued number, skipping numbers an invoice already has: a
 * changed code, format or reset period can print an old number again.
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
  options: { readonly now?: Date; readonly fileNo?: string | undefined } = {},
): Promise<string> {
  const { format, resetPeriod } = template.numbering[series];
  const { number } = await deps.numbering.take(
    office,
    {
      scope: `invoice_template:${template.id}:${series}`,
      format,
      resetPeriod,
      prefix: template.code,
      now: options.now,
      fileNo: options.fileNo,
      isUsed: (candidate) => deps.invoices.isNumberUsed(office, series, candidate, tx),
    },
    tx,
  );
  return number;
}
