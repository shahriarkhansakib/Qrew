# `modules/finances` — Agent Guide

The client ledger: an append-only list of entries per client with a running balance, payments, and client credit (ADR-0010 §3, part 1). Matching payments to invoices, dues and aging come in part 2.

## What

- [domain/ledger.ts](domain/ledger.ts): records, `LedgerRepositoryPort`, `ClientDirectoryPort` and `availableCredit`.
- [application/ledger-service.ts](application/ledger-service.ts): `LedgerService.post(tx, office, entry)`, the only writer of `ledger_entries`. The invoice engine calls it for `charge` and `charge_reversal`; there is no route that posts a charge.
- [application/ledger.ts](application/ledger.ts): the use cases behind the routes below.
- [infrastructure/](infrastructure/): `payments` and `ledger_entries` (`schema.ts`) and `DrizzleLedgerRepository`. The container backs `ClientDirectoryPort` with the commerce customer repository (a client is a `customers` row).
- [application/numbers.ts](application/numbers.ts): `takePaymentNumber` takes the money-receipt number (scope `payments`, default `MR-{SEQ:4}`) through `modules/numbering` in the payment's transaction. The format, prefix and reset period come from the office's `finances` module config `numbering`.
- [application/payment-methods.ts](application/payment-methods.ts), [infrastructure/payment-method-repository.ts](infrastructure/payment-method-repository.ts): per-office payment methods (`payment_methods`), seeded on first use with Cash, Bank transfer, Card, Mobile wallet and Cheque. Names are unique per office ignoring case.
- [http/routes.ts](http/routes.ts), under `/api/v1/tenants/{tenantId}/offices/{officeId}/finances` (office scope; the keys need the `finances` module). Reads need `office.finance.ledger.read`:
  - `GET /clients/{clientId}/ledger?from&to&page&pageSize`: `openingBalanceMinor` (entries dated before `from`), `closingBalanceMinor` (through `to`), `balanceMinor` (all entries), `availableCreditMinor` (`max(0, -balance)`), and `items` oldest first, each with `balanceAfterMinor`.
  - `GET /balances?search&filter=owed|credit&sort=balance|name&order&page&pageSize`: clients with a non-zero balance (`balanceMinor`, `availableCreditMinor`, `lastPaymentOn`).
  - `GET /payments?from&to&methodId&clientId&fileId&status&page&pageSize`: newest first by `paidOn`, with `totalMinor` of the recorded payments in the whole filtered set.
  - `GET /summary`: `totalOwedMinor`, `totalCreditMinor`, `collectedThisMonthMinor` (recorded payments with `paidOn` in the current Dhaka month).
  - `GET /payment-methods`: every method, archived too.
  - `POST /clients/{clientId}/payments` `{ amountMinor, paidOn, methodId, fileId?, receivedBy?, reference?, note? }` (`ledger.record_payment`), `201` `{ payment, entry }`; the payment has its `number`, `methodId` and a `methodName` snapshot. When `receivedBy` is set, the same transaction credits that member's wallet via `WalletCollectionPort` (`collection`, creating the wallet on first use; `409 WALLETS_MODULE_DISABLED` if `wallets` is off, `422` if not an active office member).
  - `POST /payments/{paymentId}/void` `{ reason }` (`ledger.void_payment`), `200` `{ payment, entry }`; the entry is the `payment_reversal`, and when `receivedBy` was set it also posts `collection_reversal` to that member's wallet in the same transaction. The payment keeps its number.
  - `POST /clients/{clientId}/adjustments` `{ amountMinor, reason, occurredOn? }` (`ledger.adjust`), `201` entry.
  - `POST /payment-methods` `{ name }`, `PATCH /payment-methods/{methodId}` `{ name }`, `POST /payment-methods/reorder` `{ ids }` (every method once), `POST /payment-methods/{methodId}/archive` (`office.finance.payment_methods.manage`). There is no delete.
- [http/platform-payment-method-routes.ts](http/platform-payment-method-routes.ts): platform setup mirror of `/finances/payment-methods*` under `/api/v1/platform/tenants/{tenantId}/offices/{officeId}/finances/payment-methods`, gated by `PLATFORM_OFFICE_MODULE_READ`/`UPDATE` and `requireGrantedModule('finances')`.
- Errors: `404 CLIENT_NOT_FOUND` / `PAYMENT_NOT_FOUND` / `PAYMENT_METHOD_NOT_FOUND` (also for another office's id), `409 PAYMENT_ALREADY_VOIDED`, `409 PAYMENT_METHOD_ARCHIVED`, `409 PAYMENT_METHOD_NAME_TAKEN`, `422` for a zero or negative payment, a zero adjustment, an adjustment dated in the future, a reversed date range or a partial reorder.
- Grants: `office_owner` holds all five `office.finance.*` keys of this module (`ledger.read`, `.record_payment`, `.void_payment`, `.adjust`, `payment_methods.manage`), derived from `PERMISSION_CATALOG`; custom office roles may hold any subset.
- Activates module key `finances` (depends on `clients`). Turning it on needs a wiring re-sync merged at the same time.

## How

- `amount_minor` is signed from the client's side: positive, the client owes more. Check constraints fix the sign per kind: `charge` and `payment_reversal` positive, `charge_reversal` and `payment` negative, `adjustment` non-zero. `payment_reversal` and `adjustment` need a reason.
- The balance is `sum(amount_minor)`; the running balance is a window sum ordered by `(occurred_on, id)`, so a back-dated entry changes the balances after it. Nothing stores a balance.
- Every write runs in one `UnitOfWork`: lock the client row (`ClientDirectoryPort.lockClient`; a payment with a file locks the file row first, the order file invoices use), write, audit (`office.finance.payment.recorded`, `.voided`, `office.finance.ledger.adjusted`, `office.finance.payment_method.created` / `.renamed` / `.archived` / `.reordered`). A void locks the payment first, so two voids make one reversal. Lock order when `receivedBy` is set: `file` (if any) -> `client` -> `wallet` (settlements lock `wallet` only, preventing deadlocks).
- Overpaying makes the balance negative: that is client credit (`availableCreditMinor = max(0, -balance)`). Applying credit to a specific invoice comes in part 2.
- Dates the server picks (a reversal, an adjustment without `occurredOn`, "this month") use `getTodayDateString()`, so `Asia/Dhaka` until offices have their own time zone. A payment is dated by the `paidOn` the client sends.
- `payments.file_id` references `ops_files(tenant_id, office_id, id)` (`ON DELETE RESTRICT`). `RecordPaymentUseCase` validates `fileId` via `assertFileLinkValid` from `modules/files/index.ts` (`404 FILE_NOT_FOUND` for missing/other-office files, `422 FILE_CLIENT_MISMATCH` when the file does not belong to the payment's client). A payment's `method_id` is an FK with `ON DELETE RESTRICT` and the method name is copied onto the payment.
- Archived clients still take payments.
- Money is integer minor units. A balance is per client **and currency**: `ledger_entries.currency` and `payments.currency` are `NULL` for the office currency, so a relabel moves them, and a code otherwise ([application/currency.ts](application/currency.ts)). Nothing converts between currencies.
- DTOs name the currency. Fields without one (`balanceMinor`, `totalMinor`, the summary totals) are in the office currency or the `currency` asked for; `balances`, `totals` and `byCurrency` hold one entry per currency. Payments and adjustments take an optional `currency`.
- Payments and adjustments lock the office currency `FOR SHARE` before the file and client, so a relabel cannot pass them.

## Why

- **Append-only:** every balance can be explained by its entries; a void adds a reversing entry and keeps the payment row.
- **One writer (`LedgerService`)**, like `StockService`: the invoice engine will post charges without a second code path.
- **`RESTRICT` on the client foreign keys:** an append-only ledger must not disappear through a cascade, so a client with entries or payments cannot be hard-deleted. Methods are archived, never deleted, for the same reason.
- **Window-sum balances over stored ones:** a back-dated payment or a later void cannot leave a stale running balance.
- **Separate module, not commerce:** finances grows (matching, dues, aging, expenses) and depends on commerce only through the client directory port.
- **Tests:** `domain/ledger.test.ts`, `application/ledger.test.ts` (Dhaka dating) and `finances-ledger.integration.test.ts`, grouped into `happy paths` / `edge cases` / `error cases`.
