import { describe, expect, it } from 'vitest';
import { ForbiddenError } from '../../../shared/errors.js';
import { runWithRequestCache } from '../../../shared/request-cache.js';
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
  type Permission,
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
      if (roleId === 'role-office-owner') {
        return {
          key: 'office_owner',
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
        office_owner: 'role-office-owner',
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
          officeRoleId: 'role-office-owner',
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

    expect(decision.roleKey).toBe('office_owner');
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
          return null;
        },
        async listUserScopeBindings() {
          return [
            {
              tenantId,
              membershipId: 'm1',
              tenantRoleId: 'role-owner',
              activeOfficeIds: [],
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
            officeRoleId: 'role-office-owner',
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
              officeRoleId: 'role-office-owner',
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
        userId: null,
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
    expect(officeDecision.roleKey).toBe('office_owner');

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
            officeRoleId: 'role-office-owner',
            officeAdditionalRoleIds: ['role-extra-office'],
          };
        },
      }),
    );

    const memberActor = {
      kind: 'tenant_member' as const,
      member: {
        membershipId: 'm-extra-1',
        userId: null,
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
    expect(isPermissionEligibleForCustomRole('office.client.read', 'office')).toBe(true);
    expect(isPermissionEligibleForCustomRole('shared.audit.event.read', 'office')).toBe(true);
  });

  describe('a second key of the same actor', () => {
    const north = { kind: 'office', tenantId, officeId } as const;
    const south = {
      kind: 'office',
      tenantId,
      officeId: asOfficeId('019535d9-3df7-79fb-b466-fa907fa17003'),
    } as const;
    const WALLETS = [PERMISSIONS.OFFICE_WALLET_READ_ALL];
    const rolesById: Record<string, { key: string; permissions: readonly string[] }> = {
      staff: { key: 'staff', permissions: [PERMISSIONS.OFFICE_WALLET_READ] },
      manager: {
        key: 'manager',
        permissions: [
          PERMISSIONS.OFFICE_WALLET_READ_ALL,
          PERMISSIONS.OFFICE_EXPENSE_READ_ALL,
          PERMISSIONS.OFFICE_REQUISITION_READ_ALL,
        ],
      },
      owner: { key: 'office_owner', permissions: [PERMISSIONS.OFFICE_WALLET_READ_ALL] },
    };

    /** The actor holds `northRoles` in the north office and only `staff` in the south one. */
    function engineWith(northRoles: readonly string[], ownMoneyOnly = false) {
      const access = (id: string) => ({
        membershipId: 'm1',
        officeRoleId: 'staff',
        officeAdditionalRoleIds: id === officeId ? northRoles : [],
      });
      return new AuthorizationEngine(
        {
          ...createFakeAuthzRepo(),
          async findRolesWithPermissionsByIds(ids) {
            return new Map(ids.flatMap((id) => (rolesById[id] ? [[id, rolesById[id]]] : [])));
          },
        },
        makeFakeMembershipLookup({
          async findActiveOfficeAccess(_user, _tenant, id) {
            return access(id);
          },
          async findActiveOfficeAccessByMembership(_membership, _tenant, id) {
            return access(id);
          },
        }),
        {
          officeModuleLookup: {
            async listUsableModules() {
              return ['wallets', 'expenses'];
            },
            async listUsableModulesByTenant() {
              return new Map();
            },
            async listOwnMoneyOnlyOffices() {
              return new Set(ownMoneyOnly ? [officeId] : []);
            },
          },
        },
      );
    }

    describe('happy paths', () => {
      it('finds a key held through an additional role, for a universal user too', async () => {
        const engine = engineWith(['manager']);
        const decision = await engine.authorize({
          identity: makeIdentity(),
          scope: north,
          permission: PERMISSIONS.OFFICE_WALLET_READ,
        });
        expect(await engine.holdsAnyOfficePermission(decision, WALLETS)).toBe(true);
      });
    });

    describe('edge cases', () => {
      it("leaves everyone's money to the Office Owner while own money only is on", async () => {
        const actor = { actorMembershipId: 'm1', scope: north };
        const manager = engineWith(['manager'], true);
        expect(await manager.holdsAnyOfficePermission(actor, WALLETS)).toBe(false);
        expect(
          await manager.holdsAnyOfficePermission(actor, [PERMISSIONS.OFFICE_EXPENSE_READ_ALL]),
        ).toBe(false);
        expect(
          await manager.holdsAnyOfficePermission(actor, [PERMISSIONS.OFFICE_REQUISITION_READ_ALL]),
        ).toBe(true);
        const owner = engineWith(['manager', 'owner'], true);
        expect(await owner.holdsAnyOfficePermission(actor, WALLETS)).toBe(true);
      });
    });

    describe('error cases', () => {
      it('does not carry a key from one office to another', async () => {
        const engine = engineWith(['manager']);
        const actor = { actorMembershipId: 'm1', scope: south };
        expect(await engine.holdsAnyOfficePermission(actor, WALLETS)).toBe(false);
      });

      it('holds nothing without a membership', async () => {
        const engine = engineWith(['manager']);
        const actor = { actorMembershipId: null, scope: north };
        expect(await engine.holdsAnyOfficePermission(actor, WALLETS)).toBe(false);
      });
    });
  });

  describe('office modules', () => {
    const tenantId = asTenantId('019535d9-3df7-79fb-b466-fa907fa17f10');
    const officeId = asOfficeId('019535d9-3df7-79fb-b466-fa907fa17f20');
    const scope = { kind: 'office', tenantId, officeId } as const;
    const actor = {
      kind: 'tenant_member' as const,
      member: {
        membershipId: 'm-modules',
        userId: null,
        tenantId,
        email: 'manager@dhaka.test',
        name: 'Office Manager',
      },
    };

    function moduleEngine(usable: string[]) {
      const queries: string[] = [];
      const engine = new AuthorizationEngine(
        createFakeAuthzRepo(),
        makeFakeMembershipLookup({
          async findActiveOfficeAccessByMembership() {
            return { membershipId: 'm-modules', officeRoleId: 'role-office-role-writer' };
          },
        }),
        {
          officeModuleLookup: {
            async listUsableModules() {
              queries.push('one');
              return usable;
            },
            async listOwnMoneyOnlyOffices() {
              return new Set();
            },
            async listUsableModulesByTenant() {
              return new Map();
            },
          },
        },
      );
      return { engine, queries };
    }

    const authorize = (engine: AuthorizationEngine, permission: Permission) =>
      engine.authorize({ actor, scope, permission });

    describe('happy paths', () => {
      it('allows a held permission whose module is usable, without office_config', async () => {
        const { engine } = moduleEngine(['roles', 'members']);
        await expect(authorize(engine, PERMISSIONS.OFFICE_ROLE_CREATE)).resolves.toMatchObject({
          verifiedPermission: PERMISSIONS.OFFICE_ROLE_CREATE,
        });
      });
    });

    describe('edge cases', () => {
      it('needs no module for a core permission', async () => {
        const { engine, queries } = moduleEngine([]);
        await expect(authorize(engine, PERMISSIONS.OFFICE_ROLE_READ)).resolves.toBeDefined();
        expect(queries).toEqual([]);
      });

      it('queries the modules once per request', async () => {
        const { engine, queries } = moduleEngine(['roles']);
        await runWithRequestCache(async () => {
          await authorize(engine, PERMISSIONS.OFFICE_ROLE_CREATE);
          await Promise.all([
            authorize(engine, PERMISSIONS.OFFICE_ROLE_CREATE),
            engine.assertModuleUsable(scope, 'roles'),
          ]);
        });
        expect(queries).toHaveLength(1);

        await runWithRequestCache(() => authorize(engine, PERMISSIONS.OFFICE_ROLE_CREATE));
        expect(queries).toHaveLength(2);
      });
    });

    describe('error cases', () => {
      it('refuses a held permission whose module is not usable', async () => {
        const { engine } = moduleEngine(['office_config']);
        await expect(authorize(engine, PERMISSIONS.OFFICE_ROLE_CREATE)).rejects.toMatchObject({
          code: 'MODULE_DISABLED',
        });
      });

      it('refuses a missing permission before looking at modules', async () => {
        const { engine, queries } = moduleEngine([]);
        await expect(authorize(engine, PERMISSIONS.OFFICE_ROLE_DELETE)).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
        expect(queries).toEqual([]);
      });
    });
  });
});
