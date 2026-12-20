# `modules/finances` — Agent Guide

The client ledger: an append-only list of entries per client with a running balance, payments, and client credit (ADR-0010 §3, part 1). Matching payments to invoices, dues and aging come in part 2.

## What

- [domain/ledger.ts](domain/ledger.ts): records, `LedgerRepositoryPort`, `ClientDirectoryPort` and `availableCredit`.
- [application/ledger-service.ts](application/ledger-service.ts): `LedgerService.post(tx, office, entry)`, the only writer of `ledger_entries`. The invoice engine calls it for `charge` and `charge_reversal`; there is no route that posts a charge.
- [application/ledger.ts](application/ledger.ts): the use cases behind the routes below.
- [infrastructure/](infrastructure/): `payments` and `ledger_entries` (`schema.ts`) and `DrizzleLedgerRepository`. The container backs `ClientDirectoryPort` with the commerce customer repository (a client is a `customers` row).
- [http/routes.ts](http/routes.ts), under `/api/v1/tenants/{tenantId}/offices/{officeId}/finances` (office scope, then `requireModule('finances')`):
  - `GET /clients/{clientId}/ledger?from&to&page&pageSize` (`office.finance.ledger.read`): `openingBalanceMinor` (entries dated before `from`), `closingBalanceMinor` (through `to`), `balanceMinor` (all entries), `availableCreditMinor`, and `items` oldest first, each with `balanceAfterMinor`.
  - `POST /clients/{clientId}/payments` `{ amountMinor, paidOn, method, reference?, note? }` (`ledger.record_payment`), `201` `{ payment, entry }`.
  - `POST /payments/{paymentId}/void` `{ reason }` (`ledger.void_payment`), `200` `{ payment, entry }`; the entry is the `payment_reversal`.
  - `POST /clients/{clientId}/credit/apply` `{ amountMinor, note? }` (`ledger.apply_credit`), `201` entry.
  - `POST /clients/{clientId}/adjustments` `{ amountMinor, reason }` (`ledger.adjust`), `201` entry.
- Errors: `404 CLIENT_NOT_FOUND` / `PAYMENT_NOT_FOUND` (also for another office's id), `409 PAYMENT_ALREADY_VOIDED`, `409 PAYMENT_CREDIT_ALREADY_APPLIED` (a void would take back applied credit), `409 INSUFFICIENT_CREDIT`, `422` for a zero or negative payment, a zero adjustment or a reversed date range.
- Grants: `tenant_owner` and `tenant_admin` hold all five `office.finance.ledger.*` keys; `office_manager` only `read`; `office_member` none.
- Activates module key `finances` (depends on `clients`). Turning it on needs a wiring re-sync merged at the same time.

## How

- `amount_minor` is signed from the client's side: positive, the client owes more. Check constraints fix the sign per kind: `charge` and `payment_reversal` positive, `charge_reversal` and `payment` negative, `adjustment` non-zero, `credit_applied` zero (it carries `applied_minor` instead). `payment_reversal` and `adjustment` need a reason.
- The balance is `sum(amount_minor)`; the running balance is a window sum ordered by `(occurred_on, id)`, so a back-dated entry changes the balances after it. Nothing stores a balance.
- Every write runs in one `UnitOfWork`: lock the client row (`ClientDirectoryPort.lockClient`), write, audit (`office.finance.payment.recorded`, `.voided`, `office.finance.credit.applied`, `office.finance.ledger.adjusted`). A void locks the payment first, so two voids make one reversal.
- Overpaying makes the balance negative: that is client credit. `credit_applied` only records intent (no balance effect); `availableCreditMinor = max(0, -balance - sum(applied))`, and applying more answers `409`. Part 2 will match it to invoices.
- Entries are dated by `occurred_on` (a payment: its `paidOn`; a reversal, applied credit or adjustment: today in UTC). Archived clients still take payments.
- Money is integer minor units in the office's single currency; DTOs carry no currency.

## Why

- **Append-only:** every balance can be explained by its entries; a void adds a reversing entry and keeps the payment row.
- **One writer (`LedgerService`)**, like `StockService`: the invoice engine will post charges without a second code path.
- **Window-sum balances over stored ones:** a back-dated payment or a later void cannot leave a stale running balance.
- **Separate module, not commerce:** finances grows (matching, dues, aging, expenses) and depends on commerce only through the client directory port.
- **Tests:** `domain/ledger.test.ts` and `finances-ledger.integration.test.ts`, grouped into `happy paths` / `edge cases` / `error cases`.
