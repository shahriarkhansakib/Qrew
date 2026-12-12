# `modules/commerce` — Agent Guide

Office-level commerce configuration: which modules an office has, and which custom fields its products, variants and customers carry. Both are rows, never code defaults. Products, customers, stock and orders will live here too.

## What

- [domain/commerce.ts](domain/commerce.ts): records and repository ports for office modules and field definitions.
- [domain/custom-fields.ts](domain/custom-fields.ts): `validateCustomFields(entity, values, definitions, { partial })`, the one validator for custom field values.
- [application/](application/): enable, disable and list modules; create, update, retire and list field definitions.
- [infrastructure/](infrastructure/): `office_modules` and `field_definitions` schema and repositories.
- [http/routes.ts](http/routes.ts), under `/api/v1/tenants/{tenantId}/offices/{officeId}`:
  - `GET /modules` (`office.module.read`), `PUT` / `DELETE /modules/{moduleKey}` (`office.module.enable` / `disable`)
  - `GET /field-definitions?entity=` (`office.custom_field.read`), `POST /field-definitions` (`create`), `PATCH /field-definitions/{fieldId}` (`update`), `POST /field-definitions/{fieldId}/retire` (`retire`)
- [http/require-module-middleware.ts](http/require-module-middleware.ts): `createRequireModule(repo)('commerce')`, answering `403 MODULE_NOT_ENABLED`.
- Everything public is re-exported from [index.ts](index.ts) only.

## How

- **Every commerce route** authorizes with `createAuthorizeActorMiddleware` at office scope, then mounts `requireModule('commerce')`, in that order. The routes above configure the office, so they do not require the module.
- **Writing custom values:** pass the active definitions to `validateCustomFields`. Use `partial: false` on create and `partial: true` on update, store the result, and treat `null` as "remove this key". Do not validate on read.
- **Scope:** every repository method takes `{ tenantId, officeId }`, so another office's id answers `404 FIELD_NOT_FOUND`. Both tables have a composite FK to `offices (tenant_id, id)`.
- **Definitions:** `entity`, `key` and `type` are immutable. `select` and `multiselect` need options; other types take none. A key is unique among non-retired rows of an office and entity (`409 FIELD_KEY_TAKEN`). A retired definition cannot be edited (`409 FIELD_RETIRED`).
- **Idempotency:** enabling, disabling and retiring twice succeed and write one audit event. Every change writes `audit_logs` in the same transaction.
- **Grants:** `tenant_owner` and `tenant_admin` hold all seven keys; `office_manager` and `office_member` only `office.custom_field.read`. `office.module.*` keys are tenant-scoped in the catalog, so custom office roles cannot hold them.
- **Access snapshot:** this module implements `OfficeModuleLookupPort` from `authz`, which fills `entitlements[].modules`.
- **Tests:** `domain/custom-fields.test.ts` and `apps/api/tests/integration/office-modules-and-fields.integration.test.ts`, grouped into `happy paths` / `edge cases` / `error cases`.

## Why

- **Rows, not defaults:** onboarding (#17) and a later field editor write the same tables, so changing a shop needs no deploy.
- **Retire instead of delete:** stored record values stay readable, and the key can be reused in a new row.
- **New rules apply to new writes only:** making a field required or removing an option must not break reads of older records.
- **`enabled_by` is a membership id without an FK:** tenant-member sessions have no `user` row, and removing a member must not disable a module.

## Guardrails

- Update this file in the same change whenever you add or change a route, port, use case or rule here.
- A new module key needs the contracts `OfficeModuleKeySchema` and the schema enum updated together.
