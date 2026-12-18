# ADR-0008: Atomic Module Entitlements with Tenant and Office Grants

- **Date:** 2026-12-18
- **Status:** proposed
- **Deciders:** Project Owner

## Context

Today Qrew has a single module key, `commerce`, stored in `office_modules` (`modules/commerce`). That model has three structural gaps:

1. **Coarse granularity:** `commerce` unlocks products, inventory, customers, orders, and storefront together, while the office admin panel is not gated by a module at all. The business needs atomic modules granted by Qrew staff, with nothing unlocked until a platform administrator enables it.
2. **Split enforcement:** Route handlers guard commerce endpoints with per-route `requireModule('commerce')` middleware, `AuthenticateStorefrontUseCase` and `CreateStorefrontChannelUseCase` check `isModuleEnabled(..., 'commerce')` directly, and `GetAccessSnapshotUseCase` (`modules/authz`) reads `OfficeModuleLookupPort` to populate `entitlements[].modules` without filtering `grants[].permissions`. A route can forget the middleware, and the access snapshot can advertise permissions that the route subsequently refuses.
3. **No platform ceiling:** Tenants can toggle `office_modules` directly via `office.module.enable` / `office.module.disable` without a platform-granted ceiling or tenant-level switch. Meanwhile, subscription plan quotas and entitlement lines added in #74 are display-only text and enforce nothing.

## Decision

### 1. Atomic Module Catalog & Dependency Graph

Modules are defined as a static catalog with explicit dependencies in `@qrew/contracts` (and mirrored in the database enum/check constraint):

| Module Key | Status | Dependencies | Scope Covered |
| :--- | :--- | :--- | :--- |
| `products` | Active | — | Products, variants, product images |
| `inventory` | Active | `products` | Stock levels, receive/adjust movements |
| `customers` | Active | — | Office customers / CRM contacts |
| `orders` | Active | `products`, `customers` | Order management & POS/admin order flows |
| `storefront` | Active | `products`, `orders` | Storefront channels & public storefront API |
| `office_admin` | Active | — | Office admin panel (roles, members, settings, custom fields) |
| `analytics` | Reserved (later) | `orders`, `inventory` | Commerce & operational analytics |
| `reviews` | Reserved (later) | `products` | Product reviews |
| `crm` | Reserved (later) | `customers` | Extended CRM workflows |
| `finances` | Reserved (later) | — | Financial ledger & reporting |
| `invoices` | Reserved (later) | `orders`, `customers` | Invoicing |
| `expenses` | Reserved (later) | `finances` | Expense tracking |

*Owner confirmation note:* `office_admin` is proposed as a single atomic module initially; if sidebar-level gating is required, it can be split into `office_roles`, `office_members`, `office_settings`, and `custom_fields` before implementation.

**Default for new offices:** Empty (`∅`). Creating a new office unlocks zero modules until a platform administrator grants them (or `onboard-shop` explicitly provisions them).

### 2. Three-Layer Entitlement Model & Schema

Entitlements are governed by three sets with a strict subset invariant:

$$\text{office\_modules (enabled)} \subseteq \text{office\_module\_grants (office ceiling)} \subseteq \text{tenant\_module\_grants (tenant ceiling)}$$

1. **`tenant_module_grants`** (`tenant_id`, `module_key`, `granted_at`, `granted_by`)
   - Managed exclusively by platform administrators (subscription plans will supply defaults later).
2. **`office_module_grants`** (`tenant_id`, `office_id`, `module_key`, `granted_at`, `granted_by`)
   - Managed exclusively by platform administrators; composite foreign key `(tenant_id, office_id)` to `offices` per ADR-0003. Cannot contain a module absent from `tenant_module_grants`.
3. **`office_modules`** (`tenant_id`, `office_id`, `module_key`, `enabled_at`, `enabled_by`)
   - Existing table representing the enabled state per office. Ownership moves from `modules/commerce` to `modules/tenancy` so `modules/authz` no longer depends on `modules/commerce`.
4. **`tenants.allow_office_config`** (`boolean NOT NULL DEFAULT false`)
   - Gates whether authorized tenant users (`office.module.enable` / `office.module.disable`) may toggle `office_modules` within `office_module_grants`. When `false`, only platform administrators can change `office_modules`.

Every grant, revoke, toggle, and `allow_office_config` update executes inside a `UnitOfWork` transaction alongside an `audit_logs` entry (`tenant.module.granted`, `tenant.module.revoked`, `office.module.granted`, `office.module.revoked`, `office.module.enabled`, `office.module.disabled`, `tenant.office_config.updated`).

### 3. Permissions & Authorization Engine Integration

Effective office access is **`role permission AND required module usable`**.

- **`entitlementModuleKey` on `PermissionCatalogEntry`:** `permissions.module_key` in `modules/authz/domain/permission-catalog.ts` is already used as a UI grouping label (`Platform`, `Tenancy`, etc.). We add a nullable `entitlementModuleKey` (`entitlement_module_key`) field on `PermissionCatalogEntry` (and `permissions` table) rather than overloading `moduleKey`.
  - `null` = core permission (always allowed when the role grants it, e.g., `office:read`).
  - Non-null = office-scope permission requiring that atomic module to be usable in the target office.
- **Single enforcement point (`AuthorizationEngine`):** For `office` scope, `AuthorizationEngine.authorize` queries `OfficeEntitlementLookupPort` (implemented by `modules/tenancy`) and refuses with `403 MODULE_DISABLED` if the permission's `entitlementModuleKey` is not usable (i.e., not present in all three layers: `tenant_module_grants`, `office_module_grants`, and `office_modules`). This replaces the per-route `requireModule` middleware so no route can omit the check.
- **Honest access snapshot (`GetAccessSnapshotUseCase`):** Omits any office-scope permission whose `entitlementModuleKey` is not usable in that office, preserving the invariant verified by `access-snapshot.integration.test.ts` (snapshot lists a key if and only if `authorize` allows it).
- **Roles stay untouched:** `roles` and `role_permissions` are never modified when modules are granted, revoked, or toggled. Re-enabling a module restores prior role access immediately.
- **Storefront:** `AuthenticateStorefrontUseCase` and `CreateStorefrontChannelUseCase` check the `storefront` module (after migrating off `'commerce'`).

### 4. Dependency Enforcement in the API

- **Grant / Enable:** Adding a module to `tenant_module_grants`, `office_module_grants`, or `office_modules` requires all of its dependencies to already exist at that level (or be included in the same batch request). Missing dependencies return `409 MODULE_DEPENDENCY_MISSING` with the missing module keys.
- **Disable / Revoke at office toggle:** Disabling a module in `office_modules` while an enabled dependent needs it returns `409 MODULE_HAS_DEPENDENTS` with the list of dependent keys, allowing the UI to offer a "disable together" confirmation.
- **Shrinking platform sets:** Revoking a module from `tenant_module_grants` or `office_module_grants` force-deletes that module (and any transitive dependents) from lower levels (`office_module_grants` and `office_modules`) inside the same `UnitOfWork` transaction. All domain data (`products`, `orders`, `customers`, etc.) is preserved.

### 5. Platform Endpoints & Permission Keys

Platform administrators hold no office permissions (ADR-0006), so grants are managed via new platform-scope endpoints and dot-notation keys added to `PERMISSION_CATALOG` and `PLATFORM_ROLE_PERMISSIONS` (`super_admin` and `platform_admin`):

- `platform.tenant.module.read` — `GET /api/v1/platform/tenants/{tenantId}/modules`
- `platform.tenant.module.update` — `PUT /api/v1/platform/tenants/{tenantId}/modules` (and `allowOfficeConfig` flag)
- `platform.office.module.read` — `GET /api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules`
- `platform.office.module.update` — `PUT /api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules`

### 6. Onboarding (`onboard-shop`)

`onboard-shop` explicitly grants the template's atomic modules across `tenant_module_grants`, `office_module_grants`, and `office_modules` inside its provisioning transaction with corresponding `audit_logs` records, rather than relying on implicit defaults.

### 7. Quotas Stay Display-Only

Subscription plan quotas and entitlement lines (#74) remain display-only. Quota enforcement and per-office quota overrides are deferred to a future ADR/epic and will reuse the same platform-admin tenant/office configuration pages.

## Migration & Rollback

Because Render deploys `main` automatically on green CI, existing `commerce` offices must continue working through the rollout:

1. **Forward-only SQL migration (Issue 1):**
   - Add `tenants.allow_office_config boolean NOT NULL DEFAULT false`.
   - Create `tenant_module_grants` and `office_module_grants`.
   - Widen `office_modules.module_key` to accept the new atomic keys **while keeping `'commerce'` as a deprecated alias**.
   - Backfill: for every office that currently has `'commerce'` in `office_modules`, insert `products`, `inventory`, `customers`, `orders`, `storefront`, and `office_admin` into `tenant_module_grants`, `office_module_grants`, and `office_modules` (`ON CONFLICT DO NOTHING`).
2. **Transition period:** Keep `'commerce'` rows in `office_modules` until Issue 2 (Storefront check switched to `'storefront'`) and Issue 5 (UI wiring) are deployed.
3. **Cleanup migration (Issue 6):** Delete `'commerce'` rows from `office_modules` and remove `'commerce'` from the enum/constraint.
4. **Verification:** Integration test seeds a pre-migration `'commerce'` office, runs the backfill, and asserts Storefront API + admin commerce routes return `200` and `GetAccessSnapshotUseCase` agrees with `AuthorizationEngine.authorize`.
5. **Rollback:** If deployment fails before Issue 6, rolling back the application on Render keeps `'commerce'` rows intact so the previous build continues serving traffic. A forward rollback migration can drop `tenant_module_grants`, `office_module_grants`, and `tenants.allow_office_config` without touching `'commerce'` rows or domain data.

## Alternatives Considered

### Keep per-route `requireModule` middleware
- **Pros:** Minimal change to `modules/authz`.
- **Cons:** Easy to forget on new routes; `GetAccessSnapshotUseCase` still drifts from actual route enforcement unless duplicated.
- **Why rejected:** Centralizing in `AuthorizationEngine` guarantees one enforcement point and snapshot agreement.

### Reuse `permissions.module_key` or maintain a detached map
- **Pros:** Avoids adding a column to `permissions`.
- **Cons:** `permissions.module_key` is already a UI grouping label (`Platform`, `Tenancy`); a detached map can drift from the permission catalog.
- **Why rejected:** Adding nullable `entitlementModuleKey` on `PermissionCatalogEntry` keeps the catalog as the single source of truth.

### Create a separate `modules/entitlements` module
- **Pros:** Isolates entitlement tables in their own module.
- **Cons:** Introduces a new cross-module dependency for `tenancy`, `authz`, and `platform-admin` with small table surface.
- **Why rejected:** Housing entitlement tables in `modules/tenancy` removes `authz -> commerce` coupling while keeping module boundaries lean.

### Mutate `role_permissions` when modules are toggled
- **Pros:** `AuthorizationEngine` would not need module checks.
- **Cons:** Destroys custom role configuration whenever a module is temporarily disabled or revoked.
- **Why rejected:** Roles must stay unchanged so re-enabling a module restores access cleanly.

## Consequences

- **Positive:** Atomic feature gating per tenant and office, zero-default security posture, single enforcement point in `AuthorizationEngine` with snapshot agreement, and removal of `authz -> commerce` dependency.
- **Negative / Trade-offs:** Every office-scope permission in `PERMISSION_CATALOG` must be audited and tagged with its `entitlementModuleKey`; temporary dual-support for `'commerce'` is required until Issue 6.
- **Verification:** Enforced by `access-snapshot.integration.test.ts` (snapshot/authorize agreement), dependency conflict tests (`409`), platform/tenant isolation tests, and the `'commerce'` backfill integration test.

## Implementation Plan

1. **Issue 1 — Schema, migration, backfill & contracts catalog** *(foundation; blocks 2, 3, 4)*
   - Add atomic module catalog + dependency graph in `@qrew/contracts`; move `office_modules` ownership to `modules/tenancy`; add `tenant_module_grants`, `office_module_grants`, `tenants.allow_office_config`, and `'commerce'` backfill migration.
2. **Issue 2 — `AuthorizationEngine`, `GetAccessSnapshotUseCase` & Storefront switch** *(depends on 1; parallel with 3 & 4)*
   - Add `entitlementModuleKey` to `PermissionCatalogEntry`, enforce in `AuthorizationEngine.authorize` + `GetAccessSnapshotUseCase`, remove `requireModule`, and switch Storefront checks to `storefront`.
3. **Issue 3 — Platform endpoints & tenant toggle guards** *(depends on 1; parallel with 2 & 4)*
   - Add `platform.tenant.module.*` and `platform.office.module.*` keys, platform grant/revoke routes, tenant `allow_office_config` toggle, dependency checks (`409`), cascade force-disable, and `UnitOfWork` audit logs.
4. **Issue 4 — `onboard-shop` CLI & template update** *(depends on 1; parallel with 2 & 3)*
   - Update onboarding templates and `OnboardShopUseCase` to grant atomic modules across all three layers with audit logs.
5. **Issue 5 — Platform admin & tenant UI wiring pages** *(depends on 2 & 3)*
   - Build platform admin tenant/office module management UI and tenant office-config toggle UI (with "disable together" dependency prompt).
6. **Issue 6 — Remove deprecated `'commerce'` alias** *(depends on 2, 3, 4, 5)*
   - Delete legacy `'commerce'` rows and remove `'commerce'` from schemas and contracts.
