# `apps/api` — Agent Guide

The Hono API of Qrew: a modular monolith on PostgreSQL 18 with Drizzle ([ADR-0001](../../docs/adr/0001-monorepo-and-modular-monolith.md)).

## What

- [src/server.ts](src/server.ts) starts and stops the process and runs the in-process schedule. [src/app.ts](src/app.ts) builds the HTTP app: middleware order, error answers, and where every module's router is mounted.
- [src/modules/](src/modules/): one folder per business area, each with its own guide. [src/composition/](src/composition/AGENTS.md) wires them, [src/shared/](src/shared/AGENTS.md) holds what all of them use, [src/db/](src/db/AGENTS.md) opens the database, [src/cli/](src/cli/AGENTS.md) holds the command-line tools.
- [drizzle/](drizzle/): the SQL migrations. [tests/](tests/): integration tests on a real database and their helpers; unit tests sit next to the code.

## How

- **Layers of a module:** `domain/` (types, policies, ports) ← `application/` (use cases) ← `infrastructure/` (Drizzle, adapters) and `http/` (thin routes). `pnpm lint:arch` refuses an import in the wrong direction. Other modules are reached through their `index.ts` only.
- **A request:** `app.ts` gives it an id and a per-request cache, checks its origin, size and NUL characters, then the route's own guard asks the authorization engine, then Zod validates, then one use case runs.
- **Errors:** throw an `AppError` subclass; `app.onError` turns it into the one error shape. Anything else is a `500` without details, logged and sent to the error tracker.
- **New route:** schemas in `packages/contracts`, a use case, a guarded OpenAPI route, wiring in `src/composition/container.ts`, tests in happy / edge / error sections.
- **Schema change:** edit the module's `infrastructure/schema.ts`, then `pnpm db:generate`, read the SQL, `pnpm db:migrate`.

## Why

- One process and one database keep a change and its audit entry in one transaction, and running costs low.
- Guards are mounted beside each route, not derived from the path, so what a route asks for can be read where it is.

## Guardrails

- Every tenant or office query takes the scope as an argument and filters on it. An id from a request is never enough.
- Source files stay under 600 lines (`pnpm agents:check`). Never edit an applied migration.
- Rate limits, caches and the schedule live in this one process. A second instance needs a decision first.
