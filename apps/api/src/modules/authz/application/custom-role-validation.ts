import { ForbiddenError, ValidationError } from '../../../shared/errors.js';
import type { UserId } from '../../authn/index.js';
import {
  isPermissionEligibleForCustomRole,
  PERMISSION_CATALOG_BY_KEY,
} from '../domain/permission-catalog.js';
import type {
  AuthzRepositoryPort,
  OfficeId,
  TenantId,
  TenantScopeMembershipLookupPort,
} from '../domain/policy.js';

/**
 * The limits no actor can lift: a custom role holds only active, non-owner-only keys of its own
 * scope. Returns the keys de-duplicated and sorted.
 */
export function resolveEligibleCustomRolePermissions(
  requestedPermissions: readonly string[],
  roleScopeType: 'tenant' | 'office',
): readonly string[] {
  const uniquePermissions = [...new Set(requestedPermissions)].sort();

  for (const permission of uniquePermissions) {
    const entry = PERMISSION_CATALOG_BY_KEY.get(permission);
    if (!entry) {
      throw new ValidationError(`Unknown permission key: ${permission}`);
    }
    if (!entry.isActive) {
      throw new ForbiddenError(
        'PERMISSION_INACTIVE',
        `Permission '${permission}' is currently disabled and cannot be granted`,
      );
    }
    if (entry.ownerOnly) {
      throw new ForbiddenError(
        'PERMISSION_OWNER_ONLY',
        `Permission '${permission}' is owner-only and cannot be granted to a custom role`,
      );
    }
    if (!isPermissionEligibleForCustomRole(permission, roleScopeType)) {
      throw new ForbiddenError(
        'PERMISSION_SCOPE_INELIGIBLE',
        `Permission '${permission}' is not eligible for ${roleScopeType}-scoped custom roles`,
      );
    }
  }

  return uniquePermissions;
}

export async function validateAndResolveCustomRolePermissions(input: {
  readonly requestedPermissions: readonly string[];
  readonly roleScopeType: 'tenant' | 'office';
  readonly actorUserId: UserId | null;
  readonly actorMembershipId?: string | null;
  readonly actorRoleKey: string;
  readonly tenantId: TenantId;
  readonly officeId?: OfficeId;
  readonly authzRepo: AuthzRepositoryPort;
  readonly membershipLookup: TenantScopeMembershipLookupPort;
}): Promise<readonly string[]> {
  const uniquePermissions = resolveEligibleCustomRolePermissions(
    input.requestedPermissions,
    input.roleScopeType,
  );

  // Owner holds root authority within their own scope only; other roles are bounded by
  // their active permissions in that same scope to prevent privilege escalation.
  if (input.roleScopeType === 'tenant') {
    if (input.actorRoleKey === 'tenant_owner') {
      return uniquePermissions;
    }
    const membership = input.actorMembershipId
      ? await input.membershipLookup.findActiveTenantMembershipById(
          input.actorMembershipId,
          input.tenantId,
        )
      : input.actorUserId
        ? await input.membershipLookup.findActiveTenantMembership(input.actorUserId, input.tenantId)
        : null;
    const actorRoleIds = [
      ...(membership?.roleId ? [membership.roleId] : []),
      ...(membership?.additionalRoleIds ?? []),
    ];
    const rolesById = await input.authzRepo.findRolesWithPermissionsByIds(actorRoleIds);
    if (actorRoleIds.some((id) => rolesById.get(id)?.key === 'tenant_owner')) {
      return uniquePermissions;
    }
    const actorPermissions = new Set<string>();
    for (const id of actorRoleIds) {
      for (const perm of rolesById.get(id)?.permissions ?? []) {
        actorPermissions.add(perm);
      }
    }
    for (const permission of uniquePermissions) {
      if (!actorPermissions.has(permission)) {
        throw new ForbiddenError(
          'DELEGATION_LIMIT_EXCEEDED',
          `Cannot grant permission '${permission}' because your role does not hold it`,
        );
      }
    }
    return uniquePermissions;
  }

  if (input.actorRoleKey === 'office_owner') {
    return uniquePermissions;
  }
  const officeAccess = input.officeId
    ? input.actorMembershipId
      ? await input.membershipLookup.findActiveOfficeAccessByMembership(
          input.actorMembershipId,
          input.tenantId,
          input.officeId,
        )
      : input.actorUserId
        ? await input.membershipLookup.findActiveOfficeAccess(
            input.actorUserId,
            input.tenantId,
            input.officeId,
          )
        : null
    : null;
  const actorRoleIds = [
    ...(officeAccess?.officeRoleId ? [officeAccess.officeRoleId] : []),
    ...(officeAccess?.officeAdditionalRoleIds ?? []),
  ];
  const rolesById = await input.authzRepo.findRolesWithPermissionsByIds(actorRoleIds);
  if (actorRoleIds.some((id) => rolesById.get(id)?.key === 'office_owner')) {
    return uniquePermissions;
  }
  const actorPermissions = new Set<string>();
  for (const id of actorRoleIds) {
    for (const perm of rolesById.get(id)?.permissions ?? []) {
      actorPermissions.add(perm);
    }
  }
  for (const permission of uniquePermissions) {
    if (!actorPermissions.has(permission)) {
      throw new ForbiddenError(
        'DELEGATION_LIMIT_EXCEEDED',
        `Cannot grant permission '${permission}' because your role does not hold it`,
      );
    }
  }

  return uniquePermissions;
}
