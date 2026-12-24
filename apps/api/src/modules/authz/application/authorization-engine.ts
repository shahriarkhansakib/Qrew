import { ForbiddenError } from '../../../shared/errors.js';
import { cachedPerRequest } from '../../../shared/request-cache.js';
import type { AuthenticatedIdentity, UserId } from '../../authn/index.js';
import { withheldByOwnMoneyOnly } from '../domain/own-money-only.js';
import { PERMISSION_CATALOG_BY_KEY } from '../domain/permission-catalog.js';
import { moduleOfPermission } from '../domain/permission-modules.js';
import {
  type AccessContext,
  type ActorPrincipal,
  type AuthorizationDecision,
  type AuthorizationEnginePort,
  type AuthzRepositoryPort,
  type OfficeId,
  type OfficeModuleLookupPort,
  PERMISSIONS,
  type Permission,
  PLATFORM_ROLE_PERMISSIONS,
  type ResourceScope,
  type TenantId,
  type TenantScopeMembershipLookupPort,
} from '../domain/policy.js';

function hasTenantLevelWorkspaceAccess(permissions: readonly string[]): boolean {
  for (const permission of permissions) {
    if (permission === PERMISSIONS.TENANT_READ) {
      continue;
    }
    if (
      permission === PERMISSIONS.SHARED_AUDIT_READ ||
      permission === 'shared.audit.event.export'
    ) {
      return true;
    }
    const entry = PERMISSION_CATALOG_BY_KEY.get(permission);
    if (entry?.scopeType === 'tenant') {
      return true;
    }
  }
  return false;
}

export interface AuthorizationEngineOptions {
  readonly defaultRequirePlatformMfa?: boolean;
  readonly officeModuleLookup?: OfficeModuleLookupPort;
}

export class AuthorizationEngine implements AuthorizationEnginePort {
  private readonly defaultRequirePlatformMfa: boolean;
  private readonly officeModuleLookup?: OfficeModuleLookupPort;

  constructor(
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly membershipLookup: TenantScopeMembershipLookupPort,
    options: AuthorizationEngineOptions = {},
  ) {
    this.defaultRequirePlatformMfa = options.defaultRequirePlatformMfa ?? true;
    this.officeModuleLookup = options.officeModuleLookup;
  }

  async isModuleUsable(
    office: { readonly tenantId: TenantId; readonly officeId: OfficeId },
    moduleKey: string,
  ): Promise<boolean> {
    const lookup = this.officeModuleLookup;
    if (!lookup) {
      return true;
    }
    const usable = await cachedPerRequest(
      `usable-modules:${office.tenantId}:${office.officeId}`,
      () => lookup.listUsableModules(office),
    );
    return usable.includes(moduleKey);
  }

  async assertModuleUsable(
    office: { readonly tenantId: TenantId; readonly officeId: OfficeId },
    moduleKey: string,
  ): Promise<void> {
    if (!(await this.isModuleUsable(office, moduleKey))) {
      throw new ForbiddenError(
        'MODULE_DISABLED',
        `The ${moduleKey} module is not enabled for this office`,
      );
    }
  }

  private async assertPermissionModuleUsable(
    office: { readonly tenantId: TenantId; readonly officeId: OfficeId },
    permission: Permission,
  ): Promise<void> {
    const moduleKey = moduleOfPermission(permission);
    if (moduleKey) {
      await this.assertModuleUsable(office, moduleKey);
    }
  }

  async isPlatformMfaRequired(): Promise<boolean> {
    const settings = await this.authzRepo.findPlatformSecuritySettings();
    return settings?.requirePlatformMfa ?? this.defaultRequirePlatformMfa;
  }

  async resolveAccessContext(identity: AuthenticatedIdentity): Promise<AccessContext> {
    const assignment = await this.authzRepo.findActivePlatformAssignment(identity.userId);
    if (assignment) {
      const requirePlatformMfa = await this.isPlatformMfaRequired();
      return {
        principalType: 'admin',
        platformRoleKey: assignment.roleKey,
        requirePlatformMfa,
        mfaRequired: requirePlatformMfa && !identity.mfaEnabled,
        entryScope: 'platform',
        defaultTenantId: null,
        defaultOfficeId: null,
        defaultRedirectPath: '/admin',
      };
    }

    const bindings = await this.membershipLookup.listUserScopeBindings(identity.userId);
    if (bindings.length === 0) {
      return {
        principalType: 'user',
        platformRoleKey: null,
        requirePlatformMfa: false,
        mfaRequired: false,
        entryScope: 'tenant',
        defaultTenantId: null,
        defaultOfficeId: null,
        defaultRedirectPath: '/dashboard',
      };
    }

    const roleIds = [
      ...new Set(
        bindings.flatMap((b) => [
          ...(b.tenantRoleId ? [b.tenantRoleId] : []),
          ...(b.tenantAdditionalRoleIds ?? []),
        ]),
      ),
    ];
    const rolesById = await this.authzRepo.findRolesWithPermissionsByIds(roleIds);

    const tenantLevelBinding = bindings.find((binding) => {
      const allRoleIds = [
        ...(binding.tenantRoleId ? [binding.tenantRoleId] : []),
        ...(binding.tenantAdditionalRoleIds ?? []),
      ];
      const combinedPerms = allRoleIds.flatMap((id) => rolesById.get(id)?.permissions ?? []);
      return hasTenantLevelWorkspaceAccess(combinedPerms);
    });
    if (tenantLevelBinding) {
      return {
        principalType: 'user',
        platformRoleKey: null,
        requirePlatformMfa: false,
        mfaRequired: false,
        entryScope: 'tenant',
        defaultTenantId: tenantLevelBinding.tenantId,
        defaultOfficeId: null,
        defaultRedirectPath: '/dashboard',
      };
    }

    const officeBinding = bindings.find((binding) => binding.activeOfficeIds.length > 0);
    const defaultOfficeId = officeBinding?.activeOfficeIds[0];
    if (officeBinding && defaultOfficeId) {
      return {
        principalType: 'user',
        platformRoleKey: null,
        requirePlatformMfa: false,
        mfaRequired: false,
        entryScope: 'office',
        defaultTenantId: officeBinding.tenantId,
        defaultOfficeId,
        defaultRedirectPath: `/dashboard/tenants/${officeBinding.tenantId}/offices/${defaultOfficeId}`,
      };
    }

    return {
      principalType: 'user',
      platformRoleKey: null,
      requirePlatformMfa: false,
      mfaRequired: false,
      entryScope: 'tenant',
      defaultTenantId: bindings[0]?.tenantId ?? null,
      defaultOfficeId: null,
      defaultRedirectPath: '/dashboard',
    };
  }

  private async findGrantingRole(
    roleIds: readonly string[],
    permission: Permission,
    office?: { readonly tenantId: TenantId; readonly officeId: OfficeId },
  ): Promise<{ readonly key: string; readonly permissions: readonly string[] } | null> {
    const orderedUniqueIds = [...new Set(roleIds)];
    if (orderedUniqueIds.length === 0) {
      return null;
    }

    const rolesMap = await this.authzRepo.findRolesWithPermissionsByIds(orderedUniqueIds);
    for (const roleId of orderedUniqueIds) {
      const role = rolesMap.get(roleId);
      if (!role?.permissions.includes(permission)) {
        continue;
      }
      const withheld =
        office &&
        withheldByOwnMoneyOnly(role.key, permission) &&
        (await this.isOwnMoneyOnly(office));
      if (!withheld) {
        return role;
      }
    }
    return null;
  }

  private async isOwnMoneyOnly(office: {
    readonly tenantId: TenantId;
    readonly officeId: OfficeId;
  }): Promise<boolean> {
    const lookup = this.officeModuleLookup;
    if (!lookup) {
      return false;
    }
    const offices = await cachedPerRequest(`own-money-only:${office.tenantId}`, () =>
      lookup.listOwnMoneyOnlyOffices(office.tenantId),
    );
    return offices.has(office.officeId);
  }

  async holdsAnyOfficePermission(
    decision: Parameters<AuthorizationEnginePort['holdsAnyOfficePermission']>[0],
    permissions: readonly Permission[],
  ): Promise<boolean> {
    const { actorMembershipId, scope } = decision;
    if (!actorMembershipId) {
      return false;
    }
    const access = await this.membershipLookup.findActiveOfficeAccessByMembership(
      actorMembershipId,
      scope.tenantId,
      scope.officeId,
    );
    if (!access) {
      return false;
    }
    const roleIds = [
      ...(access.officeRoleId ? [access.officeRoleId] : []),
      ...(access.officeAdditionalRoleIds ?? []),
    ];
    for (const permission of permissions) {
      if (await this.findGrantingRole(roleIds, permission, scope)) {
        return true;
      }
    }
    return false;
  }

  async assertCustomerPrincipal(identity: AuthenticatedIdentity): Promise<void> {
    const assignment = await this.authzRepo.findActivePlatformAssignment(identity.userId);
    if (assignment) {
      throw new ForbiddenError(
        'PLATFORM_ADMIN_CUSTOMER_ACCESS_DENIED',
        'Platform administrators cannot access customer tenant workspaces',
      );
    }
  }

  async authorize<TScope extends ResourceScope>(
    input:
      | {
          readonly identity: AuthenticatedIdentity;
          readonly actor?: never;
          readonly scope: TScope;
          readonly permission: Permission;
        }
      | {
          readonly actor: ActorPrincipal;
          readonly identity?: never;
          readonly scope: TScope;
          readonly permission: Permission;
        },
  ): Promise<AuthorizationDecision<TScope>> {
    const actor: ActorPrincipal = input.actor ?? {
      kind: 'universal_user',
      identity: input.identity,
    };
    const { scope, permission } = input;

    if (actor.kind === 'tenant_member') {
      const { member } = actor;
      if (scope.kind === 'platform') {
        throw new ForbiddenError(
          'FORBIDDEN',
          'Tenant-scoped members cannot access platform administration',
        );
      }
      if (member.tenantId !== scope.tenantId) {
        throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this tenant');
      }

      if (scope.kind === 'tenant') {
        const membership = await this.membershipLookup.findActiveTenantMembershipById(
          member.membershipId,
          scope.tenantId,
        );
        if (!membership) {
          throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this tenant');
        }
        const matchedRole = await this.findGrantingRole(
          [
            ...(membership.roleId ? [membership.roleId] : []),
            ...(membership.additionalRoleIds ?? []),
          ],
          permission,
        );
        if (!matchedRole) {
          throw new ForbiddenError('FORBIDDEN', 'Insufficient tenant permissions');
        }
        return {
          actorKind: 'tenant_member',
          actorUserId: member.userId as AuthorizationDecision<TScope>['actorUserId'],
          actorMembershipId: member.membershipId,
          actorEmail: member.email,
          actorName: member.name,
          scope,
          verifiedPermission: permission,
          roleKey: matchedRole.key,
          membershipId: membership.membershipId,
        };
      }

      const officeAccess = await this.membershipLookup.findActiveOfficeAccessByMembership(
        member.membershipId,
        scope.tenantId,
        scope.officeId,
      );
      if (!officeAccess) {
        throw new ForbiddenError('FORBIDDEN', 'You do not have access to this office');
      }

      const officeRoleIds = [
        ...(officeAccess.officeRoleId ? [officeAccess.officeRoleId] : []),
        ...(officeAccess.officeAdditionalRoleIds ?? []),
      ];
      const matchedOfficeRole = await this.findGrantingRole(officeRoleIds, permission, scope);
      if (matchedOfficeRole) {
        await this.assertPermissionModuleUsable(scope, permission);
        return {
          actorKind: 'tenant_member',
          actorUserId: member.userId as AuthorizationDecision<TScope>['actorUserId'],
          actorMembershipId: member.membershipId,
          actorEmail: member.email,
          actorName: member.name,
          scope,
          verifiedPermission: permission,
          roleKey: matchedOfficeRole.key,
          membershipId: officeAccess.membershipId,
        };
      }

      throw new ForbiddenError('FORBIDDEN', 'Insufficient office permissions');
    }

    const identity = actor.identity;

    if (!identity.emailVerified) {
      throw new ForbiddenError(
        'EMAIL_NOT_VERIFIED',
        'Verified email address is required for protected operations',
      );
    }

    if (scope.kind === 'platform') {
      const assignment = await this.authzRepo.findActivePlatformAssignment(identity.userId);
      if (!assignment) {
        throw new ForbiddenError('FORBIDDEN', 'Platform administrator access is required');
      }

      const granted = PLATFORM_ROLE_PERMISSIONS[assignment.roleKey];
      if (!granted.includes(permission)) {
        throw new ForbiddenError('FORBIDDEN', 'Insufficient platform permissions');
      }

      if ((await this.isPlatformMfaRequired()) && !identity.mfaEnabled) {
        throw new ForbiddenError(
          'PLATFORM_MFA_REQUIRED',
          'Multi-factor authentication must be enabled for platform administration',
        );
      }

      return {
        actorKind: 'universal_user',
        actorUserId: identity.userId as UserId,
        actorMembershipId: null,
        actorEmail: identity.email,
        actorName: identity.name,
        scope,
        verifiedPermission: permission,
        roleKey: assignment.roleKey,
        membershipId: null,
      };
    }

    await this.assertCustomerPrincipal(identity);

    if (scope.kind === 'tenant') {
      const membership = await this.membershipLookup.findActiveTenantMembership(
        identity.userId,
        scope.tenantId,
      );
      if (!membership) {
        throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this tenant');
      }

      const matchedRole = await this.findGrantingRole(
        [
          ...(membership.roleId ? [membership.roleId] : []),
          ...(membership.additionalRoleIds ?? []),
        ],
        permission,
      );
      if (!matchedRole) {
        throw new ForbiddenError('FORBIDDEN', 'Insufficient tenant permissions');
      }

      return {
        actorKind: 'universal_user',
        actorUserId: identity.userId as AuthorizationDecision<TScope>['actorUserId'],
        actorMembershipId: membership.membershipId,
        actorEmail: identity.email,
        actorName: identity.name,
        scope,
        verifiedPermission: permission,
        roleKey: matchedRole.key,
        membershipId: membership.membershipId,
      };
    }

    // Office scope: tenant membership AND office ownership (tenantId -> officeId) are verified live
    const officeAccess = await this.membershipLookup.findActiveOfficeAccess(
      identity.userId,
      scope.tenantId,
      scope.officeId,
    );
    if (!officeAccess) {
      throw new ForbiddenError('FORBIDDEN', 'You do not have access to this office');
    }

    const officeRoleIds = [
      ...(officeAccess.officeRoleId ? [officeAccess.officeRoleId] : []),
      ...(officeAccess.officeAdditionalRoleIds ?? []),
    ];
    const matchedOfficeRole = await this.findGrantingRole(officeRoleIds, permission, scope);
    if (matchedOfficeRole) {
      await this.assertPermissionModuleUsable(scope, permission);
      return {
        actorKind: 'universal_user',
        actorUserId: identity.userId as AuthorizationDecision<TScope>['actorUserId'],
        actorMembershipId: officeAccess.membershipId,
        actorEmail: identity.email,
        actorName: identity.name,
        scope,
        verifiedPermission: permission,
        roleKey: matchedOfficeRole.key,
        membershipId: officeAccess.membershipId,
      };
    }

    throw new ForbiddenError('FORBIDDEN', 'Insufficient office permissions');
  }
}
