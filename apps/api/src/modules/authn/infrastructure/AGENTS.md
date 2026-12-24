# `modules/authn/infrastructure` — Agent Guide

This folder implements the Better Auth integration, PostgreSQL/Drizzle persistence schema, session resolver adapter, and user directory repository for `modules/authn`.

## Authoritative Documentation Mapping

- **Modular Monolith Infrastructure Layer** ([ADR-0001](../../../../../../docs/adr/0001-monorepo-and-modular-monolith.md)): `infrastructure/` adapts Drizzle ORM, PostgreSQL 18, SMTP (`EmailOutboundPort`), and Better Auth to the module's domain ports.
- **Better Auth Boundaries & Prohibited Plugins** ([ADR-0002](../../../../../../docs/adr/0002-authn-and-authz-separation.md), [Developer Ownership §2, §4.3](../../../../../../docs/developer-ownership.md)): Better Auth owns identity, `scrypt` credential hashing, Google OAuth, email verification, password reset, TOTP `twoFactor` MFA, rate limiting, and global session revocation on password reset (`revokeAllSessionsForUser` for account-level events only). Better Auth's `organization` and `admin` plugins must **never** be enabled.
- **UUIDv7 Primary Keys** ([ADR-0003](../../../../../../docs/adr/0003-uuidv7-and-composite-tenant-fks.md)): All Better Auth tables use native PostgreSQL `uuid` PKs populated with RFC 9562 UUIDv7 via shared `generateId()` in both `advanced.database.generateId` and Drizzle `$defaultFn(generateId)`.
- **Same-Origin Proxy, Cookies & RSC Sessions** ([ADR-0004](../../../../../../docs/adr/0004-same-origin-nextjs-api-proxy.md)): Uses `BETTER_AUTH_URL` (`${WEB_PUBLIC_ORIGIN}/api/auth`), strict `trustedOrigins`, host-only `HttpOnly` `SameSite=Lax` cookies (`qrew` prefix, `Secure` in production), `session.cookieCache.enabled: false` for immediate revocation, and `x-qrew-rsc-prefetch: 1` -> `{ disableRefresh: true }` for read-only SSR fetches.
- **Schema Ownership & Migration Rules** ([Developer Ownership §5](../../../../../../docs/developer-ownership.md), [Developer Onboarding §3, §4, §6](../../../../../../docs/developer-onboarding.md)): Owns tables `user`, `session`, `account`, `verification`, `two_factor`, and `rate_limit` (migrated via forward-only `pnpm db:generate` + `pnpm db:migrate`, never `drizzle-kit push`). Other modules' `schema.ts` files may import `authUsers` strictly for SQL foreign-key definitions.
- **Architecture & Principal Separation** ([ADR-0005](../../../../../../docs/adr/0005-biome-turborepo-and-git-hooks.md), [ADR-0006](../../../../../../docs/adr/0006-platform-admin-principal-separation.md)): `pnpm lint:arch` blocks imports from `authz`, `tenancy`, and `platform-admin`; `BetterAuthSessionResolver` exposes `mfaEnabled` from `user.twoFactorEnabled` without interpreting platform or tenant roles.
- **Universal User Provisioning & Scrypt Password Compatibility** ([ADR-0007](../../../../../../docs/adr/0007-tenant-scoped-member-identities-and-subplatform.md)): Better Auth owns universal `user` authentication only; `BetterAuthPasswordHasher` and `DrizzleAuthUserDirectory.provisionVerifiedCredentialUser` support atomic `UnitOfWork` promotion of tenant-local members into verified universal `user` + credential `account` rows.

## What Is Done Here

- [schema.ts](schema.ts):
  - Drizzle `pgTable` definitions for `authUsers` (`user`), `authSessions` (`session`), `authAccounts` (`account`), `authVerifications` (`verification`), `authTwoFactors` (`two_factor` with `verified`, `failedVerificationCount`, `lockedUntil`), and `authRateLimits` (`rate_limit`), all with UUIDv7 `uuid` PKs, indexed foreign keys, and `withTimezone: true` timestamps (applied via `apps/api/drizzle/0000_init_foundation.sql`).
- [better-auth.ts](better-auth.ts):
  - `createBetterAuth`: configures Better Auth with `drizzleAdapter(..., { provider: 'pg' })`, `trustedOrigins: [env.WEB_PUBLIC_ORIGIN, env.API_INTERNAL_URL]`, `advanced.disableOriginCheck: false`, `advanced.disableCSRFCheck: false`, `session.cookieCache.enabled: false`, and Pino logging.
  - Configures `emailAndPassword` (`requireEmailVerification: true`, `revokeSessionsOnPasswordReset: true`, `sendResetPassword` with `withResetPasswordEmailFormatter` for in-process callers such as onboarding while HTTP requests always use the default reset email), `emailVerification` (`sendOnSignUp: true`, `autoSignInAfterVerification: true`, `sendVerificationEmail`), and `socialProviders.google` (registered only when both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set) with `account.encryptOAuthTokens: true` and `account.accountLinking` (`enabled: true`, `trustedProviders: ['google']`, `allowDifferentEmails: false`, `requireLocalEmailVerified: true`).
  - `env.PUBLIC_SIGN_UP_ENABLED` false (the production default) sets `disableSignUp` on both `emailAndPassword` and the Google provider, so accounts come only from `userDirectory.provisionVerifiedCredentialUser`. Sign-in, password reset and verification are unaffected.
  - Configures PostgreSQL-backed `rateLimit` (`storage: 'database'`, `enabled: deps.enableRateLimit ?? env.NODE_ENV === 'production'`, `customRules` for `/sign-in/*`, `/sign-up/*`, `/request-password-reset`, `/reset-password`, `/send-verification-email`, `/two-factor/*`), keyed by the client address in the internal `x-qrew-client-ip` header only (`advanced.ipAddress`, written by [../http/client-ip.ts](../http/client-ip.ts); `session.ip_address` comes from it too, so it is empty in production without a resolved address), and `twoFactor` (`issuer: 'Qrew'`, `allowPasswordless: true`, `accountLockout: { enabled: true, maxFailedAttempts: 10, durationSeconds: 900 }`).
  - `BetterAuthSessionResolver` implements `SessionResolverPort`, mapping Better Auth sessions into `AuthenticatedIdentity` and handling `x-qrew-rsc-prefetch: 1`.
  - `BetterAuthPasswordHasher` implements `PasswordHasherPort` using `better-auth/crypto` (`hashPassword`, `verifyPassword`, and constant-time dummy hash verification in `verifyOrDummy`).
- [two-factor-gate.ts](two-factor-gate.ts) & [two-factor-gate.test.ts](two-factor-gate.test.ts):
  - **What:** `twoFactorOnEverySignIn` wraps Better Auth's `twoFactor` plugin, so an account with two-factor on gives its code whichever way it signs in: password, Google, or an email verification link.
  - **How:** every newly opened session is checked, not a list of sign-in paths. Only `/two-factor/*`, `/change-password` and a session the request already held are left out. The session is removed and the normal challenge cookie handed out; sign-ins that arrive through a redirect return to `/login?twoFactor=required`.
  - **Why:** the plugin acts only on the sign-in paths it lists itself. Checking all paths also covers one that a later version adds.
- [account-credentials.ts](account-credentials.ts):
  - `BetterAuthAccountCredentials` implements `AccountCredentialsPort` for the company sign-in page: it reuses Better Auth's two-factor challenge and account lockout through `auth.api`, deletes any session created on the way, and passes only the challenge cookie to code verification. `createBetterAuth` reports profile and password changes through optional callbacks, so `authn` never imports `tenancy`.
- [user-directory-repository.ts](user-directory-repository.ts):
  - `DrizzleAuthUserDirectory` implements `AuthUserLookupPort` (`findByEmail` with normalized lowercase email + optional `TransactionContext`, `findById`, `findByIds`, transactional `provisionVerifiedCredentialUser` inserting `authUsers` + `authAccounts`, and `revokeAllSessionsForUser`).

## Guardrails & Maintenance Rule

- **Always update this `AGENTS.md` file on the go when developing** so it continues to accurately document **what is done** in `modules/authn/infrastructure/`.
- Never enable Better Auth `organization` or `admin` plugins, `session.cookieCache`, or wildcard `trustedOrigins`.
- Never use `drizzle-kit push`; generate and review SQL migrations via `pnpm db:generate` + `pnpm db:migrate` and coordinate sequences with `authz`/`tenancy`.
- Never call `revokeAllSessionsForUser` for single-tenant or single-office membership revocation.
- Never import `modules/authz`, `modules/tenancy`, or `modules/platform-admin`.
