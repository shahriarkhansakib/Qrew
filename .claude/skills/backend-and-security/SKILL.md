---
name: backend-and-security
description: >-
  Qrew API design, typed AppError handling, Authn/Authz security checklist, and PostgreSQL 18 Drizzle migration standards. Use when creating or modifying HTTP endpoints, schemas, migrations, or security boundaries in apps/api and packages/contracts.
---

# Qrew Backend, Security & Migrations

1. **Contract-First OpenAPI (`@qrew/contracts` + `modules/*/http/`):**
   - Put pure Zod v4 DTOs in `packages/contracts`; never expose raw Drizzle rows or secrets (`passwordHash`, `twoFactorSecret`, tokens).
   - Use `createOpenApiRouter()` (`422` validation mapping) with `createRequireAuthMiddleware` (`401`) and `createAuthorizeMiddleware` (`403`) on protected routes.
2. **Errors & Logging:**
   - Throw `AppError` subclasses (`ValidationError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `RateLimitError`)—never `HTTPException`.
   - `app.onError()` maps to `ApiErrorSchema` (`{ error: { code, message, details?, requestId } }`); never leak SQL/stack traces in `500`s or swallow errors silently. Pino redacts `cookie`, `authorization`, `password`, `token`, `secret`, `accessToken`, `refreshToken`, `twoFactorSecret`.
3. **Authn / Authz & Session Security:**
   - `modules/authn` (Better Auth `scrypt`, `organization`/`admin` plugins disabled) emits `AuthenticatedIdentity`: `{ userId, sessionId, email, name, emailVerified, mfaEnabled }`—zero roles or tenant claims.
   - Keep `HttpOnly`, `SameSite=Lax`, host-only cookies via `/api/*` proxy, `session.cookieCache` disabled, `trustedOrigins` locked to `WEB_PUBLIC_ORIGIN` + `API_INTERNAL_URL`.
   - `modules/authz` checks live DB state on every call; membership revocation takes effect immediately without revoking global Better Auth sessions. Platform scope requires `emailVerified`, active `platform_role_assignments`, and `mfaEnabled === true`.
   - Anti-enumeration on password resets/duplicate sign-ups; `bootstrap:super-admin` uses an advisory-locked transaction + `audit_logs`.
4. **PostgreSQL 18 & Drizzle Discipline:**
   - Forward-only SQL via `pnpm db:generate` + `pnpm db:migrate` (never `drizzle-kit push`; never edit applied migrations).
   - Use UUIDv7 `generateId()`, `timestamptz`, indexed FKs, partial unique indexes where conditional, and composite FKs (`unique(tenant_id, id)` -> `FOREIGN KEY (tenant_id, office_id) ... ON DELETE CASCADE`).
   - Pass `UnitOfWork` `tx` (`DbExecutor`) across repositories and write `audit_logs` in the same transaction; keep HTTP/SMTP I/O outside transactions.
