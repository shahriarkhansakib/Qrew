/**
 * Public surface of the invoice engine: invoice templates, invoices and their PDF (see
 * AGENTS.md).
 */
export { ExportInvoicePdfUseCase } from './application/export.js';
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
export { IssueInvoiceUseCase, VoidInvoiceUseCase } from './application/issue.js';
export {
  CreateInvoiceRevisionUseCase,
  GetInvoiceRevisionUseCase,
  ListInvoiceRevisionsUseCase,
  PreviewInvoiceRevisionUseCase,
} from './application/revisions.js';
export { InvoiceSeriesService } from './application/series.js';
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
export {
  createPlatformInvoiceTemplatesRouter,
  type PlatformInvoiceTemplatesRouterDeps,
} from './http/platform-template-routes.js';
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
