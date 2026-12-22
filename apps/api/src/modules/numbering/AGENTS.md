# `modules/numbering` — Agent Guide

One numbering service for every module that numbers records (orders now; clients, files, suppliers and invoice templates later).

## What

- [domain/numbering.ts](domain/numbering.ts): `NumberingRequest`, `NumberingOfficeRef` and `NumberingCounterRepositoryPort`.
- [application/numbering-service.ts](application/numbering-service.ts): `NumberingService.take(office, request, tx)` takes the next number inside the caller's transaction; `previewNext` shows it without reserving it. Bad formats answer `400 INVALID_NUMBER_FORMAT`, a `{FILE_NO}` format without a file number `400 NUMBER_FILE_NO_REQUIRED`.
- [infrastructure/](infrastructure/): `numbering_counters` (`schema.ts`) and `DrizzleNumberingCounterRepository`.
- Format tokens, parsing, validation, rendering and the `numbering` config shape (`format`, `resetPeriod`, `prefix`) are pure code in `packages/contracts/src/numbering.ts`. There are no routes: modules call the service and later wiring copies the config shape.

## How

- Callers import only [index.ts](index.ts) and pass their own transaction (`UnitOfWork`). `take` is one `INSERT .. ON CONFLICT DO UPDATE last_number + 1 RETURNING`: the row lock lasts until the caller commits, so parallel takes are serialized and gapless, and a rollback gives the number back.
- A counter is keyed by `(office, scope, period_key)`. `scope` names the counter (`orders`, `invoice_template:<id>:draft`, `invoice_template:<id>:issued`), so one owner can have several. `period_key` is `all`, `YYYY` (yearly) or `YYYY-MM` (monthly), read from the UTC fields of `now`. By default `now` is the office date (`Asia/Dhaka`); a caller that dates a record passes that date at UTC midnight.
- Tokens include `{MMM}` (`JAN`) and `{DD}`.
- With `stepLimit`, `take` steps over used numbers one at a time (then jumps past the highest), so a single typed number costs no gap. `previewNext` skips them too. `nextSequence` and `setNextSequence` read and move a counter for a user-managed series.
- Orders: `CreateOrderUseCase` uses the service when `orders.numbering.format` is set; otherwise it keeps the `prefix` / `#<number>` path. `orders.number` still comes from `order_counters`.

## Why

- The counter does not store the format, so changing a format mid-year continues the sequence.
- Callers pass `isUsed`, which looks a number up in their own table. A changed reset period starts a new counter that can print an old number again; `take` then steps or jumps past it. Without it, a unique index would refuse the record, the rollback would give the number back, and every later attempt would fail.
- Numbers are never reused: switching a reset period to `never` seeds the new `all` counter from the highest counter of that scope.
- A yearly reset needs `{YYYY}`/`{YY}` in the format and a monthly one also `{MM}` (`400`; config PUT `422`), or restarted sequences would repeat a display number.
- `{SEQ:n}` pads to at least `n` digits and grows past it, because truncating would repeat a number.
