/** The PDF of an invoice: its snapshot, or for a draft what it computes to now. */
import { AppError } from '../../../shared/errors.js';
import { loadInvoiceFile } from './invoice-file.js';
import {
  compute,
  type InvoiceOfficeDecision,
  type InvoiceUseCaseDeps,
  readClient,
  readInvoice,
  readTemplateRows,
  renderMeta,
} from './invoices.js';
import { revisionNotFound } from './revisions.js';
import { requireComputed } from './rules.js';

export interface InvoicePdf {
  readonly bytes: Uint8Array;
  /** The invoice number, safe as a file name. */
  readonly filename: string;
}

/** A number format may hold characters a file name cannot. */
const fileName = (number: string) => `${number.replace(/[\\/:*?"<>|\p{Cc}]/gu, '-')}.pdf`;

export class ExportInvoicePdfUseCase {
  constructor(private readonly deps: InvoiceUseCaseDeps) {}

  async execute(input: {
    readonly decision: InvoiceOfficeDecision;
    readonly invoiceId: string;
    readonly revision: number | undefined;
  }): Promise<InvoicePdf> {
    const { decision, invoiceId } = input;
    const { deps } = this;
    const invoice = await readInvoice(deps, decision, invoiceId);

    let computed = invoice.computedSnapshot;
    let revisionNo = invoice.revisionNo;
    if (input.revision !== undefined) {
      const revision = await deps.invoices.findRevision(decision.scope, invoiceId, input.revision);
      if (!revision) throw revisionNotFound();
      computed = revision.computedSnapshot;
      revisionNo = revision.revisionNo;
    } else if (!computed) {
      if (invoice.status === 'void') {
        throw new AppError({
          code: 'INVOICE_NOT_PRINTABLE',
          message: 'This draft was voided with formula errors, so there is nothing to print',
          statusCode: 409,
          exposeMessage: true,
        });
      }
      const file = await loadInvoiceFile(deps, decision, invoice);
      const client = await readClient(deps, decision, invoice.clientId, { choosing: false });
      const templateRows = await readTemplateRows(deps, decision, invoice);
      computed = requireComputed(compute(invoice, client, templateRows, file?.values));
    }

    const meta = await renderMeta(deps, decision, invoice, computed, revisionNo);
    return {
      bytes: await deps.renderer.render(computed, meta),
      filename: fileName(meta.number),
    };
  }
}
