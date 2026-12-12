# Deploying the API

The API runs as a Docker web service on [Render](https://render.com) (Singapore), with PostgreSQL on [Neon](https://neon.com) (`aws-ap-southeast-1`). [render.yaml](../render.yaml) describes the service; a push to `main` deploys after CI passes, and migrations run before the new version takes traffic.

## Origins

The browser sees **one** origin, `WEB_PUBLIC_ORIGIN`: cookies, CORS, CSRF checks and every emailed link use it.

- The client app's server proxies `/api/*` to the API, as [ADR-0004](adr/0004-same-origin-nextjs-api-proxy.md) describes for `apps/web`.
- Sign-up, password, invitation and admin pages belong to `apps/web`, which this guide does not deploy. The same origin has to serve them (`/register`, `/login`, `/verify-email`, `/forgot-password`, `/reset-password`, `/invitations/*`, `/settings/*`, `/admin`, `/t/*` and its `/_next/*` assets), or emailed links return 404. Check that none of these paths clash with the client app's own.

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
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | a Google OAuth client with redirect URI `<BETTER_AUTH_URL>/callback/google` |
| `SMTP_HOST`, `SMTP_FROM`, `SMTP_USER`, `SMTP_PASSWORD` | from the email provider; verify the sending domain there first |

`BETTER_AUTH_SECRET` is generated. `SMTP_PORT` is 587 (STARTTLS); use 465 for implicit TLS. The API refuses to start in production without an SMTP login.

Never run `drizzle-kit push` or `pnpm db:reset` against production.

## 3. First admin and first shop

1. Register a dedicated admin account at `/register` and verify its email.
2. In the Render shell (`/app/apps/api`):

   ```bash
   node --import tsx src/cli/bootstrap-super-admin.ts --email <admin-email>
   ```

3. Sign in and turn on two-factor authentication; platform access requires it in production.
4. Create the shop with `node --import tsx src/cli/onboard.ts` and the flags in [the CLI guide](../apps/api/src/cli/AGENTS.md). Add `--dry-run` first.

## 4. Checks before real orders

- [ ] `GET /api/health` answers `200` with `"database": "connected"`, both directly and through the client domain.
- [ ] In a test office: sign in, create a product, create an order, cancel it. Then archive the test office (there is no office delete yet).
- [ ] A `POST` with a foreign `Origin` answers `403`; an expired or missing session answers `401`.
- [ ] An invitation email arrives and its link opens.
- [ ] Sign-in rate limits count each visitor separately through the proxy (**not yet verified**: the API takes the client address from `X-Forwarded-For`, which a direct caller can set).
- [ ] Restore drill, below.

### Restore drill

1. Note the time, then in Neon create a branch from production as it was at that time (`restore-drill`).
2. Connect to the branch's direct string and compare row counts of `orders`, `products` and `audit_logs` with production.
3. Record the date and result on the deployment issue, then delete the scratch branch.

## Operating notes

- Logs are in Render. Database errors are logged without SQL or values, and `500` responses carry only a request id.
- Render's health check queries the database, so the Neon compute does not suspend while the service runs; include that in the cost.
- To roll back, redeploy the previous version in Render. Migrations are forward-only, so fix a bad one with a new migration.
