# Qrew Module Ownership & Collaboration Guide

> **May be out of date.** This is not one of the living docs; where it differs, the `AGENTS.md` files and the code are right.

This guide defines subsystem boundaries, shared contracts, and coordination rules across Qrew's core modules (`authn`, `authz`/`tenancy`/`platform-admin`, and `apps/web`).

---

## 1. Core Rule: Separation of Authentication and Authorization

- **Authentication** establishes *who the caller is* and maintains login sessions, credentials, OAuth links, verification, and MFA.
- **Authorization** consumes the verified `AuthenticatedIdentity` (or tenant-local member session) and evaluates *what that caller is allowed to do* against live **platform**, **tenant**, or **office** state.
- **One-way dependency:** `modules/authn` must **never** import `modules/authz`, `modules/tenancy`, or `modules/platform-admin` (enforced by `pnpm lint:arch`).

---

## 2. Subsystem Ownership Matrix

### Authentication Module Owner (`modules/authn`)
| Area | Paths |
| --- | --- |
| Primary backend module | `apps/api/src/modules/authn/**` (`domain/`, `infrastructure/`, `http/`, `index.ts`) |
| Related frontend client | `apps/web/src/lib/auth-client.ts` |
| Authentication tests | `apps/api/tests/integration/authn.integration.test.ts`, `modules/authn/**/*.test.ts` |

**Responsibilities (build on Better Auth; do not replace it):**
- Better Auth lifecycle (`better-auth` + `@better-auth/drizzle-adapter`), `scrypt` passwords, Google OAuth, email verification, password reset, TOTP `twoFactor`, DB rate limiting, and CSRF/`trustedOrigins`.
- Session resolution (`SessionResolverPort`), `HttpOnly`/`SameSite=Lax` cookies, and account-wide revocation on password reset or global security events.

**Off-limits for `authn`:**
- Never enable Better Auth `organization` or `admin` plugins.
- Never store or evaluate tenant/office roles or permissions inside `authn` or `AuthenticatedIdentity`, and never revoke global sessions on single-tenant membership removal.

### Authorization, Tenancy & Platform Owner (`modules/authz`, `tenancy`, `platform-admin`)
| Area | Paths |
| --- | --- |
| Primary backend modules | `apps/api/src/modules/authz/**`, `apps/api/src/modules/tenancy/**`, `apps/api/src/modules/platform-admin/**` |
| Tests | `modules/authz/**/*.test.ts`, `apps/api/tests/integration/{authz-and-bootstrap,authz-tenancy-workflows,office-scope,tenancy-isolation}.integration.test.ts` |

**Responsibilities:**
- Canonical `PERMISSIONS`, `SYSTEM_ROLE_DEFINITIONS`, `PLATFORM_ROLE_PERMISSIONS`, `AuthorizationEnginePort`, and `createAuthorizeMiddleware`.
- Platform-scope checks (verified email + `mfaEnabled`), Super Admin bootstrap lock, platform-admin provisioning, and tenant/office scope guards (including `/t/[tenantSlug]` member sessions & invitations).
- Immediate scoped access revocation, composite DB foreign keys, and transactional `audit_logs`.

**Off-limits:** Never modify Better Auth internals or bypass `modules/authn/index.ts` (except `infrastructure/schema.ts` foreign keys).

### Frontend & UI Owner (`apps/web`)
| Area | Paths |
| --- | --- |
| Frontend & E2E | `apps/web/src/**`, `apps/web/e2e/**` |

**Responsibilities:** Next.js UI, `/api/[...path]` proxy consumption, subdomain routing (`apps/web/src/proxy.ts`), design system/theming consistency, and Playwright E2E coverage. Must never import `@qrew/api`, `drizzle-orm`, `pg`, or server `better-auth`.

---

## 3. Shared Contracts & Coordination Checkpoints

Coordinate PR reviews before modifying shared boundaries:
- `apps/api/src/modules/authn/domain/identity.ts` & `authn/index.ts` (`AuthenticatedIdentity`, `SessionResolverPort`, `AuthUserLookupPort`)
- `apps/api/src/modules/authz/domain/policy.ts` & `authz/index.ts` (`PERMISSIONS`, `ResourceScope`, `AuthorizationEnginePort`)
- `packages/contracts/src/{auth,authz,tenancy,platform,common}.ts` (cross-app Zod DTOs)
- `apps/api/src/composition/container.ts` & `apps/api/src/app.ts` (DI wiring & route mounting)
- `apps/api/src/db/schema.ts` & `apps/api/drizzle/**` (SQL migrations)
- `apps/web/src/app/api/[...path]/route.ts` (same-origin cookie/header forwarding)

---

## 4. Authn ↔ Authz Integration Contract

1. `SessionResolverPort.resolveIdentity` / `requireIdentity` returns minimal `AuthenticatedIdentity`: `{ userId, sessionId, email, name, emailVerified, mfaEnabled }`.
2. `AuthorizationEnginePort.authorize(...)` resolves `admin` vs `user` principal separation (`GET /api/v1/access-context`), verifies live PostgreSQL state (`tenant_memberships`, `office_assignments`, `platform_role_assignments`), and returns `AuthorizationDecision`.
3. Account-wide `AuthUserLookupPort.revokeAllSessionsForUser` is strictly for global user security events, never tenant/office removal.

---

## 5. Database Tables, Migrations & Test Matrix

- **Schema ownership:**
  - `modules/authn/infrastructure/schema.ts`: `user`, `session`, `account`, `verification`, `two_factor`, `rate_limit`.
  - `modules/authz/infrastructure/schema.ts`: `permissions`, `roles`, `role_permissions`, `platform_role_assignments`, `audit_logs`, `platform_security_settings`.
  - `modules/tenancy/infrastructure/schema.ts`: `tenants`, `offices`, `tenant_memberships`, `tenant_member_sessions`, `tenant_member_password_resets`, `office_assignments`, `tenant_member_roles`, `office_assignment_roles`, `tenant_invitations`.
- **Migrations:** Never run `drizzle-kit push`. Generate reviewed SQL via `pnpm db:generate` and apply with `pnpm db:migrate`. Never edit merged migration files; rebase and regenerate if sequence numbers collide. Composite FKs must target explicit `unique(...)` constraints.
- **Required checks before merge:** `pnpm format:check`, `pnpm lint` (`lint:biome` + `lint:arch`), `pnpm typecheck`, `pnpm test:unit`, `pnpm test:integration` (against real PostgreSQL 18), and `pnpm test:e2e` for UI/proxy changes.
