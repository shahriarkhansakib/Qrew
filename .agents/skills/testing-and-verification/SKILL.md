---
name: testing-and-verification
description: >-
  Qrew TDD workflow (Vitest unit + real-PostgreSQL integration), Playwright E2E standards against Mailpit, and pre-completion verification checklist. Use when writing tests, fixing bugs, or verifying changes before reporting completion.
---

# Qrew Testing & Verification

1. **Test-First Workflow (No Mocked DB for Auth/Isolation):**
   - List positive, negative, cross-tenant, and cross-office guarantees before coding.
   - **Unit (`*.test.ts`):** Pure domain/policy logic with in-memory ports.
   - **Integration (`apps/api/tests/integration/*.test.ts`):** Real PostgreSQL 18 + Drizzle migrations + Better Auth (files run in parallel, each Vitest worker on its own `<name>_test_<worker>` database; `test-harness.ts` truncates its tables and swaps in `FastTestPasswordHasher`, a cheap scrypt for tests only, so seed hashes with `harness.container.passwordHasher`, never Better Auth's `hashPassword`; pass `realPasswordHasher: true` to test the real hash, as the authn tests do).
   - **Every route is tested for access automatically** (`route-guards` and `route-isolation` integration tests, which read the route list from the API itself). A new route fails them until it is known: add a valid body to `REQUESTS` in `tests/helpers/route-requests.ts`, and one record of every new office table to `addFullOffice()` in `tests/helpers/isolation-world.ts`. A route that is public, outside the OpenAPI document or open to every member needs a line with a reason in `route-guards.integration.test.ts`. Never skip a route to make them pass. Shortest loop: `vitest run route-guards route-isolation --project integration`.
   - **E2E (`apps/web/e2e/*.spec.ts`):** Live vertical slices (`Next.js :3000 -> /api/* -> Hono :8787 -> Postgres 18 + Mailpit :8029`).
2. **Mandatory Auth/Isolation & E2E Patterns:**
   - Assert unauthenticated (`401`), missing permission/unverified email (`403`), cross-tenant ID tampering (`403` + composite FK safety), cross-office tampering (`403`), and same-tx `audit_logs`.
   - Use unique per-run emails/slugs (`Date.now()` / UUID), poll `${MAILPIT_API_URL}/api/v1/messages` to open verification/reset links in the same Playwright `Page`, test cross-tenant isolation via a second `browser.newContext()`, and use accessible/testId selectors over arbitrary sleeps.
3. **Verification Loop (In Order):**
   - `pnpm format:check`
   - `pnpm lint` (`lint:biome` + `lint:arch`)
   - `pnpm typecheck`
   - `pnpm test:unit`
   - `docker compose ps` -> `pnpm db:migrate` -> `pnpm test:integration` (or `pnpm test`)
   - `pnpm build` -> `pnpm test:e2e`
   - `git status --short` (confirm no `.env` or secret files staged)
4. **Honest Reporting:** Never report `PASS` for unrun gates; cite exact commands, exit codes, and counts observed after your final edit.
