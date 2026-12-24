# Qrew — Agent Operating Contract

## 1. Scope & Architecture
Qrew is a multi-tenant B2B office-management SaaS built as a **pnpm + Turborepo modular monolith**:
- `apps/web` — Next.js 16 frontend + same-origin `/api/[...path]` proxy (and `/t/[tenantSlug]/*` tenant portals).
- `apps/api` — Hono + Node.js on PostgreSQL 18 + Drizzle ORM. Modules: `authn`, `authz`, `tenancy`, `platform-admin`, `commerce`, `files`, `finances`, `invoices`, `numbering`, `idempotency`, `wallets`; see [its guide](apps/api/AGENTS.md).
- `packages/contracts` — Pure Zod v4 transport schemas; `packages/config` — shared TS + ESLint boundary rules.
- `packages/formula` — Pure, dependency-light invoice formula engine (exact decimals, token DAG) shared with wiring; see its `AGENTS.md`.
- **Current vs. Planned:** `Platform -> Tenant -> Office`, invitations, roles, auditing and module entitlements (what a tenant and an office may use, ADR-0008 and ADR-0011) are built. Subscription plans can be edited but enforce nothing yet. `Department` and billing are planned—do not invent unrequested tables or business workflows.

## 2. Authority & Transparency
- **Precedence:** User decisions > `AGENTS.md` > `.agents/rules/` & `.agents/skills/` (or folder `AGENTS.md`) > `docs/`.
- **Seek approval before changing:** module/domain boundaries, authn/authz/isolation models, database schema architecture, major UX/theme conventions, or adding significant dependencies.
- **Verification honesty:** Never claim `PASS` without running the check after your final edit. Report exact commands, outcomes, and any skipped gates.

- **Living docs:** a PR that changes behaviour also updates every `AGENTS.md` it makes untrue, ADR status lines, `docs/deployment.md`, `docs/storefront-integration.md` and `docs/domain-glossary.md`. The text of an ADR is history: amend it or mark it replaced, never rewrite it. Other docs may be out of date.
- **Public repository:** no client details and no weakness that is still open in issues, PRs, commits or code comments. Tell the owner privately.

## 3. Non-Negotiable Invariants
- **Authn vs. Authz:** `modules/authn` (Better Auth, `organization`/`admin` plugins disabled) establishes `AuthenticatedIdentity` only. `modules/authz` enforces live PostgreSQL permissions per request across `platform`, `tenant`, and `office` scopes.
- **Identity Split (ADR-0007):** Universal accounts (`user`) vs. `/t/[tenantSlug]` tenant-scoped members (`tenant_memberships`) stay isolated. Admin (`platform_role_assignments`) and customer `user` paths are strictly partitioned.
- **Migrations:** Forward-only reviewed SQL via `pnpm db:generate` -> `pnpm db:migrate`. Never edit applied migrations or use `drizzle-kit push`. If `main` gained a migration with the same number as your branch's unmerged one, merge `main`, take `main`'s `apps/api/drizzle/meta/` files, delete your migration and run `pnpm db:generate` again (then reset only your local database); never hand-merge `meta/`. Until the first real client, production holds test data only: migrations must apply cleanly, but write no backfill or data-conversion logic and no shims for old rows; dropping or renaming a column is fine.
- **Same-Origin & Secrets:** Frontend calls `/api/*` via Next.js proxy; never leak secrets, tokens, or DB internals in logs or `500` responses.
- **Security baseline:** Dependabot (`.github/dependabot.yml`) for weekly npm and GitHub Actions updates plus security alerts; CI secret scan (`gitleaks` pinned binary + `.gitleaks.toml`) on every PR and `main`; rate limits on public auth and storefront checkout routes; delegation checks on role grants; no secrets in logs.
- **Mechanical Gates:** `pnpm lint` runs Biome (`biome.json`) + ESLint architecture boundaries (`pnpm lint:arch`). Let linters/tests enforce syntax and imports rather than duplicating them in prose.

## 4. Root Commands
- `pnpm dev` — start API (`:8787`) + Web (`:3000`)
- `pnpm format:check` / `pnpm format` — check or apply Biome formatting
- `pnpm lint` (`pnpm lint:biome` + `pnpm lint:arch`) — Biome + ESLint module boundaries
- `pnpm typecheck` — workspace `tsc --noEmit`
- `pnpm test:unit` / `pnpm test:integration` / `pnpm test` — Vitest unit (cached) & Postgres integration
- `pnpm build` / `pnpm test:e2e` — production builds & Playwright E2E
- `pnpm agents:check` — generated agent files, required guides, links in guides and docs, and the 600-line limit for backend source files (`scripts/file-size-record.json`; `pnpm size:record` after a listed file shrinks)
- `pnpm test:scripts` — tests of `scripts/`
- `pnpm db:generate` / `pnpm db:migrate` / `pnpm db:reset` — Drizzle SQL migrations & local DB reset

## 5. On-Demand References & Git Flow
- **Issue work:** use the `task` skill (`.agents/skills/task/`): plan on the issue, implement, check, review, draft PR into `main`. Agent files: edit `AGENTS.md` and `.agents/`, then `pnpm agents:sync` (generated `CLAUDE.md` and `.claude/` are checked in CI).
- **Read only when needed:** [Product Overview](docs/product-overview.md), [Domain Glossary](docs/domain-glossary.md), [ADRs](docs/adr/README.md), [Module Ownership](docs/developer-ownership.md), [Onboarding](docs/developer-onboarding.md).
- **Branching (trunk-based):** `main` is the only long-lived branch; `develop` is obsolete. Branch from the latest `origin/main` (`git fetch origin && git switch -c <type>/<issue>-<slug> origin/main`; works in worktrees, which the owner creates and removes for parallel issues), open a PR into `main`, and the owner merges after CI passes. The repo is public and **branch protection is off by the owner's choice**, so these rules are kept by people: agents never push to `main`, never force-push, never merge and never remove or move a worktree. Never commit `.env` or secrets.
- **Remote:** `https://github.com/shahriarkhansakib/Qrew` (renamed from `qrew1`; the name `Qrew1` now belongs to the old v1 repo, so old `qrew1` links and remotes point to the wrong repository).
