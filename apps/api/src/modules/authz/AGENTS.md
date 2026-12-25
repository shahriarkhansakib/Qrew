# `modules/authz` — Agent Guide

Authorization for Qrew: decides what a signed-in actor may do at `platform`, `tenant` and `office` scope, from live PostgreSQL rows on every request.

## What

- [domain/own-money-only.ts](domain/own-money-only.ts): which keys the Wallets switch `ownMoneyOnly` leaves to the Office Owner. The engine and the access snapshot both ask it, so they agree. `AuthorizationEngine.holdsAnyOfficePermission(decision, keys)` lets a module check a second key of the same actor.
- [domain/permission-catalog.ts](domain/permission-catalog.ts): the permission catalog (`PERMISSION_CATALOG`, `PERMISSION_CATALOG_BY_KEY`) and `PERMISSION_CATALOG_VERSION` (`5.2.0`). Bump the version when a key is added (minor) or removed/renamed (major). Each entry has `ownerOnly: boolean`; `deriveSystemRolePermissions(scopeType)` derives `tenant_owner` (`tenant` + `shared`) and `office_owner` (`office` + `shared`) dynamically. `office.module.read` is `office`-scoped; `shared.audit.event.*` is `shared` (eligible in both `tenant` and `office` custom roles). `ownerOnly` keys (`tenant.owner.transfer`, `tenant.owner.manage`, `tenant.office.assign_owner`, `office.delete`, `office.owner.transfer`, `office.owner.manage`) are refused in custom roles (`403 PERMISSION_OWNER_ONLY`).
- [domain/policy.ts](domain/policy.ts): `PERMISSIONS`, `SYSTEM_ROLE_DEFINITIONS` (`tenant_owner` and `office_owner` only, derived via `deriveSystemRolePermissions`), `PLATFORM_ROLE_PERMISSIONS`, `OFFICE_CONFIG_MODULE_KEY`, scopes, `ActorPrincipal`, and the ports: `AuthzRepositoryPort`, `AuthorizationEnginePort`, `TenantScopeMembershipLookupPort`, `AccessSnapshotLookupPort` and `OfficeModuleLookupPort` (all implemented by `modules/tenancy`).
- [domain/permission-modules.ts](domain/permission-modules.ts): the module of every office permission (`OFFICE_MODULE_PERMISSIONS`, `moduleOfPermission`) and the keys that need none (`CORE_OFFICE_PERMISSIONS`). A new `office` or `shared` key must be added to one of them; `permission-modules.test.ts` fails otherwise.
- [application/authorization-engine.ts](application/authorization-engine.ts): `AuthorizationEngine.authorize` (the only enforcement point: the permission first, then its module, answering `403 MODULE_DISABLED`), `isModuleUsable` / `assertModuleUsable` for checks a permission cannot express (custom field entities, office summary counts), and `resolveAccessContext`. A module is usable when it is granted to the tenant and the office and enabled; the lookup runs once per request and office ([shared/request-cache.ts](../../shared/request-cache.ts)).
- [application/get-access-snapshot.ts](application/get-access-snapshot.ts): `GetAccessSnapshotUseCase`, which flattens what an actor may do into one grant per scope, leaving out the permissions of modules the office cannot use. Roles are never changed by turning a module off.
- `application/*-role*.ts`, `list-*.ts`: custom role CRUD, role and permission listings, audit logs.
- [application/role-actor.ts](application/role-actor.ts): who is changing a role, a customer's tenant or office decision, or a `PlatformRoleActor`.
- [http/guard-middleware.ts](http/guard-middleware.ts): `createAuthorizeMiddleware` / `createAuthorizeActorMiddleware`, which every protected route uses.
- [http/access-context-routes.ts](http/access-context-routes.ts): `GET /api/v1/access-context`.
- [http/access-snapshot-routes.ts](http/access-snapshot-routes.ts): `GET /api/v1/me/access` (universal session) and `GET /api/v1/t/{tenantSlug}/me/access` (universal user or tenant member, limited to that tenant). Both return `AccessSnapshotDto` from `@qrew/contracts` with `Cache-Control: no-store`.
- [http/role-routes.ts](http/role-routes.ts): role and permission endpoints.
- [http/platform-role-routes.ts](http/platform-role-routes.ts): `/api/v1/platform/tenants/{tenantId}/offices/{officeId}/roles` (`GET`, `POST`, `PATCH /{roleId}`, `DELETE /{roleId}`, `GET /permissions`), the platform team's setup of an office's custom roles.
- [infrastructure/](infrastructure/): Drizzle schema and `authz-repository.ts`.
- Everything public is re-exported from [index.ts](index.ts) only.

## How

- **Access snapshot:**
  - A universal user with an unverified email gets no grants.
  - A user with an active platform assignment gets only the `platform` grant (`PLATFORM_ROLE_PERMISSIONS`). They get none while platform MFA is required and missing, and none on a tenant portal.
  - Everyone else gets a `tenant` grant per active membership (from tenant primary + additional roles only) and an `office` grant per active office assignment (from office primary + additional roles only; `tenant_owner` without an office assignment gets no office grant). Each grant is the sorted, de-duplicated union of the same role ids `authorize` checks (`roleId` may be `null`).
  - Scopes whose roles grant nothing are omitted. Suspended tenants, revoked memberships and archived offices are filtered by the tenancy lookups, so they produce no grant.
  - `subject.userId` is the membership id for a tenant-member session. `entitlements` lists one entry per office grant with the modules enabled there, read through `OfficeModuleLookupPort` (implemented by `modules/tenancy`). `expiresAt` is `issuedAt` + 5 minutes.
- **Platform role setup (ADR-0011 section 5):** platform `authorize` with `platform.office.module.read` (reads) or `.update` (writes), then the `roles` module must be granted to the office (enabled and `office_config` are not checked). The check is injected from `app.ts`, because `commerce` owns it and already depends on this module. The delegation limit does not apply to a platform admin; owner-only, tenant and inactive keys and the built-in Office Owner role stay refused. Audit rows have scope `platform` and name the admin. There is no platform route to assign a role or an owner. An archived office answers `404 OFFICE_NOT_FOUND` on every write and on the role list.
- **Snapshot routes need a session, not a permission:** they only describe the caller. `tenantSlug` is validated with the contracts `SlugSchema`, so a malformed slug answers `422 VALIDATION_ERROR` before any lookup. Unknown well-formed slugs answer `401` to anonymous callers and `404 TENANT_NOT_FOUND` to signed-in ones; a member session for another tenant answers `403`.
- **Tests:** unit tests next to the code (`*.test.ts`); Postgres tests in `apps/api/tests/integration/`. `access-snapshot.integration.test.ts` checks, for every seeded role and every catalog key, that the snapshot lists a key exactly when `authorize` allows it. Group new tests into `happy paths` / `edge cases` / `error cases`.
- **Audit entries are kept for one year** (owner decision, #194). [`RemoveOldRecords`](../../shared/data-retention.ts) deletes older ones once a day beside the COD hold sweep in `server.ts`, together with expired member sessions, reset links a week after they expire, and idempotency keys after 30 days. The periods are constants there, not settings. Money history (ledger, payments, wallets, invoice revisions) is never deleted; don't add such a table to `composition/old-records-adapter.ts`.

## Why

- **Authn vs. authz** ([ADR-0002](../../../../../docs/adr/0002-authn-and-authz-separation.md)): `modules/authn` only says who the caller is; this module decides what they may do. Never put roles or permissions into `AuthenticatedIdentity`.
- **Admin vs. customer** ([ADR-0006](../../../../../docs/adr/0006-platform-admin-principal-separation.md)): platform administrators never hold customer tenant or office grants.
- **Tenant-member identities** ([ADR-0007](../../../../../docs/adr/0007-tenant-scoped-member-identities-and-subplatform.md)): `/t/{tenantSlug}` member sessions have no `user` row, so they are addressed by membership id and never see another tenant.
- **The snapshot is UX only:** the frontend uses it to hide navigation and disable actions. Every endpoint still authorizes on its own through the guard middleware, so the snapshot must never list a key that `authorize` would refuse.
- **Dot-only permission vocabulary (Phase 2 of #23):** All 10 legacy colon keys (`platform:status:read`, `platform:admins:manage`, `platform:tenants:read`, `platform:tenants:manage`, `tenant:read`, `tenant:manage`, `office:create`, `office:list`, `office:read`, `office:manage`) and the temporary `*_DOT` aliases were retired in `2.0.0` (`0021_retire_colon_permissions.sql` deletes any remaining colon grants and catalog rows after defensively copying them to their dot equivalents). All routes, policies, and catalog entries use dot keys exclusively.

## Guardrails

- Update this file in the same change whenever you add or change a route, port, use case or rule here.
- Change `authorize` and `GetAccessSnapshotUseCase` together; the agreement test fails otherwise.
- No caching of grants yet: both read live rows on every call.
- Coordinate with the `authn` owner before touching shared contracts ([Developer Ownership](../../../../../docs/developer-ownership.md)).
