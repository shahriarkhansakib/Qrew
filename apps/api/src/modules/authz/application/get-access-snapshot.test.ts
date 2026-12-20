import { describe, expect, it } from 'vitest';
import { ForbiddenError } from '../../../shared/errors.js';
import { type AuthenticatedIdentity, asSessionId, asUserId } from '../../authn/index.js';
import { PERMISSION_CATALOG_VERSION } from '../domain/permission-catalog.js';
import {
  type AccessSnapshotLookupPort,
  type ActiveOfficeAccessRecord,
  type ActiveTenantMembershipRecord,
  type ActorPrincipal,
  asOfficeId,
  asTenantId,
  type OfficeId,
  PLATFORM_ROLE_PERMISSIONS,
  type PlatformAssignmentRecord,
  type TenantId,
} from '../domain/policy.js';
import { GetAccessSnapshotUseCase } from './get-access-snapshot.js';

const TENANT_A = asTenantId('019535d9-3df7-79fb-b466-fa907fa17001');
const TENANT_B = asTenantId('019535d9-3df7-79fb-b466-fa907fa17002');
const OFFICE_A1 = asOfficeId('019535d9-3df7-79fb-b466-fa907fa17011');
const OFFICE_A2 = asOfficeId('019535d9-3df7-79fb-b466-fa907fa17012');
const OFFICE_B1 = asOfficeId('019535d9-3df7-79fb-b466-fa907fa17021');

const ROLE_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  owner: ['tenant.read', 'office.profile.read', 'office.profile.update'],
  none: [],
  reader: ['office.commerce.product.read'],
  editor: ['office.commerce.product.read', 'office.commerce.product.update'],
  members: ['tenant.member.read', 'office.profile.read'],
  configAdmin: [
    'office.profile.read',
    'office.role.read',
    'office.role.create',
    'office.custom_field.read',
  ],
};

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

interface FakeWorld {
  /** Tenant role ids per tenant the actor is an active member of. */
  readonly memberships?: Partial<Record<TenantId, ActiveTenantMembershipRecord>>;
  /** Office access per office id (all offices belong to the tenant listed in `offices`). */
  readonly officeAccess?: Partial<Record<OfficeId, ActiveOfficeAccessRecord>>;
  readonly offices?: Partial<Record<TenantId, readonly OfficeId[]>>;
  readonly platformAssignment?: PlatformAssignmentRecord | null;
  readonly requirePlatformMfa?: boolean;
  readonly modules?: Partial<Record<OfficeId, readonly string[]>>;
  readonly officeAdminRoleManagement?: Partial<Record<OfficeId, boolean>>;
}

function createUseCase(world: FakeWorld) {
  const calls: string[] = [];
  const membership = (tenantId: TenantId) => world.memberships?.[tenantId] ?? null;
  const officeAccess = (officeId: OfficeId) => world.officeAccess?.[officeId] ?? null;

  const lookup: AccessSnapshotLookupPort = {
    async hasAnyTenantMembership() {
      return Object.keys(world.memberships ?? {}).length > 0;
    },
    async findActiveTenantMembership(_userId, tenantId) {
      calls.push('findActiveTenantMembership');
      return membership(tenantId);
    },
    async findActiveTenantMembershipById(_membershipId, tenantId) {
      calls.push('findActiveTenantMembershipById');
      return membership(tenantId);
    },
    async findActiveOfficeAccess(_userId, _tenantId, officeId) {
      return officeAccess(officeId);
    },
    async findActiveOfficeAccessByMembership(_membershipId, _tenantId, officeId) {
      return officeAccess(officeId);
    },
    async listUserScopeBindings() {
      calls.push('listUserScopeBindings');
      return Object.entries(world.memberships ?? {}).map(([tenantId, record]) => ({
        tenantId: tenantId as TenantId,
        membershipId: record?.membershipId ?? '',
        tenantRoleId: record?.roleId ?? '',
        activeOfficeIds: [],
      }));
    },
    async findTenantBySlug() {
      return null;
    },
    async listOfficesByTenant(tenantId) {
      return (world.offices?.[tenantId] ?? []).map((id) => ({ id }));
    },
  };

  const useCase = new GetAccessSnapshotUseCase(
    {
      async findActivePlatformAssignment() {
        return world.platformAssignment ?? null;
      },
      async findRolesWithPermissionsByIds(roleIds) {
        const roles = new Map<string, { key: string; permissions: readonly string[] }>();
        for (const id of roleIds) {
          const permissions = ROLE_PERMISSIONS[id];
          if (permissions) roles.set(id, { key: id, permissions });
        }
        return roles;
      },
    },
    lookup,
    {
      async isPlatformMfaRequired() {
        return world.requirePlatformMfa ?? false;
      },
    },
    {
      async listEnabledModulesByTenant(tenantId) {
        return new Map(
          (world.offices?.[tenantId] ?? []).map((id) => [id, world.modules?.[id] ?? []]),
        );
      },
      async isModuleEnabled(office, moduleKey) {
        return (world.modules?.[office.officeId] ?? []).includes(moduleKey);
      },
      async isOfficeAdminRoleManagementEnabled(office) {
        return world.officeAdminRoleManagement?.[office.officeId] ?? false;
      },
      async listOfficeAdminRoleManagementByTenant(tenantId) {
        return new Map(
          (world.offices?.[tenantId] ?? []).map((id) => [
            id,
            world.officeAdminRoleManagement?.[id] ?? false,
          ]),
        );
      },
    },
  );
  return { useCase, calls };
}

function memberActor(tenantId: TenantId): ActorPrincipal {
  return {
    kind: 'tenant_member',
    member: {
      membershipId: 'membership-1',
      tenantId,
      email: 'member@qrew.test',
      name: 'Member',
    },
  };
}

const officeOnly = (roleId: string, extra: readonly string[] = []): ActiveOfficeAccessRecord => ({
  membershipId: 'membership-1',
  tenantRoleId: 'none',
  tenantAdditionalRoleIds: [],
  officeRoleId: roleId,
  officeAdditionalRoleIds: extra,
});

const platformAssignment = (
  roleKey: 'super_admin' | 'platform_admin',
): PlatformAssignmentRecord => ({
  id: 'assignment-1',
  userId: asUserId('019535d9-3df7-79fb-b466-fa907fa17f9e'),
  roleKey,
  status: 'active',
  createdAt: new Date(),
});

describe('GetAccessSnapshotUseCase', () => {
  describe('happy paths', () => {
    it('gives a tenant owner a tenant grant plus a grant and entitlement per office', async () => {
      const owner = { membershipId: 'membership-1', roleId: 'owner' };
      const ownerOffice: ActiveOfficeAccessRecord = {
        membershipId: 'membership-1',
        tenantRoleId: 'owner',
        officeRoleId: null,
      };
      const { useCase } = createUseCase({
        modules: { [OFFICE_A2]: ['products'] },
        memberships: { [TENANT_A]: owner },
        offices: { [TENANT_A]: [OFFICE_A1, OFFICE_A2] },
        officeAccess: { [OFFICE_A1]: ownerOffice, [OFFICE_A2]: ownerOffice },
      });

      const snapshot = await useCase.forUniversalUser(makeIdentity());

      const sorted = ['office.profile.read', 'office.profile.update', 'tenant.read'];
      expect(snapshot.grants).toEqual([
        { scope: { type: 'tenant', tenantId: TENANT_A }, permissions: sorted },
        { scope: { type: 'office', tenantId: TENANT_A, officeId: OFFICE_A1 }, permissions: sorted },
        { scope: { type: 'office', tenantId: TENANT_A, officeId: OFFICE_A2 }, permissions: sorted },
      ]);
      expect(snapshot.entitlements).toEqual([
        { tenantId: TENANT_A, officeId: OFFICE_A1, modules: [] },
        { tenantId: TENANT_A, officeId: OFFICE_A2, modules: ['products'] },
      ]);
      expect(snapshot.catalogVersion).toBe(PERMISSION_CATALOG_VERSION);
      expect(snapshot.subject).toEqual({
        userId: makeIdentity().userId,
        email: 'actor@qrew.test',
        name: 'Actor',
      });
      expect(Date.parse(snapshot.expiresAt) - Date.parse(snapshot.issuedAt)).toBe(5 * 60 * 1000);
    });

    it("gives an office member with one custom office role exactly that role's keys", async () => {
      const { useCase } = createUseCase({
        memberships: { [TENANT_A]: { membershipId: 'membership-1', roleId: 'none' } },
        offices: { [TENANT_A]: [OFFICE_A1, OFFICE_A2] },
        officeAccess: { [OFFICE_A1]: officeOnly('reader') },
      });

      const snapshot = await useCase.forUniversalUser(makeIdentity());

      expect(snapshot.grants).toEqual([
        {
          scope: { type: 'office', tenantId: TENANT_A, officeId: OFFICE_A1 },
          permissions: ['office.commerce.product.read'],
        },
      ]);
    });

    it('gives a platform admin only the platform grant', async () => {
      const { useCase, calls } = createUseCase({
        platformAssignment: platformAssignment('platform_admin'),
        memberships: { [TENANT_A]: { membershipId: 'membership-1', roleId: 'owner' } },
        offices: { [TENANT_A]: [OFFICE_A1] },
      });

      const snapshot = await useCase.forUniversalUser(makeIdentity());

      expect(snapshot.grants).toEqual([
        {
          scope: { type: 'platform' },
          permissions: [...PLATFORM_ROLE_PERMISSIONS.platform_admin].sort(),
        },
      ]);
      expect(snapshot.entitlements).toEqual([]);
      expect(calls).not.toContain('listUserScopeBindings');
    });
  });

  describe('edge cases', () => {
    it('unions primary and additional roles without duplicates', async () => {
      const { useCase } = createUseCase({
        memberships: { [TENANT_A]: { membershipId: 'membership-1', roleId: 'none' } },
        offices: { [TENANT_A]: [OFFICE_A1] },
        officeAccess: { [OFFICE_A1]: officeOnly('reader', ['editor', 'reader', 'members']) },
      });

      const [grant] = (await useCase.forUniversalUser(makeIdentity())).grants;

      expect(grant?.permissions).toEqual([
        'office.commerce.product.read',
        'office.commerce.product.update',
        'office.profile.read',
        'tenant.member.read',
      ]);
    });

    it('omits scopes whose roles grant nothing, and unknown role ids', async () => {
      const { useCase } = createUseCase({
        memberships: { [TENANT_A]: { membershipId: 'membership-1', roleId: 'none' } },
        offices: { [TENANT_A]: [OFFICE_A1, OFFICE_A2] },
        officeAccess: { [OFFICE_A1]: officeOnly('deleted-role') },
      });

      expect((await useCase.forUniversalUser(makeIdentity())).grants).toEqual([]);
    });

    it('limits a universal user on a tenant portal to that tenant', async () => {
      const { useCase } = createUseCase({
        memberships: {
          [TENANT_A]: { membershipId: 'membership-1', roleId: 'owner' },
          [TENANT_B]: { membershipId: 'membership-2', roleId: 'owner' },
        },
        offices: { [TENANT_A]: [OFFICE_A1], [TENANT_B]: [OFFICE_B1] },
        officeAccess: {
          [OFFICE_A1]: officeOnly('reader'),
          [OFFICE_B1]: officeOnly('reader'),
        },
      });
      const actor: ActorPrincipal = { kind: 'universal_user', identity: makeIdentity() };

      const everywhere = await useCase.forUniversalUser(makeIdentity());
      const portal = await useCase.forTenant(actor, TENANT_A);

      expect(
        new Set(everywhere.grants.map((g) => 'tenantId' in g.scope && g.scope.tenantId)),
      ).toEqual(new Set([TENANT_A, TENANT_B]));
      expect(
        portal.grants.every((g) => 'tenantId' in g.scope && g.scope.tenantId === TENANT_A),
      ).toBe(true);
      expect(portal.grants).toHaveLength(2);
    });

    it('uses the membership id as subject for a tenant-member session', async () => {
      const { useCase, calls } = createUseCase({
        memberships: { [TENANT_A]: { membershipId: 'membership-1', roleId: 'owner' } },
      });

      const snapshot = await useCase.forTenant(memberActor(TENANT_A), TENANT_A);

      expect(snapshot.subject).toEqual({
        userId: 'membership-1',
        email: 'member@qrew.test',
        name: 'Member',
      });
      expect(snapshot.grants.map((g) => g.scope)).toEqual([{ type: 'tenant', tenantId: TENANT_A }]);
      expect(calls).toContain('findActiveTenantMembershipById');
      expect(calls).not.toContain('findActiveTenantMembership');
    });

    it('gives a platform admin no grant while required MFA is missing', async () => {
      const { useCase } = createUseCase({
        platformAssignment: platformAssignment('super_admin'),
        requirePlatformMfa: true,
      });

      expect((await useCase.forUniversalUser(makeIdentity())).grants).toEqual([]);
      expect(
        (await useCase.forUniversalUser(makeIdentity({ mfaEnabled: true }))).grants,
      ).toHaveLength(1);
    });

    it('gives a platform admin no customer grant on a tenant portal', async () => {
      const { useCase } = createUseCase({
        platformAssignment: platformAssignment('super_admin'),
        memberships: { [TENANT_A]: { membershipId: 'membership-1', roleId: 'owner' } },
      });
      const actor: ActorPrincipal = { kind: 'universal_user', identity: makeIdentity() };

      expect((await useCase.forTenant(actor, TENANT_A)).grants).toEqual([]);
    });

    it('gives an unverified email no grant and reads no memberships', async () => {
      const { useCase, calls } = createUseCase({
        memberships: { [TENANT_A]: { membershipId: 'membership-1', roleId: 'owner' } },
      });

      const snapshot = await useCase.forUniversalUser(makeIdentity({ emailVerified: false }));

      expect(snapshot.grants).toEqual([]);
      expect(calls).toEqual([]);
    });
  });

  describe('error cases', () => {
    it('refuses a tenant-member session asking about another tenant', async () => {
      const { useCase } = createUseCase({
        memberships: { [TENANT_B]: { membershipId: 'membership-1', roleId: 'owner' } },
      });

      await expect(useCase.forTenant(memberActor(TENANT_A), TENANT_B)).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    });

    it('gives an actor without any membership an empty snapshot, not an error', async () => {
      const { useCase } = createUseCase({});

      const snapshot = await useCase.forUniversalUser(makeIdentity());

      expect(snapshot.grants).toEqual([]);
      expect(snapshot.entitlements).toEqual([]);
    });

    it('omits Office Config permissions from office grants unless office_config is enabled', async () => {
      const { useCase } = createUseCase({
        memberships: { [TENANT_A]: { membershipId: 'membership-1', roleId: 'configAdmin' } },
        offices: { [TENANT_A]: [OFFICE_A1, OFFICE_A2] },
        officeAccess: {
          [OFFICE_A1]: {
            membershipId: 'membership-1',
            tenantRoleId: 'configAdmin',
            officeRoleId: null,
          },
          [OFFICE_A2]: {
            membershipId: 'membership-1',
            tenantRoleId: 'configAdmin',
            officeRoleId: null,
          },
        },
        modules: {
          [OFFICE_A1]: ['office_config'],
          [OFFICE_A2]: ['products'],
        },
        officeAdminRoleManagement: {
          [OFFICE_A1]: true,
          [OFFICE_A2]: false,
        },
      });

      const snapshot = await useCase.forUniversalUser(makeIdentity());
      const a1 = snapshot.grants.find(
        (g) => g.scope.type === 'office' && g.scope.officeId === OFFICE_A1,
      );
      const a2 = snapshot.grants.find(
        (g) => g.scope.type === 'office' && g.scope.officeId === OFFICE_A2,
      );

      expect(a1?.permissions).toEqual([
        'office.custom_field.read',
        'office.profile.read',
        'office.role.create',
        'office.role.read',
      ]);
      expect(a2?.permissions).toEqual(['office.profile.read', 'office.role.read']);
    });

    it('omits office role write permissions when officeAdminRoleManagement is false and office.settings.update is absent', async () => {
      const { useCase } = createUseCase({
        memberships: { [TENANT_A]: { membershipId: 'membership-1', roleId: 'configAdmin' } },
        offices: { [TENANT_A]: [OFFICE_A1] },
        officeAccess: {
          [OFFICE_A1]: {
            membershipId: 'membership-1',
            tenantRoleId: 'configAdmin',
            officeRoleId: null,
          },
        },
        modules: {
          [OFFICE_A1]: ['office_config'],
        },
        officeAdminRoleManagement: {
          [OFFICE_A1]: false,
        },
      });

      const snapshot = await useCase.forUniversalUser(makeIdentity());
      const a1 = snapshot.grants.find(
        (g) => g.scope.type === 'office' && g.scope.officeId === OFFICE_A1,
      );

      expect(a1?.permissions).toEqual([
        'office.custom_field.read',
        'office.profile.read',
        'office.role.read',
      ]);
    });
  });
});
