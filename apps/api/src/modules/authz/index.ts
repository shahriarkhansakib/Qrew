export {
  AuthorizationEngine,
  type AuthorizationEngineOptions,
} from './application/authorization-engine.js';
export { CreateCustomRoleUseCase } from './application/create-custom-role.js';
export { DeleteCustomRoleUseCase } from './application/delete-custom-role.js';
export { GetAccessSnapshotUseCase } from './application/get-access-snapshot.js';
export {
  type EnrichedAuditLogItem,
  ListOfficeAuditLogsUseCase,
  ListPlatformAuditLogsUseCase,
  ListTenantAuditLogsUseCase,
} from './application/list-audit-logs.js';
export { ListOfficeRolesUseCase } from './application/list-office-roles.js';
export { ListPermissionsUseCase } from './application/list-permissions.js';
export { ListTenantRolesUseCase } from './application/list-tenant-roles.js';
export { UpdateCustomRoleUseCase } from './application/update-custom-role.js';
export {
  type CatalogScopeType,
  isPermissionEligibleForCustomRole,
  PERMISSION_CATALOG,
  PERMISSION_CATALOG_BY_KEY,
  PERMISSION_CATALOG_VERSION,
  type PermissionCatalogEntry,
} from './domain/permission-catalog.js';
export {
  CORE_OFFICE_PERMISSIONS,
  moduleOfPermission,
  OFFICE_MODULE_PERMISSIONS,
} from './domain/permission-modules.js';
export {
  type AccessContext,
  type AccessSnapshotLookupPort,
  type ActiveOfficeAccessRecord,
  type ActiveTenantMembershipRecord,
  type ActorPrincipal,
  type ActorSessionResolverPort,
  type AuditLogRecord,
  type AuthorizationDecision,
  type AuthorizationEnginePort,
  type AuthzRepositoryPort,
  asOfficeId,
  asTenantId,
  type EntryScope,
  OFFICE_CONFIG_MODULE_KEY,
  type OfficeId,
  type OfficeModuleLookupPort,
  PERMISSIONS,
  type Permission,
  type PermissionCatalogRecord,
  PLATFORM_ROLE_PERMISSIONS,
  type PlatformAssignmentRecord,
  type PlatformRoleKey,
  type PlatformSecuritySettingsRecord,
  type PrincipalType,
  type ResourceScope,
  type RoleTenantContextPort,
  type RoleWithPermissionsRecord,
  SYSTEM_ROLE_DEFINITIONS,
  SYSTEM_ROLE_KEYS,
  type SystemTenantRoleKey,
  type TenantId,
  type TenantMemberActorIdentity,
  type TenantScopeMembershipLookupPort,
  type UserScopeBinding,
} from './domain/policy.js';
export { createAccessContextRouter } from './http/access-context-routes.js';
export { createAccessSnapshotRouter } from './http/access-snapshot-routes.js';
export {
  type AuthzEnvVariables,
  createAuthorizeActorMiddleware,
  createAuthorizeMiddleware,
  createRequireActorForTenantMiddleware,
  createRequireAnyActorMiddleware,
  createRequireCustomerUserMiddleware,
} from './http/guard-middleware.js';
export { createPlatformOfficeRoleRouter } from './http/platform-role-routes.js';
export { createAuthzRoleRouter } from './http/role-routes.js';
