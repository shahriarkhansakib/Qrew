/**
 * Public surface of the invoice engine. Tables, contracts and the PDF renderer so far (see
 * AGENTS.md); use cases and routes are exported from here as they land.
 */

export type { InvoiceRendererPort, InvoiceRenderMeta } from './domain/invoice-renderer.js';
export {
  PdfmakeInvoiceRenderer,
  unsupportedTextFields,
} from './infrastructure/pdf/pdfmake-invoice-renderer.js';
