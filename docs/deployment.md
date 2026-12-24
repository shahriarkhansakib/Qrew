# Deploying the API

The API runs as a Docker web service on [Render](https://render.com) (Singapore), with PostgreSQL on [Neon](https://neon.com) (`aws-ap-southeast-1`). [render.yaml](../render.yaml) describes the service; a push to `main` deploys after CI passes.

**Current plan: Render Free.** Migrations run when the container starts (`drizzle-kit migrate`, then the server), because Free has no pre-deploy step. Free also has no shell, sleeps after 15 idle minutes (about a minute to wake) and may restart at any time. On a paid plan, set `preDeployCommand: sh -c "cd /app/apps/api && node_modules/.bin/drizzle-kit migrate"` in `render.yaml` and change the Dockerfile `CMD` back to the plain server start.

## Origins

`WEB_PUBLIC_ORIGIN` is **the client app's domain**: cookies, CORS, CSRF checks and every emailed link use it. Better Auth's trusted origins are not a separate variable; they are `WEB_PUBLIC_ORIGIN` plus `API_INTERNAL_URL` (the API's own URL). Active client addresses are trusted as well, read from the database ([Add a client domain](#add-a-client-domain)); emailed links do not use them yet (#148).

The client app (wiring.qrew) proxies `/api/*` to the API, passing redirects and `Set-Cookie` through to the browser, and serves these pages (tracked in wiring.qrew#156). `apps/web` is not deployed.

| Path | Reached from |
| --- | --- |
| `/reset-password` | Owner password setup and account password reset. Gets `?token=`, or `?error=INVALID_TOKEN` for a used or expired link |
| `/forgot-password` | Requests a new link; pass `redirectTo: "/reset-password"` |
| `/t/{slug}/reset-password` | Tenant member password reset email, with `?token=` |
| `/t/{slug}/forgot-password` | Requests a new member link |
| `/t/{slug}/invitations/accept` | Invitation email, with `?token=` |
| `/login` | Ownership transfer email |
| the `callbackURL` of email verification | Where `/api/auth/verify-email` redirects, with `?error=` on failure |

The API sets no verification `callbackURL`: whoever calls sign-up, sign-in or `send-verification-email` chooses it, and it defaults to `/`. So the client app must serve `/` and any path it passes (`apps/web` passes `/dashboard`).

## Add a client domain

A client's staff app can be served from `app.<their-domain>` ([ADR-0012](adr/0012-custom-domains-and-white-label.md)). Their website stays where it is. Only the platform team does this, by hand:

Run the `domains` commands against production as in [step 4](#4-first-admin-and-first-shop-from-your-computer), from `apps/api`:

```bash
node --env-file=../../.env.production.local --import tsx src/cli/domains.ts <command>
```

1. **DNS:** the client adds one `CNAME` record for `app.<their-domain>` with the value Vercel shows for the domain. Put that value in `CLIENT_DOMAIN_CNAME_TARGETS` in `.env.production.local` (comma-separated). While it is empty, `check` passes nothing.
2. **Vercel:** add the domain to the client app's project in Vercel's dashboard.
3. `domains add <tenant-slug> app.<their-domain>` (the address is `pending`).
4. `domains check app.<their-domain>`. It reads the `CNAME` and opens `https://`; on success the address is `active`, otherwise it prints why and stays `pending`. The running API picks it up within 10 seconds.
5. `domains primary app.<their-domain>`. Checking does not do this for you.
6. `domains brand <tenant-slug> --name "<name>" --logo <https url> --icon <https url>` (an empty value clears a field).
7. **R2:** add `https://app.<their-domain>` to the bucket's CORS `AllowedOrigins` ([Product images](#product-images-cloudflare-r2)), or image uploads fail there.
8. **Brevo:** add the client's domain as a sender domain and its DNS records.

`domains list` shows every address with its last check.

**Removing one:** `domains remove app.<their-domain>` stops Qrew trusting it at once (the public lookup may be cached for a minute). Then delete the domain from the Vercel project **and** delete the DNS record: a record left behind is how an abandoned domain gets taken over. A removed address can be added again, to any tenant, and starts as `pending`.

Google sign-in is not available on a client address, and a password reset cannot redirect to one until Qrew builds those links itself (#148).

## Accounts and shops

Production is provisioned by Qrew only. Both flags default to `false` there, and `render.yaml` sets them.

| Variable | When `false` |
| --- | --- |
| `PUBLIC_SIGN_UP_ENABLED` | `POST /api/auth/sign-up/email` answers `400` and a first Google sign-in creates no account (the redirect flow lands on `errorCallbackURL` with `?error=signup_disabled`). Existing accounts sign in, reset passwords and verify email as before. The client app should show no sign-up page. |
| `SELF_SERVICE_TENANTS_ENABLED` | `POST /api/v1/tenants` answers `403` `TENANT_SELF_SERVICE_DISABLED`. |

Shops are created with `onboard.ts`, which makes the owner's account itself. Invitations and tenant-member sign-in are unaffected. Making a member a tenant owner (role change or ownership transfer) still creates their account.

## Client IP and rate limits

Auth rate limits count per client IP. The API sits behind the client app's proxy and Render, so the address is read from `X-Forwarded-For`, and only on requests that prove they came through that proxy. Until the steps below are done, all visitors share one limit per path.

1. Generate a secret (16 characters or more). Have the client app's proxy send it to the API as the `X-Qrew-Proxy-Secret` request header, replacing any value from the browser, and keep passing on the platform's `X-Forwarded-For`. A proxy that only rewrites cannot add headers; use middleware or a route handler there.
2. Deploy, then sign in once through the client domain. The logs show `auth_forwarding_headers` with a `requestId`, the request's header names and `forwardedForEntries`, the number of `X-Forwarded-For` addresses (no values). It is logged once per process, for the first auth request, while `TRUSTED_PROXY_HOPS` is unset: check that the line is your own sign-in and not a bot's (restart the service to log again).
3. In Render, set `PROXY_SHARED_SECRET` to the secret and `TRUSTED_PROXY_HOPS` to the position of the visitor's address counted from the right. If the visitor sends no `X-Forwarded-For` of their own and every proxy appends one entry, this equals `forwardedForEntries`.
4. Check: ten wrong sign-ins from one network answer `429`, while another network can still sign in.

The Render URL is public. A direct caller does not know the secret, so all direct callers share one limit per path, whatever `X-Forwarded-For` they send.

## Product images (Cloudflare R2)

The browser uploads straight to R2 with a URL the API signs, and both the admin and storefronts read from the bucket's public URL. Without the five variables below, image routes answer `503 IMAGES_NOT_CONFIGURED`, product responses carry an empty `images` list and everything else works. A partial set stops the API at startup.

1. Create a bucket and give it a public URL (a custom domain; the `r2.dev` URL is rate limited and meant for testing).
2. Create an API token with **Object Read & Write** on that bucket only.
3. Set in Render:

| Variable | Value |
| --- | --- |
| `R2_ACCOUNT_ID` | the Cloudflare account id |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | from the API token |
| `R2_BUCKET` | the bucket name |
| `R2_PUBLIC_BASE_URL` | the public URL, for example `https://images.example.com` |

4. Set the bucket's CORS policy, listing every origin the admin app uploads from. Storefronts only display images, which needs no CORS rule.

```json
[
  {
    "AllowedOrigins": ["https://<client app domain>"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["Content-Type"],
    "MaxAgeSeconds": 3600
  }
]
```

5. Check once with a real file. Ask for an upload URL, `PUT` the file to it with the same `Content-Type` within 5 minutes, confirm it, and open the `url` in the response. R2 answers `403` to an expired URL or a file of another type or length.

Files stay in the bucket when a product is archived. Uploads that were never confirmed also stay; nothing removes them.

## Expense receipts (private R2 bucket)

Receipts go to a **second** bucket that has no public access; reads use links the API signs for 5 minutes. Without `R2_PRIVATE_BUCKET`, receipt routes answer `503 RECEIPTS_NOT_CONFIGURED`.

1. Create a bucket and leave public access off (no custom domain, no `r2.dev` URL).
2. Give the R2 API token above **Object Read & Write** on this bucket too.
3. Set `R2_PRIVATE_BUCKET` in Render. It needs the five variables above too, and must differ from `R2_BUCKET`.
4. Set the bucket's CORS policy to the same JSON as above: the admin app uploads with `PUT`.
5. Add a lifecycle rule that deletes objects under the `uploads/` prefix after 1 day. Confirmed receipts are copied to `receipts/`; `uploads/` only holds files that were never confirmed or not yet cleaned up.
6. Check once with a real file: upload a receipt, confirm it, open its link, and see that the link answers `403` after 5 minutes.

If removing a deleted receipt's file fails, it stays under `receipts/` and the API logs `expense_receipt_object_delete_failed` with its key: delete it by hand.

## Storefront API

Shop websites call `/api/storefront/v1` on the Render URL directly ([integration guide](storefront-integration.md)). It has its own CORS (the origins of each channel), and its rate limits live in the API process's memory: correct for the single instance, reset by a restart, and not shared if a second instance is added.

| Variable | Value |
| --- | --- |
| `TURNSTILE_SECRET_KEY` | Secret of a Cloudflare Turnstile widget that lists every shop website's hostname. **Without it, every production checkout answers `400 TURNSTILE_FAILED`** |
| `STOREFRONT_TRUSTED_PROXY_HOPS` | `3` (set by `render.yaml`): the `X-Forwarded-For` entry, counted from the right, that holds the shopper. Separate from `TRUSTED_PROXY_HOPS`, because these requests do not pass the client app's proxy |

After the first deploy, check the hop count. The first storefront request of each process logs `storefront_forwarding_headers` with `forwardedForEntries`; if only the platform appends to `X-Forwarded-For`, that is the value to set. Then send 61 checkouts in a minute from one network (the 61st answers `429`), then one from another network. If that one answers `429` too, shoppers are sharing an address: raise `STOREFRONT_TRUSTED_PROXY_HOPS`.

Measured value: **3** (Render Free, Singapore, 2026-12-15, `qrew-store.pages.dev` → `qrew-api-mrcv.onrender.com`); Render's own proxies add two entries before the shopper's. A value of `1` took one of Render's proxies for the shopper, so every shopper shared one limit. Re-measure with the check above after any change in hosting, plan or region, or after adding a proxy or CDN in front of the API. Do not set the value in the Render dashboard: `render.yaml` sets it with `value:`, and a Blueprint sync resets it.

## Error tracking (Sentry)

The API reports unhandled exceptions and every HTTP `500` response to Sentry when `SENTRY_DSN` is set, and stays off otherwise (including local development, CLI scripts, and tests). Performance tracing is disabled.

1. Create a free **Sentry Developer** account and add a **Node.js** project.
2. Copy the project's **Client Keys (DSN)** value (`https://<key>@<host>/<project-id>`).
3. In Render, set `SENTRY_DSN` on the API service (`render.yaml` declares it with `sync: false`). To disable error tracking without a code change, clear `SENTRY_DSN` and redeploy.

Each reported event includes only safe diagnostic metadata: `requestId`, HTTP `method`, matched `route` template (never raw URLs with dynamic IDs), `statusCode`, and `tenantId`/`officeId` when available. Request bodies, headers, cookies, query strings, user objects, breadcrumbs, database query values, and keys matching `authorization`, `cookie`, `password`, `token`, `secret`, or `x-qrew-*` are scrubbed before leaving the process.

To correlate a Sentry issue with Render logs, search the Pino logs by `requestId` (which is also returned in the `500` JSON response body).

To verify in a non-production environment: start the API with `SENTRY_DSN` set to a non-production Sentry project DSN, trigger a controlled `500` error (for example by temporarily renaming a non-critical table or calling a test-only failure in a local harness), and confirm the event appears in Sentry with `requestId` and no secret fields.

## 1. Neon

1. Create a project with PostgreSQL 18 in `aws-ap-southeast-1`; its default branch is production.
2. Copy both connection strings, each ending in `sslmode=verify-full`: the **pooled** one (host contains `-pooler`) and the **direct** one.
3. Set the history retention (point-in-time restore window) and add a daily snapshot schedule, as far as the plan allows.

## 2. Render

Create a Blueprint from this repository and fill in:

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Neon pooled string |
| `DATABASE_MIGRATION_URL` | Neon direct string |
| `WEB_PUBLIC_ORIGIN` | `https://<client app domain>` |
| `BETTER_AUTH_URL` | `https://<client app domain>/api/auth` |
| `API_INTERNAL_URL` | the service's own URL, `https://<name>.onrender.com` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | optional: leave both empty to run without Google sign-in, and show no Google button in the client app. Otherwise a Google OAuth client with redirect URI `<BETTER_AUTH_URL>/callback/google`. An account with two-factor on still gives its code: Google returns it to `/login?twoFactor=required`, so a client app with a Google button must show the code form there. An email verification link that signs in returns there too, without its original destination |
| `PUBLIC_SIGN_UP_ENABLED`, `SELF_SERVICE_TENANTS_ENABLED` | `false` (set by `render.yaml`; see [Accounts and shops](#accounts-and-shops)) |
| `EMAIL_TRANSPORT` | `brevo` (set by `render.yaml`): **Render Free blocks outbound SMTP on ports 25, 465 and 587**, so email goes over Brevo's HTTPS API |
| `BREVO_API_KEY` | Brevo → SMTP & API → API keys. The sender address (`SMTP_FROM`) must be a verified sender in Brevo |
| `SMTP_FROM` | the sender address, for every transport |
| `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD` | only for `EMAIL_TRANSPORT=smtp` (paid plans); verify the sending domain at the provider first |

`BETTER_AUTH_SECRET` is generated. With `EMAIL_TRANSPORT=smtp`, `SMTP_PORT` is 587 (STARTTLS; 465 for implicit TLS) and the API refuses to start in production unless `SMTP_HOST`, `SMTP_FROM`, `SMTP_USER` and `SMTP_PASSWORD` are set. With `brevo`, it refuses to start without `BREVO_API_KEY` and `SMTP_FROM`. Every send gives up after 10 seconds, so a blocked or slow mail server can't hold a request open.

Never run `drizzle-kit push` or `pnpm db:reset` against production.

## 3. Keep the free service awake

A sleeping Free service answers the first request after 15 idle minutes slowly or with Render's loading page, which the client app cannot parse. Ping liveness every 5 minutes with a free uptime monitor (for example UptimeRobot): `https://<service>.onrender.com/api/health/live`. One always-on Free service fits Render's monthly Free instance hours. `/api/health/live` never queries PostgreSQL, so the Neon Free database still sleeps when idle.

## 4. First admin and first shop (from your computer)

Free has no Render shell, so run the CLIs locally against production:

1. No CLI creates an admin account, so switch sign-up on briefly: in Render, set `PUBLIC_SIGN_UP_ENABLED` to `true` and wait for the redeploy. Register the admin account, set the variable back to `false` straight away, then open the link in the verification email:

   ```bash
   curl -X POST https://<client app domain>/api/auth/sign-up/email \
     -H "Origin: https://<client app domain>" -H "Content-Type: application/json" \
     -d '{"name":"<name>","email":"<admin-email>","password":"<password>"}'
   ```

2. Create `.env.production.local` in the repo root (ignored by Git) with the **same values as Render**, including `NODE_ENV=production` and the `BETTER_AUTH_SECRET` copied from Render. Use the Neon **direct** string for `DATABASE_URL`.
3. Run each command from `apps/api` with `--env-file`. Do not `source` the file: the shell breaks on the `&` in connection URLs.

   ```bash
   cd apps/api
   node --env-file=../../.env.production.local --import tsx src/cli/bootstrap-super-admin.ts --email <admin-email>
   node --env-file=../../.env.production.local --import tsx src/cli/onboard.ts --dry-run <flags>   # then without --dry-run
   ```

   Variables from `--env-file` win over the root `.env`, so these commands hit production. They apply to that one command only. A variable already set in your terminal beats the file, so use a fresh terminal.

4. Platform **API** access requires two-factor authentication in production, and no deployed page enrols it yet (`/api/auth/two-factor/*` does). The CLI commands here do not need it.
5. Create the shop with `onboard.ts` and the flags in [the CLI guide](../apps/api/src/cli/AGENTS.md). Add `--dry-run` first.
6. A shop onboarded before the `staff` role existed gets it, and `office.profile.read` on its office roles, with:

   ```bash
   node --env-file=../../.env.production.local --import tsx src/cli/add-template-roles.ts --tenant-slug <slug> --office-slug <office> --template ecommerce-basic --dry-run   # then without --dry-run
   ```

7. To fill the **test shop only** with fictional data (allow-list `SAMPLE_SEED_TENANTS`, default `test-shop`):

   ```bash
   node --env-file=../../.env.production.local --import tsx src/cli/seed-sample-catalog.ts --tenant-slug test-shop --office-slug main --dry-run   # then --confirm instead of --dry-run
   ```

### Re-creating the test shop after a database wipe

1. Ensure the latest schema migrations have run (Render runs `drizzle-kit migrate` on container start, or run `pnpm --filter @qrew/api db:migrate` against the direct database URL).
2. Create and verify the super-admin account, then run `bootstrap-super-admin.ts --email <admin-email>` (steps 1–3 above).
3. Run `onboard.ts` with `--template ecommerce-basic` (`--dry-run` first, then without) to provision `test-shop`, its main office, owner, roles, custom fields, and all atomic modules granted and enabled across `tenant_module_grants`, `office_module_grants`, and `office_modules`.
4. Optionally run `seed-sample-catalog.ts --tenant-slug test-shop --office-slug main --confirm` to populate sample products, stock, customers, and orders.

## 5. Checks before real orders

- [ ] `GET /api/health/live` answers `200`, and `GET /api/health` answers `200` with `"database": "connected"`, both directly and through the client domain.
- [ ] In a test office: sign in, create a product, create an order, cancel it. Then archive the test office (there is no office delete yet).
- [ ] A `POST` with a foreign `Origin` answers `403`; an expired or missing session answers `401`.
- [ ] The owner's setup email link sets a password, and that password signs in.
- [ ] Invitation, password reset and verification emails arrive and their links open on the client domain.
- [ ] Sign-in rate limits count each visitor separately through the proxy ([Client IP and rate limits](#client-ip-and-rate-limits)).
- [ ] Restore drill, below.

### Restore drill

1. Note the time, then in Neon create a branch from production as it was at that time (`restore-drill`).
2. Connect to the branch's direct string and compare row counts of `orders`, `products` and `audit_logs` with production.
3. Record the date and result on the deployment issue, then delete the scratch branch.

## Operating notes

- Logs are in Render. Database errors are logged without SQL or values, and `500` responses carry only a request id.
- Render's health check calls `/api/health/live`, which never queries the database, so a Neon Free database can still sleep after 5 idle minutes (the first request after that waits about a second while it wakes). Use `/api/health` (it runs `SELECT 1`) to check the database by hand.
- Neon Free gives 100 CU-hours per project per month. Cap the compute at 0.25 CU (Neon → Branches → production → Compute → Edit) so a busy month cannot burn through it, and move to the Launch plan before real order volume grows.
- To roll back, redeploy the previous version in Render. Migrations are forward-only, so fix a bad one with a new migration.
