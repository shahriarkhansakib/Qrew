# `modules/tenancy` — Agent Guide

Tenants, offices, memberships, invitations and the `/t/{slug}` member portal.

## What

- [application/](application/): one use case per file; [domain/](domain/): types and the repository port; [http/](http/): routes; [infrastructure/](infrastructure/): Drizzle schema, repository and member sessions.
- [application/create-tenant.ts](application/create-tenant.ts) backs `POST /api/v1/tenants`, the only HTTP path that creates a tenant.
- [application/get-tenant-summary.ts](application/get-tenant-summary.ts) backs `GET /api/v1/tenants/{tenantId}/summary`: returns `officeCount`, `memberCount`, `pendingInvitations` (unexpired) and `todayOrders` (via `TenantCommerceSummaryPort`), omitting any count the caller may not read and excluding archived offices.

## How

- `SELF_SERVICE_TENANTS_ENABLED` false (the production default) makes `CreateTenantUseCase` answer `403` `TENANT_SELF_SERVICE_DISABLED`. Shops are then created by [the onboarding CLI](../../cli/AGENTS.md), which has its own use case.

## Why

- At launch Qrew provisions every shop, so strangers cannot fill the database. Self-service returns with plans and billing.
