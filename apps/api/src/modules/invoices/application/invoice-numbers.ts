import type { InvoiceNumbering } from '@qrew/contracts';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { NumberingRequest, NumberingService } from '../../numbering/index.js';
import type {
  InvoiceOfficeRef,
  InvoiceRepositoryPort,
  InvoiceSeriesRecord,
  InvoiceTemplateRecord,
} from '../domain/invoices.js';

/** Typed numbers leave single used numbers behind; a longer run is a reused period. */
const ISSUED_STEP_LIMIT = 50;

export const seriesScope = (seriesId: string) => `invoice_series:${seriesId}`;

/**
 * What numbers a template's draft references or issued numbers: its own counter, or for issued
 * numbers its series, whose prefix and reset period then apply.
 */
export function invoiceNumberRequest(
  invoices: Pick<InvoiceRepositoryPort, 'isNumberUsed'>,
  office: InvoiceOfficeRef,
  template: Pick<InvoiceTemplateRecord, 'id' | 'code' | 'numbering'>,
  which: keyof InvoiceNumbering,
  series: InvoiceSeriesRecord | null,
  options: { readonly now?: Date; readonly fileNo?: string | undefined } = {},
  tx?: TransactionContext,
): NumberingRequest {
  const { format, resetPeriod } = template.numbering[which];
  const shared = which === 'issued' ? series : null;
  return {
    scope: shared ? seriesScope(shared.id) : `invoice_template:${template.id}:${which}`,
    format,
    resetPeriod: shared ? shared.resetPeriod : resetPeriod,
    prefix: shared ? shared.prefix : template.code,
    now: options.now,
    fileNo: options.fileNo,
    stepLimit: which === 'issued' ? ISSUED_STEP_LIMIT : 0,
    isUsed: (candidate, inner) => invoices.isNumberUsed(office, which, candidate, inner ?? tx),
  };
}

/**
 * Takes the template's next draft or issued number, skipping numbers an invoice already has: a
 * typed number, or a changed code, format or reset period, can leave one ahead of the counter.
 */
export async function takeInvoiceNumber(
  deps: {
    readonly numbering: Pick<NumberingService, 'take'>;
    readonly invoices: Pick<InvoiceRepositoryPort, 'isNumberUsed'>;
  },
  office: InvoiceOfficeRef,
  template: Pick<InvoiceTemplateRecord, 'id' | 'code' | 'numbering'>,
  which: keyof InvoiceNumbering,
  tx: TransactionContext,
  options: {
    readonly now?: Date;
    readonly fileNo?: string | undefined;
    readonly series?: InvoiceSeriesRecord | null;
  } = {},
): Promise<string> {
  const request = invoiceNumberRequest(
    deps.invoices,
    office,
    template,
    which,
    options.series ?? null,
    options,
    tx,
  );
  const { number } = await deps.numbering.take(office, request, tx);
  return number;
}
