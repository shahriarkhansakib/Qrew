/**
 * Public surface of the invoice engine: invoice templates so far (see AGENTS.md); invoices land
 * here next.
 */
export {
  InvoiceTemplatesService,
  type InvoiceTemplatesUseCaseDeps,
} from './application/templates.js';
export type { InvoiceTemplatesRepositoryPort } from './domain/templates.js';
export {
  createInvoiceTemplatesRouter,
  type InvoiceTemplatesRouterDeps,
} from './http/template-routes.js';
export { DrizzleInvoiceTemplatesRepository } from './infrastructure/templates-repository.js';
