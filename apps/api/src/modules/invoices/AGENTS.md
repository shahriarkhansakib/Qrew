# `modules/invoices` — Agent Guide

The invoice engine ([ADR-0010](../../../../../docs/adr/0010-finance-and-invoices.md) §2). Invoice templates, invoices from draft to issued, revised or void, their ledger posting and their PDF.

## What

- Templates API under `/api/v1/tenants/{tenantId}/offices/{officeId}/invoice-templates` ([http/template-routes.ts](http/template-routes.ts)) and platform setup mirror under `/api/v1/platform/tenants/{tenantId}/offices/{officeId}/invoice-templates` ([http/platform-template-routes.ts](http/platform-template-routes.ts), `PLATFORM_OFFICE_MODULE_READ`/`UPDATE` + `requireGrantedModule('invoice_templates')`): list, get, versions, create or duplicate, save the draft, patch, publish, numbering and its preview, archive, restore. No delete.
- [application/templates.ts](application/templates.ts): `InvoiceTemplatesService`. [domain/](domain/): the draft diff, blank and copied documents, the number-format overlap check.
- [infrastructure/schema.ts](infrastructure/schema.ts):
  - `invoice_number_series`: named issued-number counters (name, prefix, reset period); the count lives in `numbering_counters` under `invoice_series:<id>`.
  - `invoice_templates`: kind, `document_type` (`bill` or `estimate`), `currency` (`NULL` = office currency), `number_series_id`, `code` (unique per office ignoring case), the working-draft `document` with `lock_version`, `latest_version_no`, `numbering`, default terms and due days, at most one `is_default` per office, kind and document type.
  - `invoice_template_versions`: published documents, numbered per template. Never updated.
  - `invoices`: pinned template version, status `draft | issued | void`, `draft_number` / `issued_number` (each unique per office), client or typed recipient, `document`, `header_values`, `computed_snapshot`, totals and dates.
  - `invoice_revisions`: append-only; `0` is the invoice as issued, later ones need a reason.
- Series API under `/invoice-number-series` of the office (and its platform mirror): `GET`, `POST`, `PATCH /{seriesId}`, writes with `office.invoice_template.numbering` on the office routes, the list also with `.read`. No delete. [application/series.ts](application/series.ts).
- Contracts: `packages/contracts/src/invoices.ts` (`InvoiceDocumentSchema`, `ComputedInvoiceSchema`, DTOs and requests).
- [domain/changes.ts](domain/changes.ts): `normalizeDocument` (server-set `origin` and `locked`, stored catalog), `classifyInvoiceChanges` and `findLockedRowChange`. Revisions reuse these.
- [domain/compute.ts](domain/compute.ts): header values and `computeDocument`; [domain/upgrade.ts](domain/upgrade.ts): carry-over and differences of a template upgrade.
- [application/](application/): one use case per route. `invoices.ts` drafts and the shared reads, `issue.ts` issue and void, `revisions.ts`, `export.ts` the PDF, `rules.ts`. [infrastructure/published-template-reader.ts](infrastructure/published-template-reader.ts) is the read side of templates.
- [http/routes.ts](http/routes.ts), under `/api/v1/tenants/{tenantId}/offices/{officeId}/invoices`, office scope (the keys need the `invoices` module): `GET /`, `GET /{id}` (`office.invoice.read`), `POST /` (`general.create`), `PUT /{id}` (`general.update` plus the keys below), `POST /{id}/preview` (`office.invoice.read`), `GET` and `POST /{id}/template-upgrade` (`general.update`), `POST /{id}/issue` (`general.issue`), `POST /{id}/void` (`general.void`), `POST /{id}/revisions` and `/revisions/preview` (`general.revise.values`), `GET /{id}/revisions` and `/revisions/{no}` (`office.invoice.read`), `GET /{id}/pdf?revision=` (`office.invoice.export`).
- Permissions: the `Invoices` catalog group (`office.invoice.*`, `office.invoice_template.*`). `office_owner` holds all (derived from `PERMISSION_CATALOG`); custom office roles may hold any subset. The `office.invoice_template.*` keys need the `invoice_templates` module; the others need `invoices`.
- [domain/document-contract.test.ts](domain/document-contract.test.ts), [domain/changes.test.ts](domain/changes.test.ts) and the `invoice*.integration.test.ts` files.
- PDF: the [`InvoiceRendererPort`](domain/invoice-renderer.ts) and its `pdfmake` adapter in [infrastructure/pdf/](infrastructure/pdf/), with Roboto Regular and Medium (as bold) and their `OFL.txt`. `unsupportedTextFields` names the fields that print `?`. Sample PDFs: `pnpm --filter @qrew/api invoices:pdf-samples`.
- Module keys: `invoices` (no dependencies) and `invoice_templates` (depends on `invoices`).

## How

- `InvoiceDocumentSchema` checks structure only (caps, unique ids, header grid, one `amount` column, cells naming real columns). Formulas are checked and computed by `@qrew/formula`; totals are computed on the server. A draft with formula errors saves with `computed: null`, `problems` and a total of `0`.
- **Removed rows:** a formula naming a row that is on the invoice's template version but not on the invoice reads `0`, and `formulaWarnings` names the line. It blocks nothing. `readTemplateRows` ([application/invoices.ts](application/invoices.ts)) loads the version only when a formula names something the document lacks. Drafts, previews, and the issue or revision just made return it; reading an issued invoice returns `[]`.
- A row's calculated amount prints blank, not `0.00`, when it is zero because an input was left empty.
- **Keys per change** (on top of `general.update`): a catalog row inserted or removed `rows.reserved`; any other row added or removed, and edits of a one-off row, `rows.custom`; moves `rows.arrange`; formulas and constants `structure.formulas`; sections, charges, header table and total label `structure.sections`; columns `structure.columns`. Cell values and invoice fields need no other key.
- A new row is `reserved` when a catalog row has its formula and description (a locked one: every cell); else `custom`. A locked row's values cannot change (including by replacing its column or moving the amount role), and a locked template row cannot be removed (`422 INVOICE_ROW_LOCKED`).
- `PUT` checks permissions before the transaction and compares `lockVersion` again under `FOR UPDATE`.
- Preview needs only the read key, except another client (`general.update`) or a new client field in the header (`structure.sections`).
- Drafts compute on read, so `client` header cells show the live client; only `input` header values are stored.
- **Snapshot rule:** an invoice with `computed_snapshot` is never recomputed and never reads the live client, in the list too. Only office and template names on the PDF are live.
- **Issue** is one transaction under a per-office advisory lock, so typed and counted numbers cannot collide: lock the invoice, then the client; refuse formula errors; take the issued number last through `takeInvoiceNumber` with the issue date as `now`; refuse a negative total; store the snapshot and revision `0`; post the charge. The issue date is the request's, else today in Dhaka. No recipient, no lines and a zero total are returned as `warnings`, not refused.
- **Typed number:** `number` on issue needs `office.invoice.number.type`, moves no counter, and answers `409 INVOICE_NUMBER_TAKEN` (naming the invoice) when used.
- **Due date:** `invoices.due_days` set means the due date follows the issue date; a `PUT` that changes `dueDate` clears it.
- **Currency:** an invoice takes its template's. `in_office_currency` invoices follow a relabel while draft. `exchangeRate` is office currency per 1 unit of the invoice currency; `EXP_<TOKEN>` totals are divided by it (`EXCHANGE_RATE_MISSING` without one). `computed.officeExpenseValues` keeps the originals, which a revision converts again.
- **Estimates** run the same code and post nothing.
- **Void** takes a draft or an issued invoice and is final. A voided draft stores a snapshot if it computes, so its `VOID` copy is frozen. One with formula errors has none: it is never computed again and its PDF answers `409 INVOICE_NOT_PRINTABLE`.
- **Revisions:** any change but cell values also needs `revise.structure` and the matching `rows.*` / `structure.*` key. Client, issued number and issue date never change. A revision of an office-currency invoice prints the current office currency, so after a relabel it differs from the earlier revisions, which keep theirs. `billedTo` and `client` header cells keep the printed values unless `refreshHeader` (`frozenClient` in [domain/compute.ts](domain/compute.ts)); a cell the edit adds reads the live client. Nothing changed: `409 INVOICE_REVISION_NO_CHANGES`.
- **Ledger** (bills only, in the invoice's currency; `LedgerService` of finances, `sourceType: 'invoice'`, client locked, whether or not `finances` is on): issue posts `charge` on the issue date; a revision that changes the total posts `charge_reversal` and `charge` dated today; void of an issued invoice posts `charge_reversal` dated today. A free-standing or zero total posts nothing.
- An upgrade takes the new version's document, keeps the invoice's values by row and column id (locked rows take the template's) and keeps every row the invoice added. A result over the document limits answers `409 INVOICE_UPGRADE_INVALID`.
- **File invoices** (`kind: 'file'`, `invoices.file_id`, set exactly for that kind):
  - A `file` header source reads `number`, `title`, `stage`, `client_name` or a file custom field; `EXP_<TOKEN>` is the file's non-voided expenses of that category (`0` when there are none). Both are refused in `general` templates and invoices (`422`). [domain/file-values.ts](domain/file-values.ts) hands `file` cells to the engine as `input` cells, so `@qrew/formula` knows nothing of files; an editor that previews with the engine must do the same.
  - A missing custom field is `FILE_VALUE_MISSING` on its cell; it, or `FILE_VALUE_NOT_NUMERIC`, stops the computation only when a formula reads the cell.
  - Drafts compute on read, in the list too (the stored `total_minor` is as of the last save, and is what `sort=total` uses). Issue freezes the values: cells and `computed.expenseValues`. A revision keeps them unless `refreshHeader`.
  - Keys are `office.invoice.file.*`; `rows.*` and `structure.*` are shared. Routes admit either kind's key, then demand the one of the invoice ([application/kind-permissions.ts](application/kind-permissions.ts)).
  - Creating needs `ops_files` on and a file of the office that is not cancelled or archived; a file cancelled or archived later does not block issue. The invoice takes the file's client, and can only be moved to it while the file has one; issue refuses a draft whose file has another client by then (`FILE_CLIENT_MISMATCH`).
  - Lock order: invoice, file, client. Expenses, payments and file edits lock the file first too ([application/invoice-file.ts](application/invoice-file.ts)).
  - `{FILE_NO}` in a number format is the file's display number. `GET /invoices?fileId=` lists a file's invoices.
- **Templates:**
  - Routes authorize the permission, which needs the `invoice_templates` module. The list (no documents) also opens with `office.invoice.general.create`, so invoice staff can pick a published template with only `invoices` enabled. A draft save needs one permission per changed part: header table `header_fields`; rows, charges and every formula (column, subtotal, grand total) `rows`; reserved rows `reserved_items`; columns, sections, constants and total label `layout`. Removing a column is `layout` only.
  - Template writes take one advisory lock per office, so the code, default and number checks cannot race. Each write and its audit log share that transaction. Do not query on another connection inside it (the draft permissions are checked before): the pool can run dry.
  - A draft may hold formula errors (`problems` in the response); publish answers `422` with all of them, and `409 NOTHING_TO_PUBLISH` when the draft equals the latest version.
  - Currency and type change only while the template has no invoices (`409 TEMPLATE_HAS_INVOICES`); create locks the template `FOR SHARE` and the update `FOR UPDATE`. Changing the code or series also needs `numbering`.
  - Counters are `invoice_template:<id>:draft` and `:issued`, or `invoice_series:<id>` for issued numbers on a series; `{PREFIX}` is the code, or the series prefix there. Creating, changing a code or saving numbering answers `409 INVOICE_NUMBER_FORMAT_CONFLICT` if another template of the office (archived too) could print the same draft or issued number. The check ignores case.
  - Publishing makes a template the default when its kind and type have none. Archiving clears the default; an archived template refuses draft saves, publishing and becoming default, but its name, code and numbering stay editable.
  - A duplicate copies the document under new ids, the description and default terms; it gets the default numbering.
- Database checks: an issued invoice has a number, issue date and snapshot; a void one has a reason and time; never both a client and a recipient name.
- Composite `(tenant_id, office_id, ...)` foreign keys. `(template_id, template_version_id)` is one key, so an invoice cannot pin another template's version. Clients and used versions are `RESTRICT`.
- Every repository method takes tenant and office; writes and their audit log share one `UnitOfWork`.
- Money: decimal strings in documents, integer minor units for totals.
- PDF input is a `ComputedInvoice` plus `InvoiceRenderMeta`; the renderer computes and rounds nothing. Every printed string goes through `toPrintable`, so add new printed fields there.
- PDF layout: one table for all sections (headings repeat); rows that must share a page get a row span in a zero-width first column. Numbers are `noWrap`, so widths come from font metrics: portrait, then landscape, then a smaller font. A stored column `width` is a relative weight (none stored: by content).
- Kinds are `general` and `file` (`AVAILABLE_INVOICE_KINDS`); `order` comes later.
- `pdfWarnings` in the invoice response is `unsupportedTextFields` of what would print; empty while a draft does not compute.

## Why

- **The overlap check compares formats, not used numbers:** it cannot see numbers printed before a code, format or reset period changed. So always take a number through `takeInvoiceNumber` ([application/invoice-numbers.ts](application/invoice-numbers.ts)), which skips used ones.
- **Documents as JSON:** a template is read and frozen as a whole, and an issued invoice must not change when its template does.
- **Snapshots:** `computed_snapshot` keeps what was printed, whatever later changes to the client, template or engine.
- **A library, no browser:** the API has 512 MB; 500 rows render in about 0.5 s (about 1 s with 20 columns).
- **No ligatures in the PDF:** a ligature glyph loses letters on copy and search. The switch is set only on strings with `ff`, `fi` or `fl`, because pdfkit skips its layout cache for runs with font features (13 s instead of 1 s on a full table).
- **One migration for the whole engine:** the API, PDF and editor work can proceed in parallel.
- **Server-set origin:** the key a change needs depends on where a row came from, so the client's claim cannot be trusted.
