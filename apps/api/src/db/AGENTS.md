# `src/db` — Agent Guide

The connection to PostgreSQL and the shared way to use a transaction.

## What

- [client.ts](client.ts): `createDatabase` (pool of 10 and Drizzle), `resolveDbExecutor` (the transaction when there is one, else the pool), `DrizzleUnitOfWork` and `DrizzleAuditRepository`.
- [schema.ts](schema.ts): re-exports the tables of every module for Drizzle's types. The tables themselves live in each module's `infrastructure/schema.ts`.
- [money-list.ts](money-list.ts): what the expense, requisition, wallet and payment lists share: search text, date filters, sorting and group totals.

## How

- A repository method takes an optional `tx` and starts with `resolveDbExecutor(this.db, tx)`.
- Inside `unitOfWork.execute`, pass `tx` to **every** call. A call without it takes a second connection and does not see the open changes; ten of those at once empty the pool.
- `executeWithAdvisoryLock` is for the rare step that must run alone and has no row to lock. Prefer `SELECT ... FOR UPDATE`.
- Add a new module's schema to `schema.ts`. `drizzle.config.ts` finds the file for migrations by its path.

## Why

- The unit of work is opaque outside this folder, so use cases never import Drizzle.
- Without the pool's `error` listener, a connection dropped while idle would end the process.

## Guardrails

- Forward-only migrations with `pnpm db:generate` and `pnpm db:migrate`; never `drizzle-kit push`.
- Office tables carry `tenant_id` and `office_id` with composite foreign keys ([ADR-0003](../../../../docs/adr/0003-uuidv7-and-composite-tenant-fks.md)), so a row can't point into another office.
