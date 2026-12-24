# `modules/authn/domain` — Agent Guide

This folder defines the pure TypeScript identity model and port contracts for Qrew's Authentication module (`modules/authn`).

## Authoritative Documentation Mapping

- **Modular Monolith & Layering** ([ADR-0001](../../../../../../docs/adr/0001-monorepo-and-modular-monolith.md)): `domain/` sits at the innermost dependency ring and must remain free of framework, HTTP, ORM, database driver, and auth SDK imports.
- **Authn / Authz Separation** ([ADR-0002](../../../../../../docs/adr/0002-authn-and-authz-separation.md), [Developer Ownership §1, §3, §4](../../../../../../docs/developer-ownership.md)): `modules/authn` establishes identity only and emits `AuthenticatedIdentity` containing zero roles, tenant IDs, office IDs, permissions, or network telemetry. Single-tenant membership revocation in `modules/authz` must never terminate the user's global login session.
- **Domain Vocabulary** ([Domain Glossary §2, §4, §5](../../../../../../docs/domain-glossary.md)): Canonical definitions for **Authentication**, **Identity**, and **User** (distinct from Tenant/Office authorization and Better Auth `account` rows).
- **Boundary & Tooling Enforcement** ([ADR-0005](../../../../../../docs/adr/0005-biome-turborepo-and-git-hooks.md)): Biome checks formatting/linting; `pnpm lint:arch` (`eslint.config.mjs` / `packages/config/eslint/index.mjs`) rejects imports of `hono`, `drizzle-orm`, `pg`, `better-auth`, or any `authz`/`tenancy`/`platform-admin` module.
- **Principal Separation Support** ([ADR-0006](../../../../../../docs/adr/0006-platform-admin-principal-separation.md)): `AuthenticatedIdentity` remains role-agnostic and exposes `emailVerified` and `mfaEnabled` so `modules/authz` (`AuthorizationEngine.resolveAccessContext`) can enforce platform MFA and `admin` vs `user` separation independently.
- **Universal User Provisioning & Password Hashing Port** ([ADR-0007](../../../../../../docs/adr/0007-tenant-scoped-member-identities-and-subplatform.md)): Better Auth (`modules/authn`) owns only universal `user` accounts (`qrew.session_token`) and exposes transaction-aware `AuthUserLookupPort` (`findByEmail` with `tx`, `provisionVerifiedCredentialUser`) and `PasswordHasherPort` so tenant ownership promotion can atomically provision a verified universal user reusing a `scrypt` password hash.

## What Is Done Here

- [identity.ts](identity.ts):
  - Branded identifier types (`UserId`, `SessionId`) and casting helpers (`asUserId`, `asSessionId`).
  - `AuthenticatedIdentity` interface (`userId`, `sessionId`, `email`, `name`, `emailVerified`, `mfaEnabled`).
  - `SessionResolverPort` (`resolveIdentity`, `requireIdentity` with optional `{ requireVerifiedEmail }`) implemented by `infrastructure/better-auth.ts`.
  - `AccountCredentialsPort` (credential lookup, two-factor challenge, shared password) implemented by `infrastructure/account-credentials.ts`.
  - `PasswordHasherPort` (`hash`, `verify`, `verifyOrDummy`) implemented by `BetterAuthPasswordHasher` in `infrastructure/better-auth.ts`.
  - `AuthUserSummary` and `AuthUserLookupPort` (`findByEmail` with optional `tx?: TransactionContext`, `findById`, `findByIds`, `provisionVerifiedCredentialUser` with optional `tx?: TransactionContext`, and account-wide `revokeAllSessionsForUser` for password-reset/account-level security events only) implemented by `infrastructure/user-directory-repository.ts`.
  - Re-exported publicly solely via [../index.ts](../index.ts).

## Guardrails & Maintenance Rule

- **Always update this `AGENTS.md` file on the go when developing** so it continues to accurately document **what is done** in `modules/authn/domain/`.
- Coordinate with the Authorization owner (Abdullah) before modifying `identity.ts` or `../index.ts` (shared contract per [Developer Ownership §3](../../../../../../docs/developer-ownership.md)).
- Never add tenant IDs, office IDs, role keys, permission lists, or HTTP/network headers to `AuthenticatedIdentity`.
- Never import `hono`, `drizzle-orm`, `pg`, `better-auth`, `authz`, `tenancy`, or `platform-admin`.
