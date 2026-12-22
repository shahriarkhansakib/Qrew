# `modules/wallets` — Agent Guide

Staff wallets, requisitions, expense categories and expenses for the `wallets` and `expenses` office modules ([ADR-0010](../../../../../docs/adr/0010-finance-and-invoices.md)).

## What

- [domain/wallets.ts](domain/wallets.ts), [domain/expenses.ts](domain/expenses.ts): records, repository ports, `ExpenseTotalsPort` (what the invoice engine reads for `EXP_<TOKEN>`).
- [application/wallet-ledger.ts](application/wallet-ledger.ts): `WalletLedger.post(tx, office, entry)`, the only writer of `wallet_transactions`.
- [application/wallets.ts](application/wallets.ts), [application/requisitions.ts](application/requisitions.ts), [application/expenses.ts](application/expenses.ts): one use case per action; each writes `audit_logs` in the same `UnitOfWork`.
- [infrastructure/](infrastructure/): `wallets`, `wallet_transactions`, `requisitions`, `requisition_decisions`, `expense_categories`, `expenses` and their repositories.
- [http/wallet-routes.ts](http/wallet-routes.ts) (module `wallets`), under `/api/v1/tenants/{tenantId}/offices/{officeId}`:
  - `POST /wallets` `{ ownerMembershipId, name? }` (`office.wallet.create`; the owner must be an active office member, one wallet per member: `409 WALLET_EXISTS`), `GET /wallets`, `GET /wallets/{walletId}`, `GET /wallets/{walletId}/statement` (`office.wallet.read`; the statement is newest first and carries the balance)
  - `POST /wallets/{walletId}/settlements` `{ kind: return | reimbursement, amountMinor, note? }` (`office.wallet.settle`), `POST /wallets/{walletId}/adjustments` `{ amountMinor (signed), reason }` (`office.wallet.adjust`; no reason: `422`)
  - `POST /requisitions` `{ walletId?, amountMinor, purpose, fileId? }` (`office.requisition.create`; the DTO shows `number`, `requestedAmountMinor`, `approvedAmountMinor`), `GET /requisitions?walletId&fileId&status` (`office.requisition.read`), `POST /requisitions/{id}/approve` `{ approvedAmountMinor?, note? }` / `reject` `{ reason }` / `disburse` (`office.requisition.approve` / `reject` / `disburse`)
- [http/expense-routes.ts](http/expense-routes.ts) (module `expenses`):
  - `POST /expense-categories`, `PATCH /expense-categories/{id}`, `POST /expense-categories/{id}/archive` (`office.expense_category.manage`), `GET /expense-categories` (`office.expense_category.read`)
  - `POST /expenses` `{ walletId?, categoryId, amountMinor, description, fileId?, clientId?, spentOn? }` (`office.expense.create`), `GET /expenses?walletId&fileId&clientId&categoryId&status&from&to`, `GET /expenses/totals?fileId&from&to` (`office.expense.read`), `POST /expenses/{id}/void` `{ reason }` (`office.expense.void`)
- [http/platform-expense-category-routes.ts](http/platform-expense-category-routes.ts): platform setup mirror of `/expense-categories*` under `/api/v1/platform/tenants/{tenantId}/offices/{officeId}/expense-categories`, gated by `PLATFORM_OFFICE_MODULE_READ`/`UPDATE` and `requireGrantedModule('expenses')`.
- [index.ts](index.ts) is the only import path for other modules.

## How

- **The balance is the ledger.** Nothing stores it: it is `sum(amount_minor)` of the wallet's `wallet_transactions`. `WalletLedger.post` first locks the wallet row (`FOR UPDATE`), reads the sum and appends the entry with its `balance_after_minor`, so parallel writes line up and the statement always adds up. Entries are signed (credit `+`, debit `-`) and never updated or deleted. Wallets may go negative.
- **Entry kinds:** `disbursement` (+, once per requisition), `expense` (-), `expense_void` (+, at most once per expense, a unique index), `return` (-, staff hands cash back), `reimbursement` (+, the office pays staff), `adjustment` (either way, reason required).
- **Requisitions:** `pending → approved | rejected → disbursed`. Approve, reject and disburse are separate permissions and each is audited. The decision is a `requisition_decisions` row with a `step` (always 1 today), so a configurable chain adds steps and thresholds without a schema change. A wrong state answers `409 REQUISITION_STATE_CONFLICT`.
- **Own wallet only, opened on first use.** A requisition or expense is made on the actor's own wallet (`403 NOT_WALLET_OWNER` for another's); without `walletId` the wallet is created in the same transaction when the member has none (`ensureOwnWallet`; the `(office, owner)` unique index makes a race safe). `POST /wallets` stays for managers.
- **Categories:** the token is upper case (`FUEL`, read as `EXP_FUEL`), unique per office (`409 CATEGORY_TOKEN_TAKEN`). Expenses point at the category id, so renaming a token keeps history. Categories are archived, never deleted; an archived one takes no new expenses (`409 CATEGORY_ARCHIVED`).
- **Expense totals** (`ExpenseTotalsPort.totalsByCategoryForFile`) sum non-voided expenses per category for one file.
- **Scope:** every repository method takes `{ tenantId, officeId }`; composite FKs tie each table to its office. Routes authorize at office scope, which also checks the `wallets` or `expenses` module (`403 MODULE_DISABLED`).
- Money is an integer in minor units of the office currency (`MAX_MONEY_MINOR` per entry).
- Two lookups read tables of other modules with plain SQL (`office_assignments`, `customers`), because modules may not import each other's tables.

- **Accepted gaps, owner to decide:** nobody stops a requester who also holds `approve` or `disburse` from deciding their own requisition; settlements and adjustments have no own-wallet rule (they are office-wide by permission); statement order uses UUIDv7 ids made under the wallet lock, which assumes one API instance (add a per-wallet sequence before running several).

## Why

- A ledger with a lock beats a stored balance: there is nothing to drift, and a void is a visible reversing entry.
- `file_id` on `expenses` and `requisitions` references `ops_files(tenant_id, office_id, id)` (`ON DELETE RESTRICT`). `CreateRequisitionUseCase` and `CreateExpenseUseCase` validate `fileId` via `assertFileLinkValid` from `modules/files/index.ts` (`404 FILE_NOT_FOUND` for missing/other-office files, `422 FILE_CLIENT_MISMATCH` on expenses when both `clientId` and `fileId` are provided for different clients). A requisition's client comes from its file. Receipts are out of scope.
- Expenses point at their category and client with `ON DELETE RESTRICT`, so deleting either can never remove an expense and change a balance.
- System roles hold none of the new permissions yet: grant them through custom roles until the owner decides which system roles get them.
