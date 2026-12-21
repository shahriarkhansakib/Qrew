/** Public surface of the invoice engine. Templates are only read so far (see AGENTS.md). */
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
  classifyInvoiceChanges,
  findLockedRowChange,
  type InvoiceChangeKind,
  normalizeDocument,
} from './domain/changes.js';
export { createInvoicesRouter, type InvoicesRouterDeps } from './http/routes.js';
export { DrizzleInvoiceRepository } from './infrastructure/invoice-repository.js';
export { DrizzlePublishedTemplateReader } from './infrastructure/published-template-reader.js';
