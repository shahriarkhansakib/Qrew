# `modules/idempotency` — Agent Guide

A write that a client may send twice happens once: a double click, a retry or a slow connection gets the first answer again.

## What

- [application/idempotent-writes.ts](application/idempotent-writes.ts): `IdempotentWrites.execute(request, write)`, `findReplay`, `personalRequest` (one person, one operation) and `hashRequest`.
- [domain/idempotency.ts](domain/idempotency.ts): `IdempotentRequest`, `StoredResponse` and `IdempotencyRepositoryPort`.
- [infrastructure/](infrastructure/): `idempotency_keys` (`schema.ts`) and `DrizzleIdempotencyRepository`.
- Used by `modules/commerce` (orders and storefront checkout), `modules/finances` (payments, adjustments) and `modules/wallets` (expenses, requisitions, settlements, adjustments). There are no routes here.

## How

- Callers import only [index.ts](index.ts). A new money route reads the optional `Idempotency-Key` header (`IdempotencyKeySchema`), passes it to its use case, and replaces `unitOfWork.execute(...)` with `idempotentWrites.execute(personalRequest(decision, '<operation>', key, { ...pathIds, request }), ...)`.
- Same key and same request: the stored `201` body, and nothing is written. Same key with another request: `409 IDEMPOTENCY_KEY_REUSED`. A failed write rolls its key back, so it can be sent again.
- `write` returns the response DTO, not a record: the body is stored as JSON, so a `Date` would come back as text.
- Check permission, module and visibility **before** `execute`. A replay skips `write`, so a check inside it would not run.
- Everything inside `write` uses `tx`. Retries that wait for the key hold a connection each; a read outside the transaction could then find the pool empty and never finish.
- The stored key is `<operation> <membership id> <key>`; a website's is `web <channel id> <key>`; a staff order's is the bare key. A header can't contain a space, so these never meet.

## Why

- **The key is taken in the write's own transaction:** a concurrent retry waits for the first request, and nothing is left behind when it fails.
- **The header is optional on money routes** so clients that don't send one keep working. Orders and checkout require it, as before.
- **Staff order keys are per office, not per person.** They came first and stay as they were.
