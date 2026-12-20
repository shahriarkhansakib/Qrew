# `modules/tenancy` — Agent Guide

Tenants, offices, memberships, invitations and the `/t/{slug}` member portal.

## What

- [application/](application/): one use case per file; [application/platform-modules.ts](application/platform-modules.ts) backs `GET`/`PUT /api/v1/platform/tenants/{tenantId}/modules` and `/api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules`, and [application/office-config-settings.ts](application/office-config-settings.ts) backs `GET`/`PATCH /api/v1/tenants/{tenantId}/offices/{officeId}/config/settings` (`office.settings.update` + `office_config`, audited). [domain/](domain/): types, repository ports, [domain/office-modules.ts](domain/office-modules.ts), and [domain/module-dependencies.ts](domain/module-dependencies.ts) (`validateModuleTransition`). [http/](http/): routes, [http/platform-module-routes.ts](http/platform-module-routes.ts), and [http/office-config-routes.ts](http/office-config-routes.ts); [infrastructure/](infrastructure/): Drizzle schema (`tenants.allow_module_toggle`, `offices.office_admin_role_management`, `tenant_module_grants`, `office_module_grants`, `office_modules`), repository, member sessions, and [infrastructure/office-module-repository.ts](infrastructure/office-module-repository.ts).
- [application/create-tenant.ts](application/create-tenant.ts) backs `POST /api/v1/tenants`, the only HTTP path that creates a tenant.
- [application/get-tenant-summary.ts](application/get-tenant-summary.ts) backs `GET /api/v1/tenants/{tenantId}/summary`: returns `officeCount`, `memberCount`, `pendingInvitations` (unexpired) and `todayOrders` (via `TenantCommerceSummaryPort`), omitting any count the caller may not read and excluding archived offices.

## How

- `SELF_SERVICE_TENANTS_ENABLED` false (the production default) makes `CreateTenantUseCase` answer `403` `TENANT_SELF_SERVICE_DISABLED`. Shops are then created by [the onboarding CLI](../../cli/AGENTS.md), which has its own use case.
- **Module entitlements ([ADR-0008](../../../../../docs/adr/0008-module-entitlements.md)):** `office_modules` (enabled) is a subset of `office_module_grants` (office ceiling), which is a subset of `tenant_module_grants` (tenant ceiling), enforced by composite `ON DELETE CASCADE` foreign keys with plain `text` `module_key` (validated in `@qrew/contracts`). `office_config` gates the Office Configuration Center (`roles`, `custom_fields`, `theme`, `invoice_templates`, `dashboard_config` depend on it). `tenants.allow_module_toggle` defaults to `false`, blocking tenant-user toggles (`403 MODULE_TOGGLE_DISABLED`), and tenant-side toggles also require `office_config` enabled (`403 MODULE_DISABLED`), while platform admins can always update grants and enabled state. Granting a module to an office enables it by default unless `enabled` is specified, and `validateModuleTransition` enforces `409 MODULE_DEPENDENCY_MISSING` / `409 MODULE_HAS_DEPENDENTS` at every level. `DrizzleOfficeModuleRepository` implements both `OfficeModuleRepositoryPort` and `authz`'s `OfficeModuleLookupPort`. Every change runs in `UnitOfWork` with `audit_logs`.

## Why

- At launch Qrew provisions every shop, so strangers cannot fill the database. Self-service returns with plans and billing.
- Owning `office_modules` and its grant tables in `modules/tenancy` keeps `authz` decoupled from `modules/commerce`, and composite `ON DELETE CASCADE` FKs guarantee that revoking a tenant or office grant cleans up lower-level module rows without touching domain data.
