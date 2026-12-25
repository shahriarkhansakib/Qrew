# ADR-0008: Atomic Module Entitlements with Tenant and Office Grants

- **Date:** 2026-12-18
- **Status:** accepted; parts replaced by [ADR-0011](0011-access-ownership-modules-currency.md): the `office_config` dependencies, `custom_fields` as a module, tenants and offices switching modules themselves, and granting that also enables
- **Deciders:** Project Owner

> **Module-boundary approval (`AGENTS.md` §2):** Moving `office_modules` from `modules/commerce` into `modules/tenancy` changes module ownership and is explicitly approved by the project owner upon merging this ADR.

## Context

Today Qrew has a single module key, `commerce`, stored in `office_modules` (`modules/commerce`). That model has three structural gaps:

1. **Coarse granularity:** `commerce` unlocks products, inventory, clients, orders, and storefront together, while office admin pages (`roles`, `members`, `custom_fields`, `settings`, `theme`, `invoice_templates`, `dashboard_config`) and newer features (`suppliers`, `channels`, `ops_files`, `workspace_tasks`) are not module-gated.
2. **Split enforcement:** Route handlers guard commerce endpoints with per-route `requireModule('commerce')` middleware, `AuthenticateStorefrontUseCase` and `CreateStorefrontChannelUseCase` check `isModuleEnabled(..., 'commerce')` directly, and `GetAccessSnapshotUseCase` (`modules/authz`) reads `OfficeModuleLookupPort` to populate `entitlements[].modules` without filtering `grants[].permissions`. A route can omit the middleware, and the access snapshot can advertise permissions that the route refuses.
3. **No platform ceiling:** Tenants can toggle `office_modules` directly via `office.module.enable` / `office.module.disable` without a platform-granted ceiling or per-tenant toggle switch. Meanwhile, subscription plan quotas and entitlement lines added in #74 are display-only text and enforce nothing.

## Decision

### 1. Clean Break & Database Reset

There is no real client data, so **the database is reset (wiped) on deploy** and the test shop is re-created with `onboard-shop` after the wipe. We do **not** keep a `commerce` alias, backfill existing `commerce` rows, or run any transition period. All schema changes remain forward-only SQL migrations generated via `pnpm db:generate` and applied via `pnpm db:migrate` (never `drizzle-kit push` and never editing applied migrations).

### 2. Atomic Module Catalog & Dependency Graph

Modules are atomic—one key per feature and one key per office admin-panel page (the single `office_admin` module is removed). See **Appendix A** for the full catalog.

- **Active feature modules (8):** `clients`, `orders`, `inventory`, `products`, `suppliers`, `channels` (storefront channels and public Storefront API), `ops_files`, `workspace_tasks`.
- **Active admin-panel / Office Config modules (8):** `office_config` (gates the Office Configuration Center and tenant-side module toggles), `roles`, `members`, `custom_fields`, `settings`, `theme`, `invoice_templates`, `dashboard_config`.
- **Reserved for future work (10, since reduced: `finances`, `expenses`, `wallets` and `invoices` are active):** `analytics`, `reviews`, `finances`, `invoices`, `expenses`, `wallets`, `delivery`, `returns`, `promotions`, `quotations`.

**Default for new tenants and offices:** Empty (`∅`). Nothing unlocks until a platform administrator (`platform_admin` or `super_admin`) grants it (or `onboard-shop` explicitly provisions it).

#### Dependency Table

| Module Key | Required Dependencies |
| :--- | :--- |
| `products` | — |
| `inventory` | `products` |
| `clients` | — |
| `orders` | `products`, `inventory`, `clients` |
| `channels` | `products`, `orders` |
| `suppliers` | `products` |
| `ops_files` | — |
| `workspace_tasks` | — |
| `office_config` | — |
| `members`, `settings` | — |
| `roles`, `custom_fields`, `theme`, `invoice_templates`, `dashboard_config` | `office_config` |
| `analytics` *(reserved)* | `orders`, `inventory` |
| `reviews` *(reserved)* | `products` |
| `finances` | `clients` |
| `invoices` | — *(active since #123; `invoice_templates` now also depends on it, [ADR-0010](0010-finance-and-invoices.md))* |
| `expenses` *(reserved)* | `finances` |

*Why `orders` requires `clients`:* `orders.customer_id` is `NOT NULL` with a composite foreign key to `customers`, and guest storefront checkout (`CreateOrderUseCase.executeForStorefront`) finds or creates a `customers` row inside the order's transaction.

### 3. Three-Layer Grant & Enabled Model

Entitlements are governed by three nested sets:

$$\text{office\_modules (enabled)} \subseteq \text{office\_module\_grants (office ceiling)} \subseteq \text{tenant\_module\_grants (tenant ceiling)}$$

1. **Level 1 — `tenant_module_grants` (`tenant_id`, `module_key`, `granted_at`, `granted_by`):** Set per tenant by `platform_admin` / `super_admin` on `/platform` Tenant Config.
2. **Level 2 — `office_module_grants` (`tenant_id`, `office_id`, `module_key`, `granted_at`, `granted_by`):** Subset of Level 1, set per office only by `platform_admin` / `super_admin` on `/platform` Office Config.
3. **Level 3 — `office_modules` (`tenant_id`, `office_id`, `module_key`, `enabled_at`, `enabled_by`):** Enabled state per office, subset of Level 2.
   - **Grant enables by default:** Granting a module to an office inserts into both `office_module_grants` and `office_modules` in the same `UnitOfWork` transaction (no second step required).
   - **Per-tenant toggle switch:** `tenants.allow_module_toggle boolean NOT NULL DEFAULT false` **and** the office's `office_config` module (#90) together control whether authorized tenant users (`office.module.enable` / `office.module.disable`) may toggle `office_modules` within `office_module_grants`. When `allow_module_toggle` is `false`, toggles return `403 MODULE_TOGGLE_DISABLED`; when `office_config` is not usable, Office Config endpoints (including module enable/disable, custom roles writes, custom field definitions, theme, invoice templates, and dashboard config) return `403 MODULE_DISABLED`. Only platform administrators may change `office_modules` otherwise (via `PUT /api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules` accepting `{ granted, enabled? }`).
   - **Per-office role management switch (#92):** `office.role.read` is not gated by `office_config` so Office Admin can list roles for member assignment in any office. Office-scope role writes (`office.role.create/update/delete/grant_permission/revoke_permission`) require `office_config` usable, and when `offices.office_admin_role_management` (default `false`) is off, also require `office.settings.update` (else `403 ROLE_MANAGEMENT_DISABLED`). The flag is managed via `GET`/`PATCH /api/v1/tenants/{tenantId}/offices/{officeId}/config/settings` (`office.settings.update` + `office_config`) and exposed on `GET /api/v1/tenants/{tenantId}/offices/{officeId}/modules`.
   - **`tenants.allow_office_config` is removed:** Office Config pages are gated by their own admin-page modules (`roles`, `members`, `custom_fields`, `settings`, `theme`, `invoice_templates`, `dashboard_config`), not by a separate tenant boolean.

Every grant, revoke, toggle, and `allow_module_toggle` update runs inside a `UnitOfWork` transaction with an `audit_logs` entry (`tenant.module.granted`, `tenant.module.revoked`, `office.module.granted`, `office.module.revoked`, `office.module.enabled`, `office.module.disabled`, `tenant.module_toggle.updated`).

### 4. Dependency Enforcement & Display-Only Quotas

- **Enabling / Granting:** Adding a module at any level requires all of its dependencies to be present at that level (or included in the same request). Missing dependencies return **`409 MODULE_DEPENDENCY_MISSING`** with `{ missingDependencies: string[] }`.
- **Disabling / Revoking at every level:** Revoking a module from `tenant_module_grants` or `office_module_grants`, as well as disabling it in `office_modules`, checks for dependents at that level and refuses with **`409 MODULE_HAS_DEPENDENTS`** (`{ dependents: string[] }`) unless those dependents are revoked/disabled together in the same request.
- **Structural cascade:** On valid revokes (single or batch), composite `ON DELETE CASCADE` foreign keys remove lower-level `office_module_grants` and `office_modules` rows inside the same `UnitOfWork` transaction (with audit logs) while preserving all domain data (`products`, `orders`, `customers` table, etc.).
- **Quotas stay display-only:** Subscription plan quotas and entitlement lines (#74) remain display-only. Quota enforcement and per-office overrides come later and reuse the same `/platform` admin-only pages.

### 5. Permissions, Authorization Engine & Memoised Lookup

Effective office access is **`permission AND module usable`**.

- **`entitlementModuleKey` on `PermissionCatalogEntry`:** `permissions.module_key` in `modules/authz/domain/permission-catalog.ts` is a UI grouping label (`Platform`, `Tenancy`, etc.). We add a nullable `entitlementModuleKey` (`entitlement_module_key`) field to `PermissionCatalogEntry` and `permissions`.
  - Non-null = office-scope permission requiring that atomic module to be usable.
  - `null` = always allowed when the role grants it. Every `null` office-scope permission must be listed in `CORE_UNMODULAR_OFFICE_PERMISSIONS` (see **Appendix B**), enforced by a unit test in `permission-catalog.test.ts` that fails whenever any office-scope permission has neither a valid `entitlementModuleKey` nor an explicit entry in `CORE_UNMODULAR_OFFICE_PERMISSIONS`.
- **Single enforcement point (`AuthorizationEngine.authorize`):** For `office` scope, `AuthorizationEngine.authorize` reads usable modules through `OfficeEntitlementLookupPort` (implemented by `modules/tenancy`) and refuses with **`403 MODULE_DISABLED`** when the permission's `entitlementModuleKey` is not usable. Per-route `requireModule` middleware is removed.
- **One memoised query per request:** `OfficeEntitlementLookupPort.listUsableModules` executes a single query returning the usable module keys for the office (joining/intersecting `tenant_module_grants`, `office_module_grants`, and `office_modules`), memoised per request/office and shared with `GetAccessSnapshotUseCase`.
- **Honest access snapshot (`GetAccessSnapshotUseCase`):** Omits any office-scope permission whose `entitlementModuleKey` is not usable in that office, keeping `access-snapshot.integration.test.ts` agreement intact. `entitlements[].modules` lists the usable atomic module keys per office. Roles and `role_permissions` are never mutated when modules toggle.
- **Reserved modules:** Permissions mapped to reserved modules (`analytics`, `reviews`, `finances`, `invoices`, `expenses`) cannot be granted yet and therefore stay denied (`403 MODULE_DISABLED`) and omitted from the access snapshot for everyone until those modules are activated (none have live HTTP routes today).
- **Storefront:** `AuthenticateStorefrontUseCase` and `CreateStorefrontChannelUseCase` check the `channels` module.

### 6. Schema & Module Ownership (`modules/tenancy`)

- **Move `office_modules` into `modules/tenancy`:** Eliminates `authz -> commerce` coupling without creating a new module.
- **Plain `text` for `module_key`:** Store `module_key` as plain `text NOT NULL` (not a PostgreSQL enum) so adding modules does not require enum migrations; validate keys in `@qrew/contracts`.
- **Structural subset invariant via composite foreign keys (`ON DELETE CASCADE`):**
  - `tenant_module_grants`: `PRIMARY KEY (tenant_id, module_key)`, `FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE`.
  - `office_module_grants`: `PRIMARY KEY (office_id, module_key)`, `UNIQUE (tenant_id, office_id, module_key)`, `FOREIGN KEY (tenant_id, office_id) REFERENCES offices(tenant_id, id) ON DELETE CASCADE`, `FOREIGN KEY (tenant_id, module_key) REFERENCES tenant_module_grants(tenant_id, module_key) ON DELETE CASCADE`.
  - `office_modules`: `PRIMARY KEY (office_id, module_key)`, `FOREIGN KEY (tenant_id, office_id) REFERENCES offices(tenant_id, id) ON DELETE CASCADE`, `FOREIGN KEY (tenant_id, office_id, module_key) REFERENCES office_module_grants(tenant_id, office_id, module_key) ON DELETE CASCADE`.

### 7. Platform Endpoints & Permission Keys

Add four dot-notation platform permissions to `PERMISSION_CATALOG` and `PLATFORM_ROLE_PERMISSIONS` (`super_admin` and `platform_admin`):

- `platform.tenant.module.read` — `GET /api/v1/platform/tenants/{tenantId}/modules`
- `platform.tenant.module.update` — `PUT /api/v1/platform/tenants/{tenantId}/modules` (grants/revokes + `allowModuleToggle`)
- `platform.office.module.read` — `GET /api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules`
- `platform.office.module.update` — `PUT /api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules` (grants/revokes + optional `enabled` state)

#### Tenant-side office modules (`GET /api/v1/tenants/{tenantId}/offices/{officeId}/modules`)

Guarded by `office.module.read` (no new permission). Tenant users cannot call the platform endpoints, so this response carries what the customer Office Config → Modules page needs:

```ts
{
  allowModuleToggle: boolean,   // tenants.allow_module_toggle
  modules: Array<{              // one entry per active module key (16); reserved keys are never listed
    moduleKey: OfficeModuleKey,
    granted: boolean,           // an office_module_grants row exists
    enabled: boolean,           // an office_modules row exists
    enabledAt: string | null,   // null while not enabled
    enabledBy: UuidV7 | null,   // tenant membership id; null while not enabled
  }>
}
```

`granted: false` means "not in your plan"; `granted: true, enabled: false` means "available but off". With `allowModuleToggle: false` every `PUT` / `DELETE /modules/{moduleKey}` answers `403 MODULE_TOGGLE_DISABLED`. This replaced the former array of enabled modules only; `PUT` still returns a single `{ moduleKey, enabledAt, enabledBy }`.

### 8. Onboarding (`onboard-shop`)

`onboard-shop` explicitly grants the template's atomic modules across `tenant_module_grants`, `office_module_grants`, and `office_modules` inside its provisioning transaction with `audit_logs` entries. After the database wipe on deploy, the test shop is re-created by running `onboard-shop`.

## Alternatives Considered

### Keep per-route `requireModule` middleware
- **Pros:** Minimal change to `modules/authz`.
- **Cons:** Easy to omit on new routes; `GetAccessSnapshotUseCase` drifts from enforcement unless duplicated.
- **Why rejected:** Centralizing in `AuthorizationEngine` guarantees one enforcement point and snapshot agreement.

### Store `module_key` as a PostgreSQL enum
- **Pros:** Database-level value check.
- **Cons:** Every new module requires an `ALTER TYPE ... ADD VALUE` migration.
- **Why rejected:** Plain `text` validated in `@qrew/contracts` avoids enum migrations while composite FKs enforce referential integrity.

### Keep `office_modules` in `modules/commerce` or create `modules/entitlements`
- **Pros:** Avoids moving an existing table (`commerce`) or isolates entitlements (`entitlements`).
- **Cons:** `commerce` forces `authz -> commerce` dependency; a new `entitlements` module adds cross-module boilerplate for three small tables.
- **Why rejected:** Moving `office_modules` into `modules/tenancy` keeps module boundaries clean and minimal.

## Consequences

- **Positive:** Atomic feature and admin-page gating, zero-default security posture, structural subset integrity via composite FKs, single memoised enforcement point in `AuthorizationEngine`, and clean break without `commerce` legacy debt.
- **Negative / Trade-offs:** Requires database reset on deploy; `permission-catalog.ts` and `policy.ts` edits serialize Qrew #77, Issue 2, and Issue 3.
- **Verification:** Enforced by `permission-catalog.test.ts` (exhaustive mapping check), `access-snapshot.integration.test.ts` (snapshot/authorize agreement), `409` dependency tests, composite FK cascade tests, and platform/tenant isolation tests.

## Implementation Plan

Because Render deploys `main` on green CI, **enforcement (`Issue 2`) must land last**—after platform grant endpoints (`Issue 3`), `onboard-shop` (`Issue 4`), and `wiring.qrew #226` are ready—otherwise every office route would return `403 MODULE_DISABLED` with no way to grant modules. `Issue 3` does not depend on enforcement. Issues that edit `permission-catalog.ts` and `policy.ts` (**Qrew #77**, **Issue 3**, and **Issue 2**) **cannot run in parallel** and must run sequentially:

$$\text{Issue 1} \longrightarrow \text{Qrew \#77 (after wiring \#216)} \longrightarrow \text{Issue 3} \longrightarrow \text{Issue 2 (after Issue 4 \& wiring \#226 ready)}$$

- **Issue 1 (API — Schema, migration & contracts catalog)** *(foundation; blocks Qrew #77, Issues 2, 3, 4, and `wiring.qrew` #226)*
  - Move `office_modules` to `modules/tenancy`; add `tenant_module_grants`, `office_module_grants`, composite `ON DELETE CASCADE` FKs, `tenants.allow_module_toggle`, plain `text` `module_key`, and atomic module catalog + dependency map in `@qrew/contracts`.
  - **Acceptance criteria:**
    - *Happy:* Forward-only migration applies on a clean DB; `OfficeModuleKeySchema` validates all 15 active keys and dependency map.
    - *Edge:* Deleting a row from `tenant_module_grants` cascades to `office_module_grants` and `office_modules` while preserving domain rows.
    - *Error:* Inserting into `office_module_grants` without a matching `tenant_module_grants` row (or `office_modules` without `office_module_grants`) fails with FK violation.

- **Qrew #77 (API — Retire colon permission keys)** *(depends on `wiring.qrew` #216 and Issue 1; blocks Issue 3)*
  - Remove legacy colon keys so `Issue 3` and `Issue 2` only touch the dot vocabulary in `permission-catalog.ts` and `policy.ts`.

- **Issue 3 (API — Platform endpoints, `platform.*.module.*` + `theme`/`dashboard_config` keys & tenant toggle guards; no enforcement yet)** *(depends on Issue 1 and Qrew #77; blocks Issue 2)*
  - Add `platform.tenant.module.read/update` and `platform.office.module.read/update`; add `office.theme.read`, `office.theme.update`, `office.dashboard_config.read`, and `office.dashboard_config.update` additively to `PERMISSION_CATALOG` and `SYSTEM_ROLE_DEFINITIONS` (granted to the roles that hold `office.settings.*` today, with no module enforcement yet); implement `/api/v1/platform/tenants/{tenantId}/modules` and `/api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules` (grant enables by default); enforce `tenants.allow_module_toggle`, `409 MODULE_DEPENDENCY_MISSING`, `409 MODULE_HAS_DEPENDENTS` at **every** level (tenant grant, office grant, and office toggle), batch/cascade revokes, and `UnitOfWork` audit logs.
  - **Acceptance criteria:**
    - *Happy:* Platform admin grants tenant/office modules (auto-enabling `office_modules`); tenant user toggles within grant when `allow_module_toggle = true`; roles holding `office.settings.*` receive `office.theme.*` and `office.dashboard_config.*`; audit logs recorded.
    - *Edge:* Batch-revoking `products` + `inventory` together from `tenant_module_grants` cascades cleanly to office grants and enabled modules; platform admin can disable `office_modules` even when `allow_module_toggle = false`.
    - *Error:* Enabling `orders` without `products` + `inventory` + `clients` returns `409` with missing keys; revoking `products` from `tenant_module_grants` or `office_module_grants` (or disabling in `office_modules`) while `inventory` is still granted/enabled returns `409 MODULE_HAS_DEPENDENTS` with `['inventory']`; tenant toggle when `allow_module_toggle = false` returns `403`; non-admin calling platform endpoints returns `403`.

- **Issue 4 (API — `onboard-shop` CLI & template update)** *(depends on Issue 1; parallel with Qrew #77 & Issue 3; must land before Issue 2)*
  - Update onboarding template schema and `OnboardShopUseCase` to grant atomic modules across `tenant_module_grants`, `office_module_grants`, and `office_modules` with `audit_logs`.
  - **Acceptance criteria:**
    - *Happy:* `onboard-shop` provisions a shop with all template atomic modules granted and enabled across all three tables.
    - *Edge:* Template with no modules leaves all three tables empty.
    - *Error:* Template with missing dependency (e.g. `orders` without `inventory`) fails validation before DB writes.

- **Issue 2 (API — Enforcement switch: `AuthorizationEngine`, `GetAccessSnapshotUseCase`, memoised lookup, module mapping & `channels` switch)** *(lands last; depends on Qrew #77, Issue 3, Issue 4, and `wiring.qrew` #226)*
  - Add `entitlementModuleKey` to `PermissionCatalogEntry` (mapping `office.theme.*` to `theme`, `office.dashboard_config.*` to `dashboard_config`, and all other keys per **Appendix B**), add `CORE_UNMODULAR_OFFICE_PERMISSIONS` + exhaustiveness test in `permission-catalog.test.ts`, enforce in `AuthorizationEngine.authorize` (`403 MODULE_DISABLED`) + `GetAccessSnapshotUseCase` using one memoised `OfficeEntitlementLookupPort.listUsableModules` query per request, remove `requireModule`, and switch Storefront checks to `channels`.
  - **Acceptance criteria:**
    - *Happy:* Usable module allows office route (`200`) and includes its permissions in `GetAccessSnapshotUseCase` (including `office.theme.*` when `theme` is usable and `office.dashboard_config.*` when `dashboard_config` is usable); Storefront passes when `channels` is usable.
    - *Edge:* Multiple `authorize` checks in one request issue a single DB query; toggling a module off and back on preserves `role_permissions`.
    - *Error:* Disabled/ungranted module (including reserved modules) returns `403 MODULE_DISABLED` and is omitted from snapshot; adding an untagged office-scope key fails `permission-catalog.test.ts`.

- **`wiring.qrew` #226 (Contract sync, `entitlements` shape & Theme permission switch)** *(depends on Issue 1 for the module key list, not Issue 2; moves Theme page after Issue 3 deploys; must be ready before Issue 2 deploys)*
  - Sync hash-locked `@qrew/contracts` copy in `wiring.qrew` from Issue 1, update `entitlements[].modules` consumers and route/page module guards to use the 15 atomic keys, and move the `wiring.qrew` Theme page (wiring `#222`) from `office.settings.update` to `office.theme.update` (and `office.theme.read`) once Issue 3 is deployed. Without `#226`, the client hides Commerce pages once Issue 2 enforces atomic keys (though `snapshot.entitlements[].modules` is `z.string()`, so it will not crash).
  - **Acceptance criteria:**
    - *Happy:* All workspace pages and sidebar items gate against the atomic module keys in `snapshot.entitlements`; Theme page gates on `theme` + `office.theme.*`.
    - *Edge:* New office with empty `entitlements[].modules` renders only core unmodular routes.
    - *Error:* Unlicensed module route redirects or shows forbidden state without calling unpermitted APIs.

- **`wiring.qrew` #224 (Platform Admin Tenant Config & Office Config pages under `/platform`)** *(depends on Issue 3 & `wiring.qrew` #226)*
  - Build `/platform` Tenant Config (module grants + `allow_module_toggle`) and `/platform` Office Config (per-office module grants/enabled state). Platform admins cannot open customer workspaces (ADR-0006 / ADR-0007), so these pages live strictly under `/platform`.
  - **Acceptance criteria:**
    - *Happy:* Platform admin grants/revokes tenant and office modules and toggles `allow_module_toggle` from `/platform`.
    - *Edge:* Dependency prompts show missing dependencies or offer revoking/disabling dependents together.
    - *Error:* `409` dependency conflicts and `403` permission errors surface clearly in UI without partial state.

- **`wiring.qrew` #225 (All Tenants gear icon → `/platform` admin page)** *(depends on `wiring.qrew` #224)*
  - Update the gear icon in All Tenants to navigate to the `/platform` Tenant/Office Config admin page instead of `/office-config`.
  - **Acceptance criteria:**
    - *Happy:* Clicking the gear icon in All Tenants opens `/platform` Tenant/Office Config for that tenant.
    - *Edge:* Works for tenants with zero offices (lands on Tenant Config).
    - *Error:* No broken `/office-config` links remain for platform admins.

---

## Appendix A: Final Atomic Module Catalog

- **Active feature modules (8):** `products`, `inventory`, `clients`, `orders`, `channels`, `suppliers`, `ops_files`, `workspace_tasks`
- **Active admin-panel / Office Config modules (8):** `office_config`, `roles`, `members`, `custom_fields`, `settings`, `theme`, `invoice_templates`, `dashboard_config`
- **Reserved future modules (10):** `analytics`, `reviews`, `finances`, `invoices`, `expenses`, `wallets`, `delivery`, `returns`, `promotions`, `quotations`

*(Note: `office.settings.*` / `office.profile.*` map to `settings`; `office.role.*` maps to `roles`; `office.member.*` / `office.owner.*` map to `members`; `office.custom_field.*` maps to `custom_fields`; `office.invoice_template.*` maps to `invoice_templates`; `office.theme.*` maps to `theme` [and `wiring.qrew` Theme page `#222` moves from `office.settings.update` to `office.theme.update`]; `office.dashboard_config.*` maps to `dashboard_config`.)*

## Appendix B: Permission-to-Module Mapping

Every key in `PERMISSION_CATALOG` is mapped below. Any office-scope key marked `none, by design` must be listed in `CORE_UNMODULAR_OFFICE_PERMISSIONS` and verified by `permission-catalog.test.ts`.

### Platform, Tenant, and Shared Scope (`entitlementModuleKey = null`, `none, by design`)
- **Platform (54 keys + 4 legacy colon keys):** `platform:status:read`, `platform:admins:manage`, `platform:tenants:read`, `platform:tenants:manage`, `tenant.create`, `tenant.delete`, `platform.read`, `platform.legacy.crud`, `platform.setting.*`, `platform.identity.*`, `platform.member.*`, `platform.role.*`, `platform.permission.*`, `platform.plan.*`, `platform.feature.*`, `platform.subscription.*`, `platform.quota.*`, `tenant.owner.*`, `platform.tenant.*` (including new `platform.tenant.module.read/update`), `platform.office.*` (including new `platform.office.module.read/update`), `platform.blueprint.read`, `platform.theme.*`, `platform.support.read` → `none, by design`.
- **Tenant (42 keys + 4 legacy colon keys):** `tenant:read`, `tenant:manage`, `office:create`, `office:list`, `tenant.read`, `tenant.update`, `office.create`, `office.delete`, `office.read`, `office.update`, `tenant.member.*`, `tenant.role.*`, `tenant.brand.*`, `tenant.domain.*`, `tenant.subscription.*`, `tenant.quota.read`, `office.package.*`, `office.module.*`, `office.feature.*`, `tenant.agency.client_account.*`, `tenant.owner.transfer` → `none, by design`.
- **Shared (2 keys):** `shared.audit.event.read`, `shared.audit.event.export` → `none, by design`.

### Office Scope (227 dot keys + 2 legacy colon keys)

| Permission Key(s) | `entitlementModuleKey` |
| :--- | :--- |
| `office:read`, `office:manage`, `office.profile.read`, `office.profile.update`, `office.audit.view` | `none, by design` *(core office access)* |
| `office.settings.read`, `office.settings.update` | `settings` |
| `office.theme.read`, `office.theme.update` *(added in Issue 3; Theme page `#222` moves from `office.settings.update` in `#226`)* | `theme` |
| `office.dashboard_config.read`, `office.dashboard_config.update` *(added in Issue 3)* | `dashboard_config` |
| `office.member.read`, `office.member.add`, `office.member.update`, `office.member.remove`, `office.member.assign_role`, `office.owner.transfer` | `members` |
| `office.role.read`, `office.role.create`, `office.role.update`, `office.role.delete`, `office.role.grant_permission`, `office.role.revoke_permission` | `roles` |
| `office.custom_field.read`, `office.custom_field.create`, `office.custom_field.update`, `office.custom_field.retire` | `custom_fields` |
| `office.commerce.product.read`, `office.commerce.product.create`, `office.commerce.product.update`, `office.commerce.product.archive`, `office.commerce.variant.read`, `office.commerce.variant.create`, `office.commerce.variant.update`, `office.commerce.variant.set_price`, `office.commerce.variant.archive` | `products` |
| `office.commerce.warehouse.*`, `office.commerce.stock.*`, `office.commerce.stock_alert.*` | `inventory` |
| `office.commerce.supplier.*`, `office.commerce.purchase_order.*` | `suppliers` |
| `office.commerce.order.*`, `office.commerce.fulfillment.*`, `office.commerce.courier.*` | `orders` |
| `office.commerce.channel.*` | `channels` |
| `office.commerce.review.moderate` | `reviews` *(reserved — denied until activated)* |
| `office.client.*` | `clients` *(client records: shop buyers and agency clients; replaces `customers` and `office.crm.contact.*`, #95. The unused `office.crm.activity/pipeline/deal.*` keys were removed with the reserved `crm` module.)* |
| `office.ops.file.*`, `office.file.*` | `ops_files` |
| `office.ops.board.*`, `office.ops.task.*`, `office.ops.chat.*`, `office.ops.sop.*`, `office.ops.time.*`, `office.workspace.*` | `workspace_tasks` |
| `office.invoice_template.*` *(was `office.finance.invoice_template.*`, #123)* | `invoice_templates` |
| `office.invoice.*`, `office.finance.recurring_invoice.*`, `office.finance.quote.*` | `invoices` |
| `office.finance.expense.*`, `office.finance.requisition.*` | `expenses` *(reserved — denied until activated)* |
| `office.finance.payment.*`, `office.finance.currency.*`, `office.finance.gateway.*`, `office.finance.wallet.read` | `finances` *(reserved — denied until activated)* |
| `office.inbox.*`, `office.agency.*`, `office.automation.*`, `office.record.*`, `office.report.export` | `none, by design` *(unmodularized packs until dedicated modules are introduced)* |

## Amendment (#95)

The `customers` module key is renamed to `clients` (one module serves shop buyers and agency clients; each office labels it, ADR-0009) and the reserved key `crm` is dropped. Client endpoints are guarded by `office.client.read`, `create`, `update` and `archive` (`import` and `export` are catalog-only), replacing `office.crm.contact.*`. `PERMISSION_CATALOG_VERSION` is 3.0.0. Migration `0026` renames the key in the grant, enabled-module and module-config tables and in tenant labels, and renames or removes the permission rows. The `customers` table, `customer_id` columns, `/customers` endpoints and the `customer` field entity keep their names.
