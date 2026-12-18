# `modules/tenancy` — Agent Guide

Tenants, offices, memberships, invitations and the `/t/{slug}` member portal.

## What

- [application/](application/): one use case per file; [domain/](domain/): types, repository ports, and [domain/office-modules.ts](domain/office-modules.ts); [http/](http/): routes; [infrastructure/](infrastructure/): Drizzle schema (`tenants.allow_module_toggle`, `tenant_module_grants`, `office_module_grants`, `office_modules`), repository, member sessions, and [infrastructure/office-module-repository.ts](infrastructure/office-module-repository.ts).
- [application/create-tenant.ts](application/create-tenant.ts) backs `POST /api/v1/tenants`, the only HTTP path that creates a tenant.
- [application/get-tenant-summary.ts](application/get-tenant-summary.ts) backs `GET /api/v1/tenants/{tenantId}/summary`: returns `officeCount`, `memberCount`, `pendingInvitations` (unexpired) and `todayOrders` (via `TenantCommerceSummaryPort`), omitting any count the caller may not read and excluding archived offices.

## How

- `SELF_SERVICE_TENANTS_ENABLED` false (the production default) makes `CreateTenantUseCase` answer `403` `TENANT_SELF_SERVICE_DISABLED`. Shops are then created by [the onboarding CLI](../../cli/AGENTS.md), which has its own use case.
- **Module entitlements ([ADR-0008](../../../../../docs/adr/0008-module-entitlements.md)):** `office_modules` (enabled) is a subset of `office_module_grants` (office ceiling), which is a subset of `tenant_module_grants` (tenant ceiling), enforced by composite `ON DELETE CASCADE` foreign keys with plain `text` `module_key` (validated in `@qrew/contracts`). `tenants.allow_module_toggle` defaults to `false`. `DrizzleOfficeModuleRepository` implements both `OfficeModuleRepositoryPort` and `authz`'s `OfficeModuleLookupPort` (until platform grant endpoints land, `enableModule` ensures parent grant rows exist in the same executor).

## Why

- At launch Qrew provisions every shop, so strangers cannot fill the database. Self-service returns with plans and billing.
- Owning `office_modules` and its grant tables in `modules/tenancy` keeps `authz` decoupled from `modules/commerce`, and composite `ON DELETE CASCADE` FKs guarantee that revoking a tenant or office grant cleans up lower-level module rows without touching domain data.
