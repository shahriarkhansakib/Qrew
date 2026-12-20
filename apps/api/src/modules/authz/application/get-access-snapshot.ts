import { ForbiddenError } from '../../../shared/errors.js';
import type { AuthenticatedIdentity } from '../../authn/index.js';
import { PERMISSION_CATALOG_VERSION } from '../domain/permission-catalog.js';
import {
  type AccessSnapshotLookupPort,
  type ActiveOfficeAccessRecord,
  type ActiveTenantMembershipRecord,
  type ActorPrincipal,
  type AuthorizationEnginePort,
  type AuthzRepositoryPort,
  OFFICE_CONFIG_GATED_PERMISSIONS,
  OFFICE_CONFIG_MODULE_KEY,
  OFFICE_ROLE_WRITE_PERMISSIONS,
  type OfficeId,
  type OfficeModuleLookupPort,
  PERMISSIONS,
  type Permission,
  PLATFORM_ROLE_PERMISSIONS,
  type TenantId,
} from '../domain/policy.js';

const SNAPSHOT_TTL_MS = 5 * 60 * 1000;

export type AccessSnapshotScope =
  | { type: 'platform' }
  | { type: 'tenant'; tenantId: TenantId }
  | { type: 'office'; tenantId: TenantId; officeId: OfficeId };

export interface AccessSnapshotGrant {
  scope: AccessSnapshotScope;
  permissions: string[];
}

export interface AccessSnapshot {
  catalogVersion: string;
  subject: { userId: string; email: string; name: string };
  grants: AccessSnapshotGrant[];
  entitlements: { tenantId: TenantId; officeId: OfficeId; modules: string[] }[];
  issuedAt: string;
  expiresAt: string;
}

/**
 * Flattens what an actor may do into one grant per scope. It reads the same
 * lookups and role ids as AuthorizationEngine.authorize, so the two agree.
 * The result is for UI only: every endpoint still authorizes on its own.
 */
export class GetAccessSnapshotUseCase {
  constructor(
    private readonly authzRepo: Pick<
      AuthzRepositoryPort,
      'findActivePlatformAssignment' | 'findRolesWithPermissionsByIds'
    >,
    private readonly lookup: AccessSnapshotLookupPort,
    private readonly authorizationEngine: Pick<AuthorizationEnginePort, 'isPlatformMfaRequired'>,
    private readonly officeModules: OfficeModuleLookupPort,
  ) {}

  /** Every scope of a universal user. */
  async forUniversalUser(identity: AuthenticatedIdentity): Promise<AccessSnapshot> {
    return this.toSnapshot(
      { userId: identity.userId, email: identity.email, name: identity.name },
      await this.universalGrants(identity),
    );
  }

  async findTenantId(tenantSlug: string): Promise<TenantId | null> {
    return (await this.lookup.findTenantBySlug(tenantSlug))?.id ?? null;
  }

  /** Only the scopes inside one tenant sub-platform. */
  async forTenant(actor: ActorPrincipal, tenantId: TenantId): Promise<AccessSnapshot> {
    if (actor.kind === 'universal_user') {
      const { identity } = actor;
      const grants = await this.universalGrants(identity, tenantId);
      return this.toSnapshot(
        { userId: identity.userId, email: identity.email, name: identity.name },
        grants,
      );
    }

    const { member } = actor;
    if (member.tenantId !== tenantId) {
      throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this tenant');
    }

    const grants = await this.tenantGrants(
      tenantId,
      () => this.lookup.findActiveTenantMembershipById(member.membershipId, tenantId),
      (officeId) =>
        this.lookup.findActiveOfficeAccessByMembership(member.membershipId, tenantId, officeId),
    );
    return this.toSnapshot(
      { userId: member.membershipId, email: member.email, name: member.name },
      grants,
    );
  }

  private async universalGrants(
    identity: AuthenticatedIdentity,
    onlyTenantId?: TenantId,
  ): Promise<AccessSnapshotGrant[]> {
    if (!identity.emailVerified) {
      return [];
    }

    const assignment = await this.authzRepo.findActivePlatformAssignment(identity.userId);
    if (assignment) {
      // Platform administrators never hold customer grants.
      const blockedByMfa =
        !identity.mfaEnabled && (await this.authorizationEngine.isPlatformMfaRequired());
      if (onlyTenantId || blockedByMfa) {
        return [];
      }
      return [
        {
          scope: { type: 'platform' },
          permissions: [...PLATFORM_ROLE_PERMISSIONS[assignment.roleKey]].sort(),
        },
      ];
    }

    const tenantIds = onlyTenantId
      ? [onlyTenantId]
      : (await this.lookup.listUserScopeBindings(identity.userId)).map((b) => b.tenantId);

    const grantsByTenant = await Promise.all(
      tenantIds.map((tenantId) =>
        this.tenantGrants(
          tenantId,
          () => this.lookup.findActiveTenantMembership(identity.userId, tenantId),
          (officeId) => this.lookup.findActiveOfficeAccess(identity.userId, tenantId, officeId),
        ),
      ),
    );
    return grantsByTenant.flat();
  }

  private async tenantGrants(
    tenantId: TenantId,
    findMembership: () => Promise<ActiveTenantMembershipRecord | null>,
    findOfficeAccess: (officeId: OfficeId) => Promise<ActiveOfficeAccessRecord | null>,
  ): Promise<AccessSnapshotGrant[]> {
    const membership = await findMembership();
    if (!membership) {
      return [];
    }

    const [offices, enabledByOffice, roleManagementByOffice] = await Promise.all([
      this.lookup.listOfficesByTenant(tenantId),
      this.officeModules.listEnabledModulesByTenant(tenantId),
      this.officeModules.listOfficeAdminRoleManagementByTenant(tenantId),
    ]);
    const officeGrants = await Promise.all(
      offices.map(async ({ id: officeId }) => {
        const access = await findOfficeAccess(officeId);
        if (!access) {
          return null;
        }
        const enabledModules = enabledByOffice.get(officeId) ?? [];
        const hasOfficeConfig = enabledModules.includes(OFFICE_CONFIG_MODULE_KEY);
        const hasOfficeAdminRoleManagement = roleManagementByOffice.get(officeId) ?? false;
        return this.toGrant(
          { type: 'office', tenantId, officeId },
          [
            access.tenantRoleId,
            ...(access.tenantAdditionalRoleIds ?? []),
            ...(access.officeRoleId ? [access.officeRoleId] : []),
            ...(access.officeAdditionalRoleIds ?? []),
          ],
          hasOfficeConfig,
          hasOfficeAdminRoleManagement,
        );
      }),
    );
    const tenantGrant = await this.toGrant({ type: 'tenant', tenantId }, [
      membership.roleId,
      ...(membership.additionalRoleIds ?? []),
    ]);

    return [tenantGrant, ...officeGrants].filter((grant) => grant !== null);
  }

  private async toGrant(
    scope: AccessSnapshotScope,
    roleIds: readonly string[],
    hasOfficeConfig = true,
    hasOfficeAdminRoleManagement = true,
  ): Promise<AccessSnapshotGrant | null> {
    const roles = await this.authzRepo.findRolesWithPermissionsByIds(roleIds);
    const rawPermissions = new Set([...roles.values()].flatMap((role) => role.permissions));
    const hasOfficeSettingsUpdate = rawPermissions.has(PERMISSIONS.OFFICE_SETTINGS_UPDATE);
    const permissions = [...rawPermissions]
      .filter((permission) => {
        if (scope.type !== 'office') {
          return true;
        }
        if (!hasOfficeConfig && OFFICE_CONFIG_GATED_PERMISSIONS.has(permission as Permission)) {
          return false;
        }
        if (
          !hasOfficeAdminRoleManagement &&
          !hasOfficeSettingsUpdate &&
          OFFICE_ROLE_WRITE_PERMISSIONS.has(permission as Permission)
        ) {
          return false;
        }
        return true;
      })
      .sort();
    return permissions.length > 0 ? { scope, permissions } : null;
  }

  /** One entry per office grant, listing the modules enabled there. */
  private async toEntitlements(
    grants: readonly AccessSnapshotGrant[],
  ): Promise<AccessSnapshot['entitlements']> {
    const offices = grants.flatMap(({ scope }) => (scope.type === 'office' ? [scope] : []));
    const modulesByTenant = new Map(
      await Promise.all(
        [...new Set(offices.map((office) => office.tenantId))].map(
          async (tenantId) =>
            [tenantId, await this.officeModules.listEnabledModulesByTenant(tenantId)] as const,
        ),
      ),
    );
    return offices.map(({ tenantId, officeId }) => ({
      tenantId,
      officeId,
      modules: [...(modulesByTenant.get(tenantId)?.get(officeId) ?? [])],
    }));
  }

  private async toSnapshot(
    subject: AccessSnapshot['subject'],
    grants: AccessSnapshotGrant[],
  ): Promise<AccessSnapshot> {
    const issuedAt = new Date();
    return {
      catalogVersion: PERMISSION_CATALOG_VERSION,
      subject,
      grants,
      entitlements: await this.toEntitlements(grants),
      issuedAt: issuedAt.toISOString(),
      expiresAt: new Date(issuedAt.getTime() + SNAPSHOT_TTL_MS).toISOString(),
    };
  }
}
