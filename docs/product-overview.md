# Qrew — Product & System Overview

> **May be out of date.** This is not one of the living docs; where it differs, the `AGENTS.md` files and the code are right.

## 1. What Qrew Is
Qrew is a customizable, multi-tenant B2B office and business-management SaaS platform. Qrew delivers isolated, tailored web workspaces to subscribing organizations, structured around a strict multi-tenant hierarchy (`Platform -> Tenant -> Office`, expanding to `Department` and domain modules).

## 2. Workspaces & User Tiers
- **Platform Admin (`/admin`):** Internal Qrew operator console for managing customer tenants, platform administrators, global 2FA/security policies, and platform audit logs. Strictly partitioned from customer accounts.
- **Universal Account Hub (`/dashboard`):** Main Qrew portal where universal customer accounts (`user`) create, own, and switch between one or more independent Tenants.
- **Tenant Sub-Platform (`/t/[tenantSlug]/*` or `[tenantSlug].<rootDomain>`):** Isolated customer environment with tenant-scoped member login, email invitations, member/role management, and tenant audit monitoring (ADR-0007).
- **Office Workspace (`/t/[tenantSlug]/offices/[officeId]`):** Operational branch or location workspace scoped strictly inside its parent Tenant.

## 3. Repository Parts
- **`apps/web`:** Next.js 16 frontend, subdomain-to-portal rewriter (`src/proxy.ts`), and same-origin `/api/[...path]` proxy.
- **`apps/api`:** Hono + Node.js modular monolith on PostgreSQL 18 + Drizzle ORM:
  - `modules/authn` — Better Auth identity, credentials, OAuth, sessions, email verification, password reset, TOTP MFA, rate limiting.
  - `modules/authz` — Server-side permission catalog, custom roles, live `AuthorizationEngine`, and transactional `audit_logs`.
  - `modules/tenancy` — Tenants, offices, memberships, tenant-local member sessions/auth, office assignments, and invitations.
  - `modules/platform-admin` — Super Admin bootstrap, platform admin provisioning, tenant oversight, and platform security settings.
  - `modules/commerce`, `files`, `finances`, `invoices`, `numbering`, `wallets` — the office's daily work; each has its own `AGENTS.md`.
- **`packages/contracts`:** Pure Zod v4 DTOs shared between frontend and API.
- **`packages/formula`:** The invoice formula engine, shared with the frontend prototype.
- **`packages/config`:** Shared TypeScript presets and ESLint architectural boundary rules (`pnpm lint:arch`).

## 4. Implemented Today vs. Future Product Scope
- **Implemented:**
  - Tenants and offices isolated from each other, universal accounts and tenant-scoped members, roles per tenant and per office, invitations, two-factor sign-in and audit logs.
  - Modules granted by the platform per tenant and per office, with their settings, labels and custom fields.
  - Products, stock, clients and orders, and the public Storefront API.
  - Files with configurable stages.
  - The client ledger and payments, invoice templates, invoices with PDF, staff wallets, requisitions and expenses.
  - Client domains with their own brand.
- **Planned** *(not built; do not invent schemas or workflows ahead of an approved issue)*:
  - `Department` and finer organizational units.
  - Billing, and limits that follow from the subscription plan. Plans can be edited today, but enforce nothing.
  - Matching payments to invoices, dues and aging.
  - Theme Packages per tenant.

See [Domain Glossary](domain-glossary.md) for canonical terms and [ADRs](adr/README.md) for architectural decisions.
