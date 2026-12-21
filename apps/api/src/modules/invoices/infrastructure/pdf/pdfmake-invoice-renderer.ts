import type { ComputedInvoice } from '@qrew/contracts';
import pdfmake from 'pdfmake';
import type { InvoiceRendererPort, InvoiceRenderMeta } from '../../domain/invoice-renderer.js';
import { documentDefinition } from './document-definition.js';
import { BOLD_FONT, REGULAR_FONT } from './font-metrics.js';
import { toPrintable } from './printable-text.js';

pdfmake.addFonts({
  Roboto: {
    normal: REGULAR_FONT,
    bold: BOLD_FONT,
    italics: REGULAR_FONT,
    bolditalics: BOLD_FONT,
  },
});
// Nothing is fetched, and the only files read are the bundled fonts.
pdfmake.setUrlAccessPolicy(() => false);
pdfmake.setLocalAccessPolicy((file) => file === REGULAR_FONT || file === BOLD_FONT);

export function unsupportedTextFields(invoice: ComputedInvoice, meta: InvoiceRenderMeta): string[] {
  return toPrintable(invoice, meta).fields;
}

export class PdfmakeInvoiceRenderer implements InvoiceRendererPort {
  async render(invoice: ComputedInvoice, meta: InvoiceRenderMeta): Promise<Uint8Array> {
    const printed = toPrintable(invoice, meta);
    const definition = documentDefinition(printed.invoice, printed.meta);
    return new Uint8Array(await pdfmake.createPdf(definition).getBuffer());
  }

  unsupportedTextFields(invoice: ComputedInvoice, meta: InvoiceRenderMeta): string[] {
    return unsupportedTextFields(invoice, meta);
  }
}
