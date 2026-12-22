import { ForbiddenError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { UserId } from '../../authn/index.js';
import type {
  AuthzRepositoryPort,
  OfficeId,
  RoleWithPermissionsRecord,
  TenantId,
  TenantScopeMembershipLookupPort,
} from '../../authz/index.js';

export async function resolveEligibleTenantRole(input: {
  readonly authzRepo: AuthzRepositoryPort;
  readonly tenantId: TenantId;
  readonly roleId: string;
  readonly tx?: TransactionContext;
}): Promise<RoleWithPermissionsRecord> {
  const role = await input.authzRepo.findRoleById(input.roleId, input.tx);
  if (!role || (role.tenantId !== null && role.tenantId !== input.tenantId)) {
    throw new NotFoundError('ROLE_NOT_FOUND', 'Role not found in this tenant');
  }
  if (role.scopeType !== 'tenant') {
    throw new ValidationError('Selected role is not a tenant-scoped role');
  }
  return role;
}

export async function resolveEligibleOfficeRole(input: {
  readonly authzRepo: AuthzRepositoryPort;
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
  readonly roleId: string;
  readonly tx?: TransactionContext;
}): Promise<RoleWithPermissionsRecord> {
  const role = await input.authzRepo.findRoleById(input.roleId, input.tx);
  if (!role || (role.tenantId !== null && role.tenantId !== input.tenantId)) {
    throw new NotFoundError('ROLE_NOT_FOUND', 'Role not found in this tenant');
  }
  if (role.scopeType !== 'office') {
    throw new ValidationError('Selected role is not an office-scoped role');
  }
  if (role.officeId !== null && role.officeId !== input.officeId) {
    throw new ForbiddenError(
      'CROSS_OFFICE_ROLE_DENIED',
      'Office-specific role does not belong to the target office',
    );
  }
  return role;
}

export function assertNotBuiltInOwnerRole(
  role: Pick<RoleWithPermissionsRecord, 'key' | 'isSystem'>,
): void {
  if (role.isSystem && (role.key === 'office_owner' || role.key === 'tenant_owner')) {
    throw new ForbiddenError(
      'OWNER_ROLE_ASSIGNMENT_FORBIDDEN',
      `Cannot assign built-in owner role '${role.key}' through this route; use dedicated ownership routes`,
    );
  }
}

/**
 * Ensures an office-scoped actor cannot assign or attach an office role carrying permissions
 * that exceed the actor's own active tenant + office permissions (including attached custom roles).
 */
export async function assertActorCanDelegateOfficeRole(input: {
  readonly authzRepo: AuthzRepositoryPort;
  readonly membershipLookup: TenantScopeMembershipLookupPort;
  readonly actorUserId: UserId | null;
  readonly actorMembershipId?: string | null;
  readonly actorRoleKey: string;
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
  readonly targetRole: RoleWithPermissionsRecord;
  readonly tx?: TransactionContext;
}): Promise<void> {
  if (input.actorRoleKey === 'office_owner') {
    return;
  }

  const officeAccess = input.actorMembershipId
    ? await input.membershipLookup.findActiveOfficeAccessByMembership(
        input.actorMembershipId,
        input.tenantId,
        input.officeId,
        input.tx,
      )
    : input.actorUserId
      ? await input.membershipLookup.findActiveOfficeAccess(
          input.actorUserId,
          input.tenantId,
          input.officeId,
          input.tx,
        )
      : null;
  if (!officeAccess) {
    throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this office');
  }

  const roleIds = [
    ...(officeAccess.officeRoleId ? [officeAccess.officeRoleId] : []),
    ...(officeAccess.officeAdditionalRoleIds ?? []),
  ];
  const rolesById = await input.authzRepo.findRolesWithPermissionsByIds(roleIds, input.tx);
  if (
    officeAccess.officeRoleId &&
    rolesById.get(officeAccess.officeRoleId)?.key === 'office_owner'
  ) {
    return;
  }

  const actorPermissions = new Set<string>();
  for (const id of roleIds) {
    for (const permission of rolesById.get(id)?.permissions ?? []) {
      actorPermissions.add(permission);
    }
  }

  for (const permission of input.targetRole.permissions) {
    if (!actorPermissions.has(permission)) {
      throw new ForbiddenError(
        'DELEGATION_LIMIT_EXCEEDED',
        `Cannot assign role '${input.targetRole.key}' because it grants permission '${permission}' which your role does not hold`,
      );
    }
  }
}

/**
 * Ensures non-owner actors cannot attach a tenant custom role that grants permissions
 * exceeding the actor's active tenant permissions.
 */
export async function assertActorCanDelegateTenantRole(input: {
  readonly authzRepo: AuthzRepositoryPort;
  readonly membershipLookup: TenantScopeMembershipLookupPort;
  readonly actorUserId: UserId | null;
  readonly actorMembershipId?: string | null;
  readonly actorRoleKey: string;
  readonly tenantId: TenantId;
  readonly targetRole: RoleWithPermissionsRecord;
  readonly tx?: TransactionContext;
}): Promise<void> {
  if (input.actorRoleKey === 'tenant_owner') {
    return;
  }

  const membership = input.actorMembershipId
    ? await input.membershipLookup.findActiveTenantMembershipById(
        input.actorMembershipId,
        input.tenantId,
        input.tx,
      )
    : input.actorUserId
      ? await input.membershipLookup.findActiveTenantMembership(
          input.actorUserId,
          input.tenantId,
          input.tx,
        )
      : null;
  if (!membership) {
    throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this tenant');
  }

  const roleIds = [
    ...(membership.roleId ? [membership.roleId] : []),
    ...(membership.additionalRoleIds ?? []),
  ];
  const rolesById = await input.authzRepo.findRolesWithPermissionsByIds(roleIds, input.tx);
  if (membership.roleId && rolesById.get(membership.roleId)?.key === 'tenant_owner') {
    return;
  }

  const actorPermissions = new Set<string>();
  for (const id of roleIds) {
    for (const permission of rolesById.get(id)?.permissions ?? []) {
      actorPermissions.add(permission);
    }
  }

  for (const permission of input.targetRole.permissions) {
    if (!actorPermissions.has(permission)) {
      throw new ForbiddenError(
        'DELEGATION_LIMIT_EXCEEDED',
        `Cannot assign role '${input.targetRole.key}' because it grants permission '${permission}' which your role does not hold`,
      );
    }
  }
}

/**
 * Runs the office delegation check over every role that reactivating an assignment would give back.
 */
export async function assertActorCanRestoreOfficeRoles(
  input: Omit<Parameters<typeof assertActorCanDelegateOfficeRole>[0], 'targetRole'> & {
    readonly roleIds: readonly string[];
  },
): Promise<void> {
  const { roleIds, ...actor } = input;
  for (const roleId of roleIds) {
    const targetRole = await input.authzRepo.findRoleById(roleId, input.tx);
    if (targetRole) {
      await assertActorCanDelegateOfficeRole({ ...actor, targetRole });
    }
  }
}
