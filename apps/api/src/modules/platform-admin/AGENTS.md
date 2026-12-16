# `modules/platform-admin` — Agent Guide

Platform-level administration, security settings, subscription plans, and tenant/office oversight (`/api/v1/platform/*`).

## What

- [application/](application/): platform admin provisioning, status updates, security policy, platform summary, paginated tenant/office oversight, and subscription plans CRUD + reset (`/api/v1/platform/subscription-plans*`).
- [domain/](domain/): bootstrap, `PlatformTenantOversightPort`, and `SubscriptionPlansRepositoryPort` + built-in plan seeds (`Starter`, `Standard`, `Professional`, `Enterprise`).
- [infrastructure/](infrastructure/): `subscription_plans` Drizzle schema (`schema.ts`) and `DrizzleSubscriptionPlansRepository`.
- [http/routes.ts](http/routes.ts): OpenAPI routes guarded by `platform` scope permissions (`platform:tenants:read`, `platform:tenants:manage`, `platform.plan.read`, `platform.plan.update`, etc.).

## How

- `GET /api/v1/platform/tenants` and `GET /api/v1/platform/tenants/{tenantId}/offices` share `PaginationQuerySchema` (`page`, `pageSize`) and `createPaginatedResponseSchema` (`{ items, meta }`), backed by `DrizzleTenancyRepository` in `modules/tenancy` (`tenants.plan_key` stores the tenant's plan key).
- Subscription plan mutations run inside `UnitOfWork` transactions with audit logs (`CREATE_` / `UPDATE_` / `DELETE_SUBSCRIPTION_PLAN`, `RESET_SUBSCRIPTION_PLANS`), case-insensitive `name`/`key` uniqueness (`409 PLAN_NAME_TAKEN`), built-in immutability (`400 PLAN_BUILT_IN_IMMUTABLE` / `409 PLAN_BUILT_IN`), single `isPopular` enforcement, and same-currency `reassignTo` / `reset` guards (`422 VALIDATION_ERROR`).

## Why

- Paginating platform tenant, office, and subscription plan lists avoids loading unbounded rows into the platform admin UI and aligns `/api/v1/platform/*` with `@qrew/contracts`.
