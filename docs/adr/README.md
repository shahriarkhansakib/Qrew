# Architecture Decision Records

| ADR | Title | Status | Date |
| :--- | :--- | :--- | :--- |
| [0001](0001-monorepo-and-modular-monolith.md) | pnpm Workspace Monorepo & Modular Monolith Boundaries | accepted | 2026-11-17 |
| [0002](0002-authn-and-authz-separation.md) | Separation of Better Auth (Authn) and Qrew Authorization Engine (Authz) | accepted | 2026-11-17 |
| [0003](0003-uuidv7-and-composite-tenant-fks.md) | Native PostgreSQL UUIDv7 Identifiers & Composite Foreign Keys | accepted | 2026-11-17 |
| [0004](0004-same-origin-nextjs-api-proxy.md) | Same-Origin `/api/*` Proxy and Read-Only RSC Session Forwarding | accepted | 2026-11-17 |
| [0005](0005-biome-turborepo-and-git-hooks.md) | Biome, Turborepo, Lean Architecture-Only ESLint, and Husky Hooks | accepted | 2026-11-19 |
| [0006](0006-platform-admin-principal-separation.md) | Strict `admin` vs. `user` Principal Separation & Dedicated `/admin` Panel | accepted | 2026-11-20 |
| [0007](0007-tenant-scoped-member-identities-and-subplatform.md) | Universal Account Hub, Tenant Sub-Platforms (`/t/[slug]`), and Tenant-Scoped Member Identities | accepted | 2026-11-30 |
| [0008](0008-module-entitlements.md) | Atomic Module Entitlements with Tenant and Office Grants | accepted, partly replaced by 0011 | 2026-12-18 |
| [0009](0009-module-configuration.md) | Per-Module Office Configuration and Two-Level Labels | accepted | 2026-12-20 |
| [0010](0010-finance-and-invoices.md) | Finance Area, Invoice Template Engine and the Shared Formula Engine | accepted | 2026-12-21 |
| [0011](0011-access-ownership-modules-currency.md) | Separate Tenant and Office Access, Ownership, Module Stages and Office Currency | accepted | 2026-12-22 |
| [0012](0012-custom-domains-and-white-label.md) | Client Domains and White Label on One Deployment | accepted | 2026-12-22 |
