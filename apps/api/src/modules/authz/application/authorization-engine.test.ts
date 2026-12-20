import { describe, expect, it } from 'vitest';
import { ForbiddenError } from '../../../shared/errors.js';
import { type AuthenticatedIdentity, asSessionId, asUserId } from '../../authn/index.js';
import {
  isPermissionEligibleForCustomRole,
  PERMISSION_CATALOG,
} from '../domain/permission-catalog.js';
import {
  type AuthzRepositoryPort,
  asOfficeId,
  asTenantId,
  PERMISSIONS,
  type PlatformAssignmentRecord,
  type PlatformSecuritySettingsRecord,
  type TenantScopeMembershipLookupPort,
} from '../domain/policy.js';
import { AuthorizationEngine } from './authorization-engine.js';

function makeIdentity(overrides: Partial<AuthenticatedIdentity> = {}): AuthenticatedIdentity {
  return {
    userId: asUserId('019535d9-3df7-79fb-b466-fa907fa17f9e'),
    sessionId: asSessionId('019535d9-3df7-79fb-b466-fa907fa17f9f'),
    email: 'actor@qrew.test',
    name: 'Actor',
    emailVerified: true,
    mfaEnabled: false,
    ...overrides,
  };
}

function createFakeAuthzRepo(
  platformAssignment: PlatformAssignmentRecord | null = null,
  securitySettings: PlatformSecuritySettingsRecord | null = null,
): AuthzRepositoryPort {
  return {
    async findRoleWithPermissions(roleId) {
      if (roleId === 'role-owner') {
        return {
          key: 'tenant_owner',
          permissions: [
            PERMISSIONS.TENANT_READ,
            PERMISSIONS.OFFICE_CREATE,
            PERMISSIONS.OFFICE_READ,
          ],
        };
      }
      if (roleId === 'role-office-manager') {
        return {
          key: 'office_manager',
          permissions: [PERMISSIONS.OFFICE_PROFILE_READ, PERMISSIONS.OFFICE_PROFILE_UPDATE],
        };
      }
      if (roleId === 'role-minimal') {
        return {
          key: 'minimal',
          permissions: [PERMISSIONS.TENANT_READ],
        };
      }
      if (roleId === 'role-extra-tenant') {
        return {
          key: 'ops-coordinator',
          permissions: [PERMISSIONS.TENANT_MEMBER_READ, PERMISSIONS.OFFICE_READ],
        };
      }
      if (roleId === 'role-extra-office') {
        return {
          key: 'dhaka-auditor',
          permissions: [PERMISSIONS.OFFICE_ROLE_READ, PERMISSIONS.OFFICE_CUSTOM_FIELD_READ],
        };
      }
      if (roleId === 'role-office-role-writer') {
        return {
          key: 'office-role-writer',
          permissions: [PERMISSIONS.OFFICE_ROLE_READ, PERMISSIONS.OFFICE_ROLE_CREATE],
        };
      }
      if (roleId === 'role-office-settings-admin') {
        return {
          key: 'office-settings-admin',
          permissions: [PERMISSIONS.OFFICE_SETTINGS_UPDATE],
        };
      }
      return null;
    },
    async findRolesWithPermissionsByIds(roleIds) {
      const result = new Map<
        string,
        { readonly key: string; readonly permissions: readonly string[] }
      >();
      for (const id of roleIds) {
        const found = await this.findRoleWithPermissions(id);
        if (found) result.set(id, found);
      }
      return result;
    },
    async findRoleKeysByIds() {
      return new Map();
    },
    async findRoleById() {
      return null;
    },
    async findRoleByScopeKey() {
      return null;
    },
    async listRolesForTenant() {
      return [];
    },
    async listRolesForOffice() {
      return [];
    },
    async insertCustomRole() {
      throw new Error('Not used in unit test');
    },
    async updateCustomRole() {
      throw new Error('Not used in unit test');
    },
    async deleteCustomRole() {
      throw new Error('Not used in unit test');
    },
    async listPermissionCatalog() {
      return [];
    },
    async listAuditLogs() {
      return [];
    },
    async ensureSystemRolesSeeded() {
      return {
        tenant_owner: 'role-owner',
        tenant_admin: 'role-admin',
        office_manager: 'role-office-manager',
        office_member: 'role-office-member',
      };
    },
    async findActivePlatformAssignment() {
      return platformAssignment;
    },
    async findPlatformAssignmentByUserId() {
      return platformAssignment;
    },
    async findPlatformAssignmentById() {
      return platformAssignment;
    },
    async findActiveSuperAdmin() {
      return platformAssignment;
    },
    async listPlatformAssignments() {
      return platformAssignment ? [platformAssignment] : [];
    },
    async insertPlatformAssignment() {
      throw new Error('Not used in unit test');
    },
    async updatePlatformAssignmentStatus() {
      throw new Error('Not used in unit test');
    },
    async findPlatformSecuritySettings() {
      return securitySettings;
    },
    async upsertPlatformSecuritySettings() {
      throw new Error('Not used in unit test');
    },
  };
}

function makeFakeMembershipLookup(
  overrides: Partial<TenantScopeMembershipLookupPort> = {},
): TenantScopeMembershipLookupPort {
  return {
    async hasAnyTenantMembership() {
      return false;
    },
    async findActiveTenantMembership() {
      return null;
    },
    async findActiveTenantMembershipById() {
      return null;
    },
    async findActiveOfficeAccess() {
      return null;
    },
    async findActiveOfficeAccessByMembership() {
      return null;
    },
    async listUserScopeBindings() {
      return [];
    },
    ...overrides,
  };
}

describe('AuthorizationEngine', () => {
  const tenantId = asTenantId('019535d9-3df7-79fb-b466-fa907fa17001');
  const otherTenantId = asTenantId('019535d9-3df7-79fb-b466-fa907fa17099');
  const officeId = asOfficeId('019535d9-3df7-79fb-b466-fa907fa17002');

  it('rejects unverified email identities across all scopes', async () => {
    const engine = new AuthorizationEngine(
      createFakeAuthzRepo(),
      makeFakeMembershipLookup({
        async hasAnyTenantMembership() {
          return true;
        },
        async findActiveTenantMembership() {
          return { membershipId: 'm1', roleId: 'role-owner' };
        },
      }),
    );

    await expect(
      engine.authorize({
        identity: makeIdentity({ emailVerified: false }),
        scope: { kind: 'tenant', tenantId },
        permission: PERMISSIONS.TENANT_READ,
      }),
    ).rejects.toMatchObject({ code: 'EMAIL_NOT_VERIFIED', statusCode: 403 });
  });

  it('enforces MFA for platform-scope operations even when user holds super_admin assignment', async () => {
    const engine = new AuthorizationEngine(
      createFakeAuthzRepo({
        id: 'pa-1',
        userId: asUserId('019535d9-3df7-79fb-b466-fa907fa17f9e'),
        roleKey: 'super_admin',
        status: 'active',
        createdAt: new Date(),
      }),
      makeFakeMembershipLookup(),
    );

    await expect(
      engine.authorize({
        identity: makeIdentity({ mfaEnabled: false }),
        scope: { kind: 'platform' },
        permission: PERMISSIONS.PLATFORM_READ,
      }),
    ).rejects.toMatchObject({ code: 'PLATFORM_MFA_REQUIRED', statusCode: 403 });

    const decision = await engine.authorize({
      identity: makeIdentity({ mfaEnabled: true }),
      scope: { kind: 'platform' },
      permission: PERMISSIONS.PLATFORM_MEMBER_ADD,
    });

    expect(decision.roleKey).toBe('super_admin');
    expect(decision.scope.kind).toBe('platform');
  });

  it('resolves admin vs user access context and blocks active admins from tenant/office scopes', async () => {
    const adminEngine = new AuthorizationEngine(
      createFakeAuthzRepo({
        id: 'pa-1',
        userId: asUserId('019535d9-3df7-79fb-b466-fa907fa17f9e'),
        roleKey: 'super_admin',
        status: 'active',
        createdAt: new Date(),
      }),
      makeFakeMembershipLookup({
        async findActiveTenantMembership() {
          return { membershipId: 'm1', roleId: 'role-owner' };
        },
      }),
    );

    const adminCtx = await adminEngine.resolveAccessContext(makeIdentity({ mfaEnabled: false }));
    expect(adminCtx).toEqual({
      principalType: 'admin',
      platformRoleKey: 'super_admin',
      requirePlatformMfa: true,
      mfaRequired: true,
      entryScope: 'platform',
      defaultTenantId: null,
      defaultOfficeId: null,
      defaultRedirectPath: '/admin',
    });

    await expect(adminEngine.assertCustomerPrincipal(makeIdentity())).rejects.toMatchObject({
      code: 'PLATFORM_ADMIN_CUSTOMER_ACCESS_DENIED',
      statusCode: 403,
    });

    await expect(
      adminEngine.authorize({
        identity: makeIdentity({ mfaEnabled: true }),
        scope: { kind: 'tenant', tenantId },
        permission: PERMISSIONS.TENANT_READ,
      }),
    ).rejects.toMatchObject({
      code: 'PLATFORM_ADMIN_CUSTOMER_ACCESS_DENIED',
      statusCode: 403,
    });

    const userEngine = new AuthorizationEngine(
      createFakeAuthzRepo(null),
      makeFakeMembershipLookup(),
    );
    expect(await userEngine.resolveAccessContext(makeIdentity())).toEqual({
      principalType: 'user',
      platformRoleKey: null,
      requirePlatformMfa: false,
      mfaRequired: false,
      entryScope: 'tenant',
      defaultTenantId: null,
      defaultOfficeId: null,
      defaultRedirectPath: '/dashboard',
    });

    // Dev default (defaultRequirePlatformMfa: false) skips MFA gate until explicitly enabled
    const devEngine = new AuthorizationEngine(
      createFakeAuthzRepo({
        id: 'pa-1',
        userId: asUserId('019535d9-3df7-79fb-b466-fa907fa17f9e'),
        roleKey: 'super_admin',
        status: 'active',
        createdAt: new Date(),
      }),
      makeFakeMembershipLookup(),
      { defaultRequirePlatformMfa: false },
    );

    const devCtx = await devEngine.resolveAccessContext(makeIdentity({ mfaEnabled: false }));
    expect(devCtx).toEqual({
      principalType: 'admin',
      platformRoleKey: 'super_admin',
      requirePlatformMfa: false,
      mfaRequired: false,
      entryScope: 'platform',
      defaultTenantId: null,
      defaultOfficeId: null,
      defaultRedirectPath: '/admin',
    });
    const devDecision = await devEngine.authorize({
      identity: makeIdentity({ mfaEnabled: false }),
      scope: { kind: 'platform' },
      permission: PERMISSIONS.PLATFORM_READ,
    });
    expect(devDecision.roleKey).toBe('super_admin');
  });

  it('grants office scope when office assignment grants permission even if tenant role lacks it', async () => {
    const membershipLookup = makeFakeMembershipLookup({
      async hasAnyTenantMembership() {
        return true;
      },
      async findActiveTenantMembership() {
        return { membershipId: 'm1', roleId: 'role-none' };
      },
      async findActiveOfficeAccess() {
        return {
          membershipId: 'm1',
          tenantRoleId: 'role-none',
          officeRoleId: 'role-office-manager',
        };
      },
      async listUserScopeBindings() {
        return [
          {
            tenantId,
            membershipId: 'm1',
            tenantRoleId: 'role-none',
            activeOfficeIds: [officeId],
          },
        ];
      },
    });

    const engine = new AuthorizationEngine(createFakeAuthzRepo(), membershipLookup);

    const decision = await engine.authorize({
      identity: makeIdentity(),
      scope: { kind: 'office', tenantId, officeId },
      permission: PERMISSIONS.OFFICE_PROFILE_UPDATE,
    });

    expect(decision.roleKey).toBe('office_manager');
    expect(decision.membershipId).toBe('m1');
  });

  it('denies cross-tenant or missing membership with ForbiddenError', async () => {
    const engine = new AuthorizationEngine(createFakeAuthzRepo(), makeFakeMembershipLookup());

    await expect(
      engine.authorize({
        identity: makeIdentity(),
        scope: { kind: 'tenant', tenantId },
        permission: PERMISSIONS.TENANT_READ,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('resolves tenant vs office entryScope cleanly based on tenant role authority vs office assignment', async () => {
    const tenantOwnerEngine = new AuthorizationEngine(
      createFakeAuthzRepo(null),
      makeFakeMembershipLookup({
        async hasAnyTenantMembership() {
          return true;
        },
        async findActiveTenantMembership() {
          return { membershipId: 'm1', roleId: 'role-owner' };
        },
        async findActiveOfficeAccess() {
          return { membershipId: 'm1', tenantRoleId: 'role-owner', officeRoleId: null };
        },
        async listUserScopeBindings() {
          return [
            {
              tenantId,
              membershipId: 'm1',
              tenantRoleId: 'role-owner',
              activeOfficeIds: [officeId],
            },
          ];
        },
      }),
    );
    expect(await tenantOwnerEngine.resolveAccessContext(makeIdentity())).toMatchObject({
      principalType: 'user',
      entryScope: 'tenant',
      defaultTenantId: tenantId,
      defaultOfficeId: null,
      defaultRedirectPath: '/dashboard',
    });

    const officeOnlyEngine = new AuthorizationEngine(
      createFakeAuthzRepo(null),
      makeFakeMembershipLookup({
        async hasAnyTenantMembership() {
          return true;
        },
        async findActiveTenantMembership() {
          return { membershipId: 'm2', roleId: 'role-minimal' };
        },
        async findActiveOfficeAccess() {
          return {
            membershipId: 'm2',
            tenantRoleId: 'role-minimal',
            officeRoleId: 'role-office-manager',
          };
        },
        async listUserScopeBindings() {
          return [
            {
              tenantId,
              membershipId: 'm2',
              tenantRoleId: 'role-minimal',
              activeOfficeIds: [officeId],
            },
          ];
        },
      }),
    );
    expect(await officeOnlyEngine.resolveAccessContext(makeIdentity())).toMatchObject({
      principalType: 'user',
      entryScope: 'office',
      defaultTenantId: tenantId,
      defaultOfficeId: officeId,
      defaultRedirectPath: `/dashboard/tenants/${tenantId}/offices/${officeId}`,
    });
  });

  it('authorizes tenant_member actors inside their pinned tenant and blocks platform or cross-tenant access', async () => {
    const engine = new AuthorizationEngine(
      createFakeAuthzRepo(null),
      makeFakeMembershipLookup({
        async findActiveTenantMembershipById(membershipId, targetTenantId) {
          if (membershipId === 'm-local-1' && targetTenantId === tenantId) {
            return { membershipId: 'm-local-1', roleId: 'role-minimal' };
          }
          return null;
        },
        async findActiveOfficeAccessByMembership(membershipId, targetTenantId, targetOfficeId) {
          if (
            membershipId === 'm-local-1' &&
            targetTenantId === tenantId &&
            targetOfficeId === officeId
          ) {
            return {
              membershipId: 'm-local-1',
              tenantRoleId: 'role-minimal',
              officeRoleId: 'role-office-manager',
            };
          }
          return null;
        },
      }),
    );

    const memberActor = {
      kind: 'tenant_member' as const,
      member: {
        membershipId: 'm-local-1',
        tenantId,
        email: 'local@dhaka.test',
        name: 'Local Member',
      },
    };

    const tenantDecision = await engine.authorize({
      actor: memberActor,
      scope: { kind: 'tenant', tenantId },
      permission: PERMISSIONS.TENANT_READ,
    });
    expect(tenantDecision).toMatchObject({
      actorKind: 'tenant_member',
      actorUserId: null,
      actorMembershipId: 'm-local-1',
      actorEmail: 'local@dhaka.test',
      roleKey: 'minimal',
    });

    const officeDecision = await engine.authorize({
      actor: memberActor,
      scope: { kind: 'office', tenantId, officeId },
      permission: PERMISSIONS.OFFICE_PROFILE_UPDATE,
    });
    expect(officeDecision.roleKey).toBe('office_manager');

    await expect(
      engine.authorize({
        actor: memberActor,
        scope: { kind: 'platform' },
        permission: PERMISSIONS.PLATFORM_READ,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      engine.authorize({
        actor: memberActor,
        scope: { kind: 'tenant', tenantId: otherTenantId },
        permission: PERMISSIONS.TENANT_READ,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('evaluates union of permissions across primary and additional custom roles at tenant and office scopes', async () => {
    const tenantId = asTenantId('019535d9-3df7-79fb-b466-fa907fa17f10');
    const officeId = asOfficeId('019535d9-3df7-79fb-b466-fa907fa17f20');

    const engine = new AuthorizationEngine(
      createFakeAuthzRepo(),
      makeFakeMembershipLookup({
        async findActiveTenantMembershipById() {
          return {
            membershipId: 'm-extra-1',
            roleId: 'role-minimal',
            additionalRoleIds: ['role-extra-tenant'],
          };
        },
        async findActiveOfficeAccessByMembership() {
          return {
            membershipId: 'm-extra-1',
            tenantRoleId: 'role-minimal',
            tenantAdditionalRoleIds: ['role-extra-tenant'],
            officeRoleId: 'role-office-manager',
            officeAdditionalRoleIds: ['role-extra-office'],
          };
        },
      }),
    );

    const memberActor = {
      kind: 'tenant_member' as const,
      member: {
        membershipId: 'm-extra-1',
        tenantId,
        email: 'multi@dhaka.test',
        name: 'Multi Role Member',
      },
    };

    const tenantDecision = await engine.authorize({
      actor: memberActor,
      scope: { kind: 'tenant', tenantId },
      permission: PERMISSIONS.TENANT_MEMBER_READ,
    });
    expect(tenantDecision.roleKey).toBe('ops-coordinator');

    const officeDecision = await engine.authorize({
      actor: memberActor,
      scope: { kind: 'office', tenantId, officeId },
      permission: PERMISSIONS.OFFICE_ROLE_READ,
    });
    expect(officeDecision.roleKey).toBe('dhaka-auditor');
  });

  it('enforces custom role permission catalog scope rules and legacy hold', () => {
    expect(PERMISSION_CATALOG.length).toBeGreaterThanOrEqual(295);
    expect(isPermissionEligibleForCustomRole('platform.legacy.crud', 'tenant')).toBe(false);
    expect(isPermissionEligibleForCustomRole('platform.setting.update', 'tenant')).toBe(false);
    expect(isPermissionEligibleForCustomRole('tenant.owner.transfer', 'tenant')).toBe(false);
    expect(isPermissionEligibleForCustomRole('tenant.member.invite', 'tenant')).toBe(true);
    expect(isPermissionEligibleForCustomRole('tenant.member.invite', 'office')).toBe(false);
    expect(isPermissionEligibleForCustomRole('office.crm.contact.read', 'office')).toBe(true);
    expect(isPermissionEligibleForCustomRole('shared.audit.event.read', 'office')).toBe(true);
  });

  it('enforces office_config module and officeAdminRoleManagement for Office Config permissions without masking role refusals', async () => {
    const tenantId = asTenantId('019535d9-3df7-79fb-b466-fa907fa17f10');
    const officeId = asOfficeId('019535d9-3df7-79fb-b466-fa907fa17f20');
    let officeConfigEnabled = false;
    let officeAdminRoleManagement = false;
    let includeSettingsUpdate = false;

    const engine = new AuthorizationEngine(
      createFakeAuthzRepo(),
      makeFakeMembershipLookup({
        async findActiveOfficeAccessByMembership() {
          return {
            membershipId: 'm-office-config',
            tenantRoleId: 'role-minimal',
            officeRoleId: 'role-extra-office',
            officeAdditionalRoleIds: includeSettingsUpdate
              ? ['role-office-role-writer', 'role-office-settings-admin']
              : ['role-office-role-writer'],
          };
        },
      }),
      {
        officeModuleLookup: {
          async listEnabledModulesByTenant() {
            return new Map();
          },
          async isModuleEnabled() {
            return officeConfigEnabled;
          },
          async isOfficeAdminRoleManagementEnabled() {
            return officeAdminRoleManagement;
          },
          async listOfficeAdminRoleManagementByTenant() {
            return new Map();
          },
        },
      },
    );

    const memberActor = {
      kind: 'tenant_member' as const,
      member: {
        membershipId: 'm-office-config',
        tenantId,
        email: 'manager@dhaka.test',
        name: 'Office Manager',
      },
    };

    // Role lacks permission -> 403 FORBIDDEN even when office_config is disabled
    await expect(
      engine.authorize({
        actor: memberActor,
        scope: { kind: 'office', tenantId, officeId },
        permission: PERMISSIONS.OFFICE_ROLE_DELETE,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // OFFICE_ROLE_READ is not gated by office_config (#92)
    const readDecision = await engine.authorize({
      actor: memberActor,
      scope: { kind: 'office', tenantId, officeId },
      permission: PERMISSIONS.OFFICE_ROLE_READ,
    });
    expect(readDecision.verifiedPermission).toBe(PERMISSIONS.OFFICE_ROLE_READ);

    // Gated permission without office_config -> 403 MODULE_DISABLED
    await expect(
      engine.authorize({
        actor: memberActor,
        scope: { kind: 'office', tenantId, officeId },
        permission: PERMISSIONS.OFFICE_CUSTOM_FIELD_READ,
      }),
    ).rejects.toMatchObject({ code: 'MODULE_DISABLED' });
    await expect(
      engine.authorize({
        actor: memberActor,
        scope: { kind: 'office', tenantId, officeId },
        permission: PERMISSIONS.OFFICE_ROLE_CREATE,
      }),
    ).rejects.toMatchObject({ code: 'MODULE_DISABLED' });

    // With office_config enabled, flag off & no office.settings.update -> 403 ROLE_MANAGEMENT_DISABLED
    officeConfigEnabled = true;
    await expect(
      engine.authorize({
        actor: memberActor,
        scope: { kind: 'office', tenantId, officeId },
        permission: PERMISSIONS.OFFICE_ROLE_CREATE,
      }),
    ).rejects.toMatchObject({ code: 'ROLE_MANAGEMENT_DISABLED' });

    // With office.settings.update held -> allowed even with flag off
    includeSettingsUpdate = true;
    const settingsDecision = await engine.authorize({
      actor: memberActor,
      scope: { kind: 'office', tenantId, officeId },
      permission: PERMISSIONS.OFFICE_ROLE_CREATE,
    });
    expect(settingsDecision.verifiedPermission).toBe(PERMISSIONS.OFFICE_ROLE_CREATE);

    // Without office.settings.update, enabling officeAdminRoleManagement allows role writes
    includeSettingsUpdate = false;
    officeAdminRoleManagement = true;
    const flagDecision = await engine.authorize({
      actor: memberActor,
      scope: { kind: 'office', tenantId, officeId },
      permission: PERMISSIONS.OFFICE_ROLE_CREATE,
    });
    expect(flagDecision.verifiedPermission).toBe(PERMISSIONS.OFFICE_ROLE_CREATE);
  });
});
