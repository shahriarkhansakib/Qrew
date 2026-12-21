# `modules/invoices` — Agent Guide

The invoice engine ([ADR-0010](../../../../../docs/adr/0010-finance-and-invoices.md) §2). Draft invoices have routes; template editing, issuing, revising, voiding and PDF do not yet.

## What

- [infrastructure/schema.ts](infrastructure/schema.ts):
  - `invoice_templates`: kind, `code` (unique per office ignoring case), the working-draft `document` with `lock_version`, `latest_version_no`, `numbering`, default terms and due days, at most one `is_default` per office and kind.
  - `invoice_template_versions`: published documents, numbered per template. Never updated.
  - `invoices`: pinned template version, status `draft | issued | void`, `draft_number` / `issued_number` (each unique per office), client or typed recipient, `document`, `header_values`, `computed_snapshot`, totals and dates.
  - `invoice_revisions`: append-only; `0` is the invoice as issued, later ones need a reason.
- Contracts: `packages/contracts/src/invoices.ts` (`InvoiceDocumentSchema`, `ComputedInvoiceSchema`, DTOs and requests).
- [domain/changes.ts](domain/changes.ts): `normalizeDocument` (server-set `origin` and `locked`, stored catalog), `classifyInvoiceChanges` and `findLockedRowChange`. Revisions reuse these.
- [domain/compute.ts](domain/compute.ts): header values and `computeDocument`; [domain/upgrade.ts](domain/upgrade.ts): carry-over and differences of a template upgrade.
- [application/invoices.ts](application/invoices.ts): one use case per route. [infrastructure/published-template-reader.ts](infrastructure/published-template-reader.ts) is the read side of templates.
- [http/routes.ts](http/routes.ts), under `/api/v1/tenants/{tenantId}/offices/{officeId}/invoices`, office scope then `requireModule('invoices')`: `GET /`, `GET /{id}` (`office.invoice.read`), `POST /` (`general.create`), `PUT /{id}` (`general.update` plus the keys below), `POST /{id}/preview` (`office.invoice.read`), `GET` and `POST /{id}/template-upgrade` (`general.update`).
- Permissions: the `Invoices` catalog group (`office.invoice.*`, `office.invoice_template.*`). `tenant_owner` and `tenant_admin` hold all; `office_manager` the three read/export keys; `office_member` none. The `office.invoice_template.*` keys also need the `office_config` module.
- Module keys: `invoices` (no dependencies) and `invoice_templates` (depends on `office_config` and `invoices`).

## How

- `InvoiceDocumentSchema` checks structure only (caps, unique ids, header grid, one `amount` column, cells naming real columns). Formulas are checked and computed by `@qrew/formula`; totals are computed on the server. A draft with formula errors saves with `computed: null`, `problems` and a total of `0`.
- **Keys per change** (on top of `general.update`): a catalog row inserted or removed `rows.reserved`; any other row added or removed, and edits of a one-off row, `rows.custom`; moves `rows.arrange`; formulas and constants `structure.formulas`; sections, charges, header table and total label `structure.sections`; columns `structure.columns`. Cell values and invoice fields need no other key.
- A new row is `reserved` when a catalog row has its formula and description (a locked one: every cell); else `custom`. A locked row's values cannot change (including by replacing its column or moving the amount role), and a locked template row cannot be removed (`422 INVOICE_ROW_LOCKED`).
- `PUT` checks permissions before the transaction and compares `lockVersion` again under `FOR UPDATE`.
- Preview needs only the read key, except another client (`general.update`) or a new client field in the header (`structure.sections`).
- Drafts compute on read, so `client` header cells show the live client; only `input` header values are stored.
- An upgrade takes the new version's document, keeps the invoice's values by row and column id (locked rows take the template's) and keeps every row the invoice added. A result over the document limits answers `409 INVOICE_UPGRADE_INVALID`.
- Database checks: an issued invoice has a number, issue date and snapshot; a void one has a reason and time; never both a client and a recipient name.
- Composite `(tenant_id, office_id, ...)` foreign keys. `(template_id, template_version_id)` is one key, so an invoice cannot pin another template's version. Clients and used versions are `RESTRICT`.
- Every repository method takes tenant and office; writes and their audit log share one `UnitOfWork`.
- Money: decimal strings in documents, integer minor units for totals.
- Only `office.invoice.general.*` keys exist; `file` and `order` keys and kinds come in Phase 2 (`AVAILABLE_INVOICE_KINDS`).
- `pdfWarnings` is always empty until the renderer and export exist.

## Why

- **Documents as JSON:** a template is read and frozen as a whole, and an issued invoice must not change when its template does.
- **Snapshots:** `computed_snapshot` keeps what was printed, whatever later changes to the client, template or engine.
- **One migration for the whole engine:** the API, PDF and editor work can proceed in parallel.
- **Server-set origin:** the key a change needs depends on where a row came from, so the client's claim cannot be trusted.
