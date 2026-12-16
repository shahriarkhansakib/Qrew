# `modules/platform-admin` — Agent Guide

Platform-level administration, security settings, and tenant/office oversight (`/api/v1/platform/*`).

## What

- [application/](application/): platform admin provisioning, status updates, security policy, paginated tenant list (`list-platform-tenants.ts`), and tenant office oversight (`list-platform-tenant-offices.ts`).
- [domain/](domain/): bootstrap and `PlatformTenantOversightPort` types.
- [http/routes.ts](http/routes.ts): OpenAPI routes guarded by `platform` scope permissions (`platform:tenants:read`, `platform:tenants:manage`, `platform:admins:manage`, etc.).

## How

- `GET /api/v1/platform/tenants` and `GET /api/v1/platform/tenants/{tenantId}/offices` share `PaginationQuerySchema` (`page`, `pageSize`) and `createPaginatedResponseSchema` (`{ items, meta }`), backed by `DrizzleTenancyRepository` in `modules/tenancy`.
- `ownerName` is resolved from active `tenant_owner` memberships, `staffCount` from active `office_assignments`, `planKey` defaults to `'enterprise'` until subscription plans (#10) are added, and `lifecycleStatus` is derived from `status` (`tenants` / `offices`).

## Why

- Paginating platform tenant and office lists avoids loading unbounded rows into the platform admin UI and aligns `/api/v1/platform/*` with `PaginationQuerySchema`.
