# ADR-0009: Per-Module Office Configuration and Two-Level Labels

- **Date:** 2026-12-20
- **Status:** accepted
- **Deciders:** Project Owner

## Context

Under ADR-0008, offices are composed dynamically from atomic modules rather than fixed office types—one `clients` module serves both shop buyers and agency clients, and each office configures its own labels, numbering, defaults, and custom fields. Both customer Office Config pages (when `office_config` is enabled) and `/platform` Office Config pages (for Qrew administrators) must edit the same configuration without exposing office business data to platform administrators.

## Decision

### 1. Storage & Persistence (`modules/tenancy`)

- **`office_module_configs`:** Keyed by `(office_id, module_key)` with a composite `ON DELETE CASCADE` foreign key to `offices(tenant_id, id)`. We intentionally do **not** reference `office_modules` or `office_module_grants` so an office's configuration survives disabling and re-enabling a module.
- **`tenant_labels`:** Keyed by `tenant_id` (`ON DELETE CASCADE` to `tenants(id)`), holding tenant-interface label overrides per active module plus `terms`, the structure-word overrides (`tenant`, `office`, `member`, each `{ singular, plural }`).
- **Optimistic concurrency:** Both tables store an integer `version` (`>= 1`). Writes accept `expectedVersion` (`0` when no row exists yet) and fail with `409 CONFIG_VERSION_CONFLICT` (`{ currentVersion }`) on mismatch. All writes run inside `UnitOfWork` with `audit_logs`.

### 2. Per-Module Strict Schemas (`packages/contracts`)

- Each active module key maps to a `z.strictObject` schema in `MODULE_CONFIG_SCHEMAS` (`parseModuleConfig`), rejecting unknown keys (`422`).
  - `orders`: `labels` (including rename-only `status.*` labels; transitions stay coded), `numbering` (`{ prefix? }`), `defaultDeliveryFeeMinor`.
  - `inventory`: `labels`, `defaultLowStockThreshold`.
  - All other active modules: `labels` (`nav`, and `singular`/`plural` for entity modules).
- **Numbering extensibility:** `ModuleNumberingConfigSchema` nests `prefix` under `numbering` so a future shared numbering service (#96) can add `format` tokens and `resetPeriod` without breaking existing configs. The service now exists (`modules/numbering`, #102): `numbering` also takes `format` and `resetPeriod`, and orders use it when `format` is set. `orders.display_number` stores the formatted number at creation time; older rows fall back to `#<number>`.

### 3. Two-Level Labels & Effective Read

- **Labels do not inherit between tenant and office** (owner decision, 2026-12-21). An office's effective labels are its own labels over Qrew defaults (`MODULE_LABEL_DEFAULTS`, `resolveEffectiveOfficeLabels`). Tenant labels apply only to the tenant interface (`resolveTenantLabels`).
- **Structure words** (Tenant, Office, Member) are renamed per tenant by platform admins through the same `PUT`, under the same version check; omitting `terms` leaves them unchanged. The canonical word stays `member` in code, tables, paths and permission keys. The platform interface always shows canonical words.
- Any active member of a tenant reads `{ labels, terms }` via `GET /api/v1/tenants/{tenantId}/labels`; the office labels `GET` also returns `terms`.
- Platform admins manage tenant overrides via `GET`/`PUT /api/v1/platform/tenants/{tenantId}/labels`.
- Any active office member can read merged labels in one call via `GET /api/v1/tenants/{tenantId}/offices/{officeId}/labels` (verified against active office membership, not gated on `office_config`).

### 4. Customer vs. Platform Surfaces & Field Mirrors

- **Customer config:** `GET`/`PUT /api/v1/tenants/{tenantId}/offices/{officeId}/modules/{moduleKey}/config` requires `office.settings.update`, `office_config` usable, and the target module usable (`403 MODULE_DISABLED`).
- **Platform config:** `GET`/`PUT /api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules/{moduleKey}/config` requires `platform.office.module.read`/`update` and the module granted to the office (`403 MODULE_NOT_GRANTED`), independent of `office_config`.
- **Platform field-definition mirrors:** `/api/v1/platform/tenants/{tenantId}/offices/{officeId}/field-definitions` (`GET`, `POST`, `PATCH`, `POST .../retire`) shares `modules/commerce` field-definition use cases with `scopeType: 'platform'` audit logs.

### 5. New-Record-Only Domain Application

- `orders.numbering.prefix` and `orders.defaultDeliveryFeeMinor` apply only when creating new staff or storefront orders (explicit `deliveryFeeMinor: 0` overrides the default).
- `inventory.defaultLowStockThreshold` applies only when creating new variants with `lowStockThreshold` omitted (explicit `0` overrides the default). Existing orders and variants are never mutated retroactively.

## Alternatives Considered

### Store config inside `office_modules`
- **Pros:** One fewer table.
- **Cons:** Disabling a module deletes its `office_modules` row, wiping configuration.
- **Why rejected:** Configuration must persist across module toggles.

### Embed effective labels in `GetAccessSnapshotUseCase`
- **Pros:** Zero extra HTTP calls on boot.
- **Cons:** Bloats the authz snapshot payload and couples `modules/authz` to `tenancy` label storage.
- **Why rejected:** A dedicated `GET .../offices/{officeId}/labels` endpoint keeps `authz` minimal and cacheable per office.

## Consequences

- **Positive:** Clean separation between configuration and business data, safe concurrent edits via `version`, zero retroactive mutation of historical records, and forward compatibility with #96 numbering.
- **Negative / Trade-offs:** Clients fetch `GET .../labels` per active office alongside the access snapshot.
- **Verification:** Enforced by `module-config.test.ts` (schema strictness, label precedence, number formatting) and `module-config.integration.test.ts` (customer/platform gates, `409` conflicts, new-order/new-variant defaults, platform field mirrors, reserved key rejection).
