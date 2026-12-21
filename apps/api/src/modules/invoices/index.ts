/**
 * Public surface of the invoice engine: invoice templates and the PDF renderer so far (see
 * AGENTS.md); invoices land here next.
 */
export {
  InvoiceTemplatesService,
  type InvoiceTemplatesUseCaseDeps,
} from './application/templates.js';
export type { InvoiceRendererPort, InvoiceRenderMeta } from './domain/invoice-renderer.js';
export type { InvoiceTemplatesRepositoryPort } from './domain/templates.js';
export {
  createInvoiceTemplatesRouter,
  type InvoiceTemplatesRouterDeps,
} from './http/template-routes.js';
export {
  PdfmakeInvoiceRenderer,
  unsupportedTextFields,
} from './infrastructure/pdf/pdfmake-invoice-renderer.js';
export { DrizzleInvoiceTemplatesRepository } from './infrastructure/templates-repository.js';
