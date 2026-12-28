# `modules/authn/http` — Agent Guide

This folder implements the thin Hono HTTP inbound adapters and CSRF/authentication middlewares for `modules/authn`.

## Authoritative Documentation Mapping

- **Modular Monolith Inbound Layer** ([ADR-0001](../../../../../../docs/adr/0001-monorepo-and-modular-monolith.md)): `http/` translates HTTP requests/headers into domain/infrastructure calls and exposes only `createRequireAuthMiddleware`, `AuthnEnvVariables`, `createAuthRouter`, and `createCsrfOriginMiddleware` through [../index.ts](../index.ts).
- **Authn / Authz Boundary** ([ADR-0002](../../../../../../docs/adr/0002-authn-and-authz-separation.md), [Developer Ownership §2, §4](../../../../../../docs/developer-ownership.md)): HTTP routes and middleware here resolve verified identity (`401` on missing/expired session, `403 EMAIL_NOT_VERIFIED` when email verification is required) and enforce CSRF/`trustedOrigins` checks, without performing tenant, office, or platform role/permission checks.
- **Same-Origin `/api/*` Proxy & RSC Forwarding** ([ADR-0004](../../../../../../docs/adr/0004-same-origin-nextjs-api-proxy.md)): Browser requests arrive via `apps/web/src/app/api/[...path]/route.ts` on `WEB_PUBLIC_ORIGIN` with forwarded `Cookie`, `Origin`, `Referer`, `User-Agent`, and Fetch Metadata (`Sec-Fetch-*`) headers, while Next.js Server Components pass `x-qrew-rsc-prefetch: 1` for read-only session checks.
- **Boundary & Tooling Enforcement** ([ADR-0005](../../../../../../docs/adr/0005-biome-turborepo-and-git-hooks.md)): `pnpm lint:arch` blocks any import from `authz`, `tenancy`, or `platform-admin`, and requires cross-module access via `index.ts` barrels only.
- **Local Development & Endpoints** ([Developer Onboarding §7, §8](../../../../../../docs/developer-onboarding.md)): Serves Better Auth routes (`/api/auth/*`) and `GET /api/v1/me` on `apps/api` (`:8787`), tested with Vitest unit and integration suites.

## What Is Done Here

- [auth-routes.ts](auth-routes.ts):
  - `createAuthRouter(auth, sessionResolver, logger, clientIp)` mounts Better Auth's `auth.handler` for `GET` and `POST` across `/api/auth/*`, passing the request with headers from [client-ip.ts](client-ip.ts). Unexpected errors reject (`onAPIError.throw`); the router logs them as `unhandled_auth_error` and answers an empty `500`.
  - Registers OpenAPI route `GET /api/v1/me` (using `@qrew/contracts` `SessionResponseDtoSchema` and `ApiErrorSchema`) protected by `createRequireAuthMiddleware`, returning `{ authenticated: true, user }` without leaking password hashes, 2FA secrets, or backup codes.
- [client-ip.ts](client-ip.ts) & [client-ip.test.ts](client-ip.test.ts):
  - **What:** `withClientIp(headers, { trustedProxyHops, proxySharedSecret })` writes the client address to the internal `x-qrew-client-ip` header, the only one Better Auth rate-limits by; a caller's copy of it, and the proxy secret, are removed.
  - **How:** the address is the `TRUSTED_PROXY_HOPS`-th `X-Forwarded-For` entry from the right, only for requests carrying `PROXY_SHARED_SECRET` in `x-qrew-proxy-secret`. Otherwise (either unset, wrong secret, short chain) there is none and limits fall back to one shared bucket per path.
  - **Why:** proxies append to `X-Forwarded-For`, and the API's public URL lets a direct caller write the rest of it ([deployment guide](../../../../../../docs/deployment.md#client-ip-and-rate-limits)). `describeForwarding` logs header names and the chain length only.
- [auth-middleware.ts](auth-middleware.ts):
  - `createRequireAuthMiddleware(sessionResolver, options?)` resolves `AuthenticatedIdentity` via `SessionResolverPort.requireIdentity(c.req.raw.headers, options)` and stores it in Hono context (`c.set('identity', identity)`).
- [csrf-middleware.ts](csrf-middleware.ts) & [csrf-middleware.test.ts](csrf-middleware.test.ts):
  - `createCsrfOriginMiddleware(trustedOrigins)` (mounted on `/api/v1/*` in `apps/api/src/app.ts`) blocks `Sec-Fetch-Site: cross-site`, `Origin: null`, untrusted `Origin`/`Referer` values, and cookie-authenticated mutating requests lacking `Origin`/`Referer` with `403 ForbiddenError('INVALID_ORIGIN', ...)`, while allowing safe methods (`GET`, `HEAD`, `OPTIONS`) and cookieless unauthenticated requests to reach auth middleware (`401`).
  - Covered by 6 unit tests in `csrf-middleware.test.ts`.

## Guardrails & Maintenance Rule

- **Always update this `AGENTS.md` file on the go when developing** so it continues to accurately document **what is done** in `modules/authn/http/`.
- Keep `http/` thin: throw typed `AppError` subclasses (`UnauthorizedError`, `ForbiddenError`) rather than `hono/http-exception`, and keep route DTOs in `@qrew/contracts`.
- Never import `modules/authz`, `modules/tenancy`, or `modules/platform-admin`.
- Keep all error responses and logs free of cookies, session tokens, passwords, and TOTP secrets.
