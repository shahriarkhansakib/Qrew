import { describe, expect, it } from 'vitest';
import { type AuthenticatedIdentity, asSessionId, asUserId } from '../../authn/index.js';
import {
  type AuthzRepositoryPort,
  asOfficeId,
  asTenantId,
  PERMISSIONS,
  type TenantScopeMembershipLookupPort,
} from '../domain/policy.js';
import { validateAndResolveCustomRolePermissions } from './custom-role-validation.js';

function makeActor(): AuthenticatedIdentity {
  return {
    userId: asUserId('019535d9-3df7-79fb-b466-fa907fa17f9e'),
    sessionId: asSessionId('019535d9-3df7-79fb-b466-fa907fa17f9f'),
    email: 'office-admin@qrew.test',
    name: 'Office Admin',
    emailVerified: true,
    mfaEnabled: false,
  };
}

function makeAuthzRepo(): AuthzRepositoryPort {
  return {
    async findRoleWithPermissions(roleId) {
      if (roleId === 'tenant-minimal') {
        return { key: 'minimal', permissions: [PERMISSIONS.TENANT_READ] };
      }
      if (roleId === 'office-role-admin') {
        return {
          key: 'office-role-admin',
          permissions: [
            PERMISSIONS.OFFICE_PROFILE_READ,
            PERMISSIONS.OFFICE_ROLE_CREATE,
            'office.client.read',
          ],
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
      throw new Error('Not used');
    },
    async updateCustomRole() {
      throw new Error('Not used');
    },
    async deleteCustomRole() {
      throw new Error('Not used');
    },
    async listPermissionCatalog() {
      return [];
    },
    async listAuditLogs() {
      return [];
    },
    async findRoleKeysByIds() {
      return new Map();
    },
    async ensureSystemRolesSeeded() {
      return {
        tenant_owner: 'r1',
        office_owner: 'r3',
      };
    },
    async findActivePlatformAssignment() {
      return null;
    },
    async findPlatformAssignmentByUserId() {
      return null;
    },
    async findPlatformAssignmentById() {
      return null;
    },
    async findActiveSuperAdmin() {
      return null;
    },
    async listPlatformAssignments() {
      return [];
    },
    async insertPlatformAssignment() {
      throw new Error('Not used');
    },
    async updatePlatformAssignmentStatus() {
      throw new Error('Not used');
    },
    async findPlatformSecuritySettings() {
      return null;
    },
    async upsertPlatformSecuritySettings() {
      throw new Error('Not used');
    },
  };
}

describe('validateAndResolveCustomRolePermissions (office-scope delegation)', () => {
  const tenantId = asTenantId('019535d9-3df7-79fb-b466-fa907fa17001');
  const officeId = asOfficeId('019535d9-3df7-79fb-b466-fa907fa17002');

  const membershipLookup: TenantScopeMembershipLookupPort = {
    async hasAnyTenantMembership() {
      return true;
    },
    async findActiveTenantMembership() {
      return { membershipId: 'm-1', roleId: 'tenant-minimal' };
    },
    async findActiveTenantMembershipById() {
      return { membershipId: 'm-1', roleId: 'tenant-minimal' };
    },
    async findActiveOfficeAccess() {
      return {
        membershipId: 'm-1',
        officeRoleId: 'office-role-admin',
      };
    },
    async findActiveOfficeAccessByMembership() {
      return {
        membershipId: 'm-1',
        officeRoleId: 'office-role-admin',
      };
    },
    async listUserScopeBindings() {
      return [];
    },
  };

  it('allows delegating permissions held via active office role even when absent from tenant role', async () => {
    const resolved = await validateAndResolveCustomRolePermissions({
      requestedPermissions: ['office.client.read', PERMISSIONS.OFFICE_PROFILE_READ],
      roleScopeType: 'office',
      actorUserId: makeActor().userId,
      actorRoleKey: 'office-role-admin',
      tenantId,
      officeId,
      authzRepo: makeAuthzRepo(),
      membershipLookup,
    });

    expect(resolved).toEqual(['office.client.read', PERMISSIONS.OFFICE_PROFILE_READ]);
  });

  it('rejects delegating permissions absent from both tenant and office roles', async () => {
    await expect(
      validateAndResolveCustomRolePermissions({
        requestedPermissions: [PERMISSIONS.OFFICE_MEMBER_ADD],
        roleScopeType: 'office',
        actorUserId: makeActor().userId,
        actorRoleKey: 'office-role-admin',
        tenantId,
        officeId,
        authzRepo: makeAuthzRepo(),
        membershipLookup,
      }),
    ).rejects.toMatchObject({ code: 'DELEGATION_LIMIT_EXCEEDED', statusCode: 403 });
  });

  it('rejects owner-only permissions in custom roles with 403 PERMISSION_OWNER_ONLY', async () => {
    await expect(
      validateAndResolveCustomRolePermissions({
        requestedPermissions: [PERMISSIONS.OFFICE_OWNER_TRANSFER],
        roleScopeType: 'office',
        actorUserId: makeActor().userId,
        actorRoleKey: 'office_owner',
        tenantId,
        officeId,
        authzRepo: makeAuthzRepo(),
        membershipLookup,
      }),
    ).rejects.toMatchObject({ code: 'PERMISSION_OWNER_ONLY', statusCode: 403 });
  });

  it('rejects tenant-scoped permissions on office custom roles', async () => {
    await expect(
      validateAndResolveCustomRolePermissions({
        requestedPermissions: [PERMISSIONS.TENANT_MEMBER_INVITE],
        roleScopeType: 'office',
        actorUserId: makeActor().userId,
        actorRoleKey: 'tenant_owner',
        tenantId,
        officeId,
        authzRepo: makeAuthzRepo(),
        membershipLookup,
      }),
    ).rejects.toMatchObject({ code: 'PERMISSION_SCOPE_INELIGIBLE', statusCode: 403 });
  });
});
