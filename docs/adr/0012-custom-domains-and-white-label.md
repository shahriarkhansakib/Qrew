# ADR-0012: Client Domains and White Label on One Deployment

- **Date:** 2026-12-22
- **Status:** accepted
- **Deciders:** Project Owner

> Amends ADR-0004 (one trusted web origin) and ADR-0007 (tenant sign-in accepts tenant-local members only).

## Context

Every client is served from one codebase, one Vercel deployment of wiring and one Qrew API. Clients now want their staff app on their own domain, for example `app.clientdomain.com`, while `clientdomain.com` keeps serving their website from other hosting. Today:

- Qrew trusts fixed origins (`WEB_PUBLIC_ORIGIN`, `API_INTERNAL_URL`) for CSRF, CORS, Better Auth `trustedOrigins` and email links. Wildcard `trustedOrigins` are forbidden.
- Cookies are host-only and `SameSite=Lax`, behind the same-origin `/api/*` proxy (ADR-0004), so a login on one domain never reaches another.
- `MemberLoginUseCase` refuses any membership linked to a universal account, so a company owner cannot use the company sign-in page.
- There is no domain table; tenants and offices have only a slug. The `tenant.domain.*` keys exist but nothing uses them.
- Emails use one sender and mention Qrew in subjects and text; the two-factor issuer is `Qrew`.
- Product images upload from the browser to R2, whose CORS list names each app origin.

## Decision

### 1. Addresses
- Qrew itself stays on its Vercel address (no Qrew-owned domain for now). The platform admin panel stays there.
- A client gets `app.<their-domain>` as one DNS record (CNAME) pointing to the wiring Vercel project. Their website stays on its own hosting.
- An address belongs to one tenant. The table has an optional office column, unused for now, so office addresses can be added later without rework.
- Each hostname belongs to exactly one tenant, enforced by a unique index.
- Each tenant has at most one **primary** address. Other addresses of the same tenant redirect to it with the path and query kept.

### 2. Lifecycle and takeover protection
- States: `pending` → `active` → `removed`. An address serves the app only when `active`.
- It becomes `active` only after a check confirms its DNS points to the Vercel project and HTTPS answers with a valid certificate.
- Unknown, `pending` and `removed` addresses show a plain "This address isn't set up" page: no Qrew name, no sign-in form, no API call.
- Removal takes effect in Qrew immediately. The operator then removes the domain from Vercel and deletes the DNS record; the screen and checklist say so, because a leftover record is how abandoned domains get taken over.
- On a client address only that tenant opens. `/platform`, `/admin`, `/account` and other tenants' paths answer "not found", even for a person signed in with access elsewhere.

### 3. Who manages domains
- Only the platform team adds, verifies and removes domains, from the platform tenant pages (until that screen exists, from a CLI command). Clients never see DNS.
- `tenant.domain.read`, `add`, `verify` and `remove` become inactive (ADR-0011 amendment).
- Domains are added to the Vercel project **by hand** in Vercel's dashboard. Qrew stores no Vercel token.
- No plan or module gate: only the platform can add a domain.

### 4. Trust
- CSRF, CORS and Better Auth `trustedOrigins` accept the fixed origins plus every `active` client address, read from the database (Better Auth accepts a function for `trustedOrigins`). Still no wildcards.
- Email links use the address the person belongs to: the tenant's primary `active` address, else the Vercel address.
- Google sign-in is off on client addresses (its callback would pass through a Qrew address).

### 5. Sign-in
- One company sign-in page accepts both tenant-local members and owners with a universal account. On a client address it signs into that tenant only, even if the owner has other tenants.
- An owner keeps one login across tenants: one `user` row, one membership per tenant. Name and email changes on the account update the copies on its memberships.

### 6. White label
- On a client address, screens, emails and the two-factor issuer carry the tenant's **display name, logo and browser icon**, set by the platform team. Colours stay with the Theme Package.
- Emails are sent from `no-reply@<client-domain>` once its Brevo email records pass; until then from the default sender, still under the client's name. The platform warns before inviting staff while the address or email records are not ready.
- Technical traces (for example the storefront's API host) are cleaned up later.

### 7. Separate databases
Not built and not offered. If a client signs and pays for isolation, they get a **dedicated copy of Qrew**: the same code and releases with their own API service, database and app project. Moving a tenant there is a one-off export and import with planned downtime. Splitting one Qrew across several databases is rejected: 31 business tables use composite foreign keys to shared tables and save in one transaction with the shared audit log.

## Consequences
- The origin list becomes data: a cached lookup of `active` addresses, invalidated on change.
- Each new client domain needs four manual steps (DNS, Vercel, email records, R2 CORS); the new-client checklist lists them.
- A login does not carry over between addresses; staff sign in again after a switch to a new primary address.
