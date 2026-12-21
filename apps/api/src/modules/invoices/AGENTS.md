# `modules/invoices` — Agent Guide

The invoice engine ([ADR-0010](../../../../../docs/adr/0010-finance-and-invoices.md) §2). So far only the shared foundation exists: tables, contracts, permissions and module keys. There are no routes and no business logic yet.

## What

- [infrastructure/schema.ts](infrastructure/schema.ts):
  - `invoice_templates`: kind, `code` (unique per office ignoring case), the working-draft `document` with `lock_version`, `latest_version_no`, `numbering`, default terms and due days, at most one `is_default` per office and kind.
  - `invoice_template_versions`: published documents, numbered per template. Never updated.
  - `invoices`: pinned template version, status `draft | issued | void`, `draft_number` / `issued_number` (each unique per office), client or typed recipient, `document`, `header_values`, `computed_snapshot`, totals and dates.
  - `invoice_revisions`: append-only; `0` is the invoice as issued, later ones need a reason.
- Contracts: `packages/contracts/src/invoices.ts` (`InvoiceDocumentSchema`, `ComputedInvoiceSchema`, DTOs and requests).
- [domain/document-contract.test.ts](domain/document-contract.test.ts) and `invoice-tables.integration.test.ts`.
- Permissions: the `Invoices` catalog group (`office.invoice.*`, `office.invoice_template.*`). `tenant_owner` and `tenant_admin` hold all; `office_manager` the three read/export keys; `office_member` none. The `office.invoice_template.*` keys also need the `office_config` module.
- Module keys: `invoices` (no dependencies) and `invoice_templates` (depends on `office_config` and `invoices`).

## How

- `InvoiceDocumentSchema` checks structure only (caps, unique ids, header grid, one `amount` column, cells naming real columns). Formulas are checked and computed by `@qrew/formula`; totals are computed on the server.
- Database checks: an issued invoice has a number, issue date and snapshot; a void one has a reason and time; never both a client and a recipient name.
- Composite `(tenant_id, office_id, ...)` foreign keys. `(template_id, template_version_id)` is one key, so an invoice cannot pin another template's version. Clients and used versions are `RESTRICT`.
- Every repository method takes tenant and office; writes and their audit log share one `UnitOfWork`.
- Money: decimal strings in documents, integer minor units for totals.
- Only `office.invoice.general.*` keys exist; `file` and `order` keys and kinds come in Phase 2 (`AVAILABLE_INVOICE_KINDS`).

## Why

- **Documents as JSON:** a template is read and frozen as a whole, and an issued invoice must not change when its template does.
- **Snapshots:** `computed_snapshot` keeps what was printed, whatever later changes to the client, template or engine.
- **One migration for the whole engine:** the API, PDF and editor work can proceed in parallel.
