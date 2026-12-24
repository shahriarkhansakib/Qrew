# `modules/wallets` — Agent Guide

Staff wallets, requisitions, expense categories and expenses for the `wallets` and `expenses` office modules ([ADR-0010](../../../../../docs/adr/0010-finance-and-invoices.md)).

## What

- [domain/wallets.ts](domain/wallets.ts), [domain/expenses.ts](domain/expenses.ts), [domain/receipts.ts](domain/receipts.ts): records, repository ports, `ExpenseTotalsPort` (what the invoice engine reads for `EXP_<TOKEN>`).
- [application/wallet-ledger.ts](application/wallet-ledger.ts): `WalletLedger.post(tx, office, entry)`, the only writer of `wallet_transactions`.
- [application/wallets.ts](application/wallets.ts), [application/requisitions.ts](application/requisitions.ts), [application/expenses.ts](application/expenses.ts), [application/receipts.ts](application/receipts.ts): one use case per action; each writes `audit_logs` in the same `UnitOfWork`.
- [application/visibility.ts](application/visibility.ts): the one place that decides whose money a person sees.
- [application/requisition-flags.ts](application/requisition-flags.ts): the two optional facts on a requisition.
- [infrastructure/](infrastructure/): `wallets`, `wallet_transactions`, `requisitions`, `requisition_decisions`, `expense_categories`, `expenses`, `expense_receipts` and their repositories.
- [http/wallet-routes.ts](http/wallet-routes.ts) (module `wallets`), under `/api/v1/tenants/{tenantId}/offices/{officeId}`:
  - `POST /wallets` `{ ownerMembershipId, name? }` (`office.wallet.create`; the owner must be an active office member, one wallet per member: `409 WALLET_EXISTS`), `GET /wallets`, `GET /wallets/{walletId}`, `GET /wallets/{walletId}/statement` (`office.wallet.read`; the statement is newest first and carries the balance)
  - `POST /wallets/{walletId}/settlements` `{ kind: return | reimbursement, amountMinor, note? }` (`office.wallet.settle`), `POST /wallets/{walletId}/adjustments` `{ amountMinor (signed), reason }` (`office.wallet.adjust`; no reason: `422`)
  - `POST /requisitions` `{ walletId?, amountMinor, purpose, fileId? }` (`office.requisition.create`; the DTO shows `number`, `requestedAmountMinor`, `approvedAmountMinor`), `GET /requisitions?walletId&fileId&status` (`office.requisition.read`), `POST /requisitions/{id}/approve` `{ approvedAmountMinor?, note? }` / `reject` `{ reason }` / `disburse` (`office.requisition.approve` / `reject` / `disburse`)
- [http/expense-routes.ts](http/expense-routes.ts) (module `expenses`):
  - `POST /expense-categories`, `PATCH /expense-categories/{id}`, `POST /expense-categories/{id}/archive` (`office.expense_category.manage`), `GET /expense-categories` (`office.expense_category.read`)
  - `POST /expenses` `{ walletId?, categoryId, amountMinor, description, fileId?, clientId?, spentOn? }` (`office.expense.create`), `GET /expenses?walletId&fileId&clientId&categoryId&status&from&to`, `GET /expenses/totals?fileId&from&to` (`office.expense.read`), `POST /expenses/{id}/void` `{ reason }` (`office.expense.void`)
- [http/receipt-routes.ts](http/receipt-routes.ts) (module `expenses`), under `.../expenses/{expenseId}/receipts`:
  - `POST /upload-url` `{ contentType, bytes }` answers `{ uploadUrl, storageKey, expiresAt }`; `POST /` `{ storageKey }` (`201`) after the browser's `PUT` (both `office.expense.receipt.upload`)
  - `GET /` and `GET /{receiptId}/link` `{ url, expiresAt }` (`office.expense.receipt.read` **and** `office.expense.read`), `DELETE /{receiptId}` (`204`, `office.expense.receipt.delete`)
- [http/platform-expense-category-routes.ts](http/platform-expense-category-routes.ts): platform setup mirror of `/expense-categories*` under `/api/v1/platform/tenants/{tenantId}/offices/{officeId}/expense-categories`, gated by `PLATFORM_OFFICE_MODULE_READ`/`UPDATE` and `requireGrantedModule('expenses')`.
- [index.ts](index.ts) is the only import path for other modules.

## How

- **Own money by default.** `office.wallet.read`, `office.expense.read` and `office.requisition.read` show a person's own records: a wallet they own, an expense paid from it, a requisition they asked for. The matching `read_all` key shows everyone's; approve, reject and disburse also show all requisitions. Every list takes a `MoneyView`. Every single record and action (settle, adjust, void, receipts, a `walletId` in a request) goes through `findVisibleWallet` or `findVisibleExpense` before its transaction, and a colleague's id answers the same `404` as an unknown one. A new route must do the same. `GET /expenses/totals` stays the total of the whole file, because invoices use it and it names no person.
- **Switches** (`controls` in the `wallets` module config, all off by default, changed on the platform configure route only): `ownMoneyOnly` leaves the wallet and expense `read_all` keys to the Office Owner (applied in `modules/authz`, so the access snapshot agrees); `flagSelfApproval` adds `decidedByRequester` and `flagApprovalAboveRequest` adds `approvedAboveRequest` to requisitions. A switch only takes access away. The audit entries for approve and disburse always hold both amounts and `actorIsRequester`.
- **The balance is the ledger.** Nothing stores it: it is `sum(amount_minor)` of the wallet's `wallet_transactions`. `WalletLedger.post` first locks the wallet row (`FOR UPDATE`), reads the sum and appends the entry with its `balance_after_minor`, so parallel writes line up and the statement always adds up. Entries are signed (credit `+`, debit `-`) and never updated or deleted. Wallets may go negative.
- **Entry kinds:** `disbursement` (+, once per requisition), `expense` (-), `expense_void` (+, at most once per expense, a unique index), `return` (-, staff hands cash back), `reimbursement` (+, the office pays staff), `adjustment` (either way, reason required).
- **Requisitions:** `pending → approved | rejected → disbursed`. Approve, reject and disburse are separate permissions and each is audited. The decision is a `requisition_decisions` row with a `step` (always 1 today), so a configurable chain adds steps and thresholds without a schema change. A wrong state answers `409 REQUISITION_STATE_CONFLICT`.
- **Own wallet only, opened on first use.** A requisition or expense is made on the actor's own wallet (another's answers `404`, or `403 NOT_WALLET_OWNER` to someone who may see it); without `walletId` the wallet is created in the same transaction when the member has none (`ensureOwnWallet`; the `(office, owner)` unique index makes a race safe). `POST /wallets` stays for managers.
- **Categories:** the token is upper case (`FUEL`, read as `EXP_FUEL`), unique per office (`409 CATEGORY_TOKEN_TAKEN`). Expenses point at the category id, so renaming a token keeps history. Categories are archived, never deleted; an archived one takes no new expenses (`409 CATEGORY_ARCHIVED`).
- **Expense totals** (`ExpenseTotalsPort.totalsByCategoryForFile`) sum non-voided expenses per category for one file.
- **Scope:** every repository method takes `{ tenantId, officeId }`; composite FKs tie each table to its office. Routes authorize at office scope, which also checks the `wallets` or `expenses` module (`403 MODULE_DISABLED`).
- **Receipts** live in the **private** bucket (`PrivateObjectStoragePort`, `R2_PRIVATE_BUCKET`), never the public image bucket. JPEG, PNG, WebP or PDF (`415`), up to 10 MB (`413`), 10 per expense (`409 RECEIPT_LIMIT_REACHED`). The browser `PUT`s under `uploads/`; confirm copies the object to a `receipts/` key no upload URL was signed for, then checks size, type and magic bytes on the copy (`422 RECEIPT_CONTENT_MISMATCH`), so a still-valid upload URL cannot change a stored receipt. Read links last 5 minutes. A voided expense keeps its receipts and takes no upload or delete (`409 EXPENSE_VOIDED`). Upload and delete lock the expense row, are audited, and reach only expenses the person may see. Without storage every receipt route answers `503 RECEIPTS_NOT_CONFIGURED`.
- Money is an integer in minor units of the office currency (`MAX_MONEY_MINOR` per entry).
- Two lookups read tables of other modules with plain SQL (`office_assignments`, `customers`), because modules may not import each other's tables.

- **Allowed on purpose** (owner, 2026-12-22): a requester who holds `approve` or `disburse` may decide their own requisition, and more may be approved than was asked. The switches above can flag both.
- **Accepted gaps, owner to decide:** the audit log has its own permission and shows money entries in full to whoever holds it, whatever the keys and switches above say; nothing sweeps a `receipts/` object whose removal failed (it is logged with its key); a deleted receipt can be attached again from a still-valid upload URL (audited as a new upload); someone who may settle or adjust may do so on their own wallet; statement order uses UUIDv7 ids made under the wallet lock, which assumes one API instance (add a per-wallet sequence before running several).

## Why

- Receipt files never pass through the API (1 MB body limit). Abandoned `uploads/` objects are removed by a bucket lifecycle rule ([deployment](../../../../../docs/deployment.md)).
- A ledger with a lock beats a stored balance: there is nothing to drift, and a void is a visible reversing entry.
- `file_id` on `expenses` and `requisitions` references `ops_files(tenant_id, office_id, id)` (`ON DELETE RESTRICT`). `CreateRequisitionUseCase` and `CreateExpenseUseCase` validate `fileId` via `assertFileLinkValid` from `modules/files/index.ts` (`404 FILE_NOT_FOUND` for missing/other-office files, `422 FILE_CLIENT_MISMATCH` on expenses when both `clientId` and `fileId` are provided for different clients). A requisition's client comes from its file.
- Expenses point at their category and client with `ON DELETE RESTRICT`, so deleting either can never remove an expense and change a balance.
- `office_owner` holds every office permission of this module (its grants are derived from the catalog); anyone else needs them through a custom role.
