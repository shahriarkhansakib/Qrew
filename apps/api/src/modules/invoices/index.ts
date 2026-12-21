/**
 * Public surface of the invoice engine: invoice templates, draft invoices and the PDF renderer (see
 * AGENTS.md).
 */
export {
  ApplyTemplateUpgradeUseCase,
  CreateInvoiceUseCase,
  GetInvoiceUseCase,
  GetTemplateUpgradeUseCase,
  type InvoiceUseCaseDeps,
  ListInvoicesUseCase,
  PreviewInvoiceUseCase,
  UpdateInvoiceUseCase,
} from './application/invoices.js';
export {
  InvoiceTemplatesService,
  type InvoiceTemplatesUseCaseDeps,
} from './application/templates.js';
export {
  classifyInvoiceChanges,
  findLockedRowChange,
  type InvoiceChangeKind,
  normalizeDocument,
} from './domain/changes.js';
export type { InvoiceRendererPort, InvoiceRenderMeta } from './domain/invoice-renderer.js';
export type { InvoiceTemplatesRepositoryPort } from './domain/templates.js';
export { createInvoicesRouter, type InvoicesRouterDeps } from './http/routes.js';
export {
  createInvoiceTemplatesRouter,
  type InvoiceTemplatesRouterDeps,
} from './http/template-routes.js';
export { DrizzleInvoiceRepository } from './infrastructure/invoice-repository.js';
export {
  PdfmakeInvoiceRenderer,
  unsupportedTextFields,
} from './infrastructure/pdf/pdfmake-invoice-renderer.js';
export { DrizzlePublishedTemplateReader } from './infrastructure/published-template-reader.js';
export { DrizzleInvoiceTemplatesRepository } from './infrastructure/templates-repository.js';
