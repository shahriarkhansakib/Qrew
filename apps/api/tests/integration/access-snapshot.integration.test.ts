import { AccessSnapshotDtoSchema } from '@qrew/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import {
  type ActorPrincipal,
  asOfficeId,
  asTenantId,
  PERMISSION_CATALOG,
  type Permission,
  type ResourceScope,
} from '../../src/modules/authz/index.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

describe('Access snapshot (GET /api/v1/me/access)', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness.close();
  });

  async function createUser(email: string): Promise<{ userId: string; cookie: string }> {
    const { userDirectory, passwordHasher } = harness.container;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name: email,
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    const res = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: harness.env.WEB_PUBLIC_ORIGIN },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(res);
    return { userId: user.id, cookie: jar.toHeader() };
  }

  async function seedTenant(slug: string) {
    const { authzRepo, tenancyRepo } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: slug, slug });
    const north = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'North',
      slug: 'north',
    });
    const south = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'South',
      slug: 'south',
    });
    for (const { id } of [north, south]) {
      for (const moduleKey of ['products', 'members', 'roles'] as const) {
        await harness.container.officeModuleRepo.enableModule({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(id),
          moduleKey,
          enabledBy: null,
        });
      }
    }
    return { roles, tenant, north, south };
  }

  async function customRole(
    tenantId: string,
    officeId: string | null,
    key: string,
    permissions: readonly string[],
  ): Promise<string> {
    const role = await harness.container.authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantId),
      officeId: officeId ? asOfficeId(officeId) : null,
      scopeType: officeId ? 'office' : 'tenant',
      key,
      name: key,
      permissions,
    });
    return role.id;
  }

  async function addMember(input: {
    tenantId: string;
    email: string;
    roleId: string;
    userId?: string;
  }): Promise<string> {
    const membership = await harness.container.tenancyRepo.insertMembership({
      tenantId: asTenantId(input.tenantId),
      userId: input.userId ? asUserId(input.userId) : null,
      email: input.email,
      name: input.email,
      roleId: input.roleId,
    });
    return membership.id;
  }

  async function memberCookie(tenantId: string, membershipId: string): Promise<string> {
    const token = `token-${membershipId}`;
    await harness.container.tenancyRepo.insertMemberSession({
      tenantId: asTenantId(tenantId),
      membershipId,
      tokenHash: hashMemberToken(token),
      expiresAt: new Date(Date.now() + 60_000),
    });
    return `qrew_member_session=${token}`;
  }

  async function fetchSnapshot(cookie: string, path = '/api/v1/me/access') {
    const res = await harness.app.request(path, { headers: { cookie } });
    expect(res.status).toBe(200);
    return AccessSnapshotDtoSchema.parse(await res.json());
  }

  type Snapshot = Awaited<ReturnType<typeof fetchSnapshot>>;

  function permissionsAt(snapshot: Snapshot, scope: ResourceScope): string[] {
    const grant = snapshot.grants.find(
      ({ scope: s }) =>
        s.type === scope.kind &&
        (scope.kind === 'platform' || ('tenantId' in s && s.tenantId === scope.tenantId)) &&
        (scope.kind !== 'office' || ('officeId' in s && s.officeId === scope.officeId)),
    );
    return grant?.permissions ?? [];
  }

  /** The snapshot must list a key exactly when the engine would allow it. */
  async function expectAgreementWithEngine(
    actor: ActorPrincipal,
    snapshot: Snapshot,
    scopes: readonly ResourceScope[],
  ): Promise<void> {
    for (const scope of scopes) {
      const allowed: string[] = [];
      for (const { key } of PERMISSION_CATALOG) {
        try {
          await harness.container.authorizationEngine.authorize({
            actor,
            scope,
            permission: key as Permission,
          });
          allowed.push(key);
        } catch {
          // refused
        }
      }
      expect(permissionsAt(snapshot, scope), JSON.stringify(scope)).toEqual(allowed.sort());
    }
  }

  async function universalActor(cookie: string): Promise<ActorPrincipal> {
    const identity = await harness.container.sessionResolver.requireIdentity(
      new Headers({ cookie }),
    );
    return { kind: 'universal_user', identity };
  }

  function scopesOf(tenantId: string, officeIds: readonly string[]): ResourceScope[] {
    const id = asTenantId(tenantId);
    return [
      { kind: 'platform' },
      { kind: 'tenant', tenantId: id },
      ...officeIds.map(
        (officeId): ResourceScope => ({
          kind: 'office',
          tenantId: id,
          officeId: asOfficeId(officeId),
        }),
      ),
    ];
  }

  describe('happy paths', () => {
    it.each(['tenant_owner', 'office_owner'] as const)(
      'agrees with AuthorizationEngine for the seeded %s role',
      async (roleKey) => {
        const { roles, tenant, north, south } = await seedTenant('alpha');
        const other = await seedTenant('beta');
        const user = await createUser('user@alpha.test');
        const isTenantRole = roleKey === 'tenant_owner';
        const membershipId = await addMember({
          tenantId: tenant.id,
          email: 'user@alpha.test',
          userId: user.userId,
          roleId: isTenantRole
            ? roles[roleKey]
            : await customRole(tenant.id, null, 'no-tenant-perms', []),
        });
        if (!isTenantRole) {
          await harness.container.tenancyRepo.insertOfficeAssignment({
            tenantId: tenant.id,
            officeId: north.id,
            membershipId,
            roleId: roles[roleKey],
          });
        }
        const scopes = [
          ...scopesOf(tenant.id, [north.id, south.id]),
          ...scopesOf(other.tenant.id, [other.north.id]),
        ];

        const universal = await fetchSnapshot(user.cookie);
        expect(universal.grants.length).toBeGreaterThan(0);
        await expectAgreementWithEngine(await universalActor(user.cookie), universal, scopes);

        const cookie = await memberCookie(tenant.id, membershipId);
        const portal = await fetchSnapshot(cookie, '/api/v1/t/alpha/me/access');
        expect(portal.subject.userId).toBe(membershipId);
        expect(portal.grants).toEqual(universal.grants);
        await expectAgreementWithEngine(
          {
            kind: 'tenant_member',
            member: {
              membershipId,
              userId: null,
              tenantId: tenant.id,
              email: 'user@alpha.test',
              name: 'user@alpha.test',
            },
          },
          portal,
          scopes,
        );
      },
    );

    it('gives a tenant owner without office assignments only a tenant grant, and adds office grants only when assigned', async () => {
      const { roles, tenant, north, south } = await seedTenant('alpha');
      const owner = await createUser('owner@alpha.test');
      const membershipId = await addMember({
        tenantId: tenant.id,
        email: 'owner@alpha.test',
        userId: owner.userId,
        roleId: roles.tenant_owner,
      });

      const unassignedSnapshot = await fetchSnapshot(owner.cookie);
      expect(unassignedSnapshot.grants.map((g) => g.scope)).toEqual([
        { type: 'tenant', tenantId: tenant.id },
      ]);
      expect(unassignedSnapshot.entitlements).toHaveLength(0);

      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: north.id,
        membershipId,
        roleId: roles.office_owner,
      });
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: south.id,
        membershipId,
        roleId: roles.office_owner,
      });

      const snapshot = await fetchSnapshot(owner.cookie);

      expect(snapshot.grants.map((g) => g.scope)).toEqual(
        expect.arrayContaining([
          { type: 'tenant', tenantId: tenant.id },
          { type: 'office', tenantId: tenant.id, officeId: north.id },
          { type: 'office', tenantId: tenant.id, officeId: south.id },
        ]),
      );
      expect(snapshot.grants).toHaveLength(3);
      expect(snapshot.entitlements).toHaveLength(2);
      for (const entitlement of snapshot.entitlements) {
        expect([...entitlement.modules].sort()).toEqual(['members', 'products', 'roles']);
      }
      expect(Date.parse(snapshot.expiresAt) - Date.parse(snapshot.issuedAt)).toBe(300_000);
    });

    it("gives an office member with one custom office role exactly that role's keys", async () => {
      const { tenant, north } = await seedTenant('alpha');
      const user = await createUser('staff@alpha.test');
      const membershipId = await addMember({
        tenantId: tenant.id,
        email: 'staff@alpha.test',
        userId: user.userId,
        roleId: await customRole(tenant.id, null, 'no-tenant-perms', []),
      });
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: north.id,
        membershipId,
        roleId: await customRole(tenant.id, north.id, 'reader', ['office.commerce.product.read']),
      });

      expect((await fetchSnapshot(user.cookie)).grants).toEqual([
        {
          scope: { type: 'office', tenantId: tenant.id, officeId: north.id },
          permissions: ['office.commerce.product.read'],
        },
      ]);
    });

    it.each(['super_admin', 'platform_admin'] as const)(
      'gives a %s only the platform grant, and none while MFA is missing',
      async (roleKey) => {
        const { roles, tenant, north } = await seedTenant('alpha');
        const admin = await createUser('admin@qrew.test');
        // A stray membership must still produce no customer grant.
        await addMember({
          tenantId: tenant.id,
          email: 'admin@qrew.test',
          userId: admin.userId,
          roleId: roles.tenant_owner,
        });
        const { authzRepo } = harness.container;
        await authzRepo.insertPlatformAssignment({
          userId: asUserId(admin.userId),
          roleKey,
          grantedByUserId: null,
        });

        expect((await fetchSnapshot(admin.cookie)).grants).toEqual([]);

        await authzRepo.upsertPlatformSecuritySettings({
          requirePlatformMfa: false,
          updatedByUserId: asUserId(admin.userId),
        });
        const snapshot = await fetchSnapshot(admin.cookie);
        expect(snapshot.grants.map((g) => g.scope)).toEqual([{ type: 'platform' }]);
        expect(snapshot.entitlements).toEqual([]);
        await expectAgreementWithEngine(
          await universalActor(admin.cookie),
          snapshot,
          scopesOf(tenant.id, [north.id]),
        );
        expect((await fetchSnapshot(admin.cookie, '/api/v1/t/alpha/me/access')).grants).toEqual([]);
      },
    );
  });

  describe('edge cases', () => {
    it('unions several office roles without duplicates, for that office only', async () => {
      const { tenant, north } = await seedTenant('alpha');
      const user = await createUser('staff@alpha.test');
      const membershipId = await addMember({
        tenantId: tenant.id,
        email: 'staff@alpha.test',
        userId: user.userId,
        roleId: await customRole(tenant.id, null, 'no-tenant-perms', []),
      });
      const { tenancyRepo } = harness.container;
      const assignment = await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: north.id,
        membershipId,
        roleId: await customRole(tenant.id, north.id, 'reader', ['office.commerce.product.read']),
      });
      const officeScope = { type: 'office', tenantId: tenant.id, officeId: north.id };

      await tenancyRepo.attachOfficeAssignmentCustomRole({
        tenantId: tenant.id,
        officeId: north.id,
        assignmentId: assignment.id,
        roleId: await customRole(tenant.id, north.id, 'editor', [
          'office.commerce.product.read',
          'office.commerce.product.update',
        ]),
      });

      expect((await fetchSnapshot(user.cookie)).grants).toEqual([
        {
          scope: officeScope,
          permissions: ['office.commerce.product.read', 'office.commerce.product.update'],
        },
      ]);
    });

    it('drops grants for archived offices, revoked memberships and suspended tenants', async () => {
      const { roles, tenant, north, south } = await seedTenant('alpha');
      const user = await createUser('owner@alpha.test');
      const membershipId = await addMember({
        tenantId: tenant.id,
        email: 'owner@alpha.test',
        userId: user.userId,
        roleId: roles.tenant_owner,
      });
      const cookie = await memberCookie(tenant.id, membershipId);
      const { tenancyRepo } = harness.container;
      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: north.id,
        membershipId,
        roleId: roles.office_owner,
      });
      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: south.id,
        membershipId,
        roleId: roles.office_owner,
      });
      const portal = '/api/v1/t/alpha/me/access';

      await tenancyRepo.updateOffice({
        tenantId: tenant.id,
        officeId: south.id,
        status: 'archived',
      });
      const officeIds = (await fetchSnapshot(user.cookie)).grants.flatMap((g) =>
        g.scope.type === 'office' ? [g.scope.officeId] : [],
      );
      expect(officeIds).toEqual([north.id]);

      await tenancyRepo.updateMembershipStatus({
        tenantId: tenant.id,
        membershipId,
        status: 'revoked',
      });
      expect((await fetchSnapshot(user.cookie)).grants).toEqual([]);
      expect((await fetchSnapshot(cookie, portal)).grants).toEqual([]);

      await tenancyRepo.updateMembershipStatus({
        tenantId: tenant.id,
        membershipId,
        status: 'active',
      });
      await tenancyRepo.updateTenantStatus({ tenantId: tenant.id, status: 'suspended' });
      expect((await fetchSnapshot(user.cookie)).grants).toEqual([]);
      expect((await fetchSnapshot(cookie, portal)).grants).toEqual([]);
    });

    it('shows a tenant-member session only grants inside its own tenant', async () => {
      const alpha = await seedTenant('alpha');
      const beta = await seedTenant('beta');
      const user = await createUser('both@qrew.test');
      const alphaMembershipId = await addMember({
        tenantId: alpha.tenant.id,
        email: 'both@qrew.test',
        userId: user.userId,
        roleId: alpha.roles.tenant_owner,
      });
      await addMember({
        tenantId: beta.tenant.id,
        email: 'both@qrew.test',
        userId: user.userId,
        roleId: beta.roles.tenant_owner,
      });
      const tenantIdsOf = (snapshot: Snapshot) =>
        new Set(snapshot.grants.map((g) => ('tenantId' in g.scope ? g.scope.tenantId : null)));

      expect(tenantIdsOf(await fetchSnapshot(user.cookie))).toEqual(
        new Set([alpha.tenant.id, beta.tenant.id]),
      );
      const cookie = await memberCookie(alpha.tenant.id, alphaMembershipId);
      expect(tenantIdsOf(await fetchSnapshot(cookie, '/api/v1/t/alpha/me/access'))).toEqual(
        new Set([alpha.tenant.id]),
      );
      expect(tenantIdsOf(await fetchSnapshot(user.cookie, '/api/v1/t/beta/me/access'))).toEqual(
        new Set([beta.tenant.id]),
      );
    });
  });

  describe('error cases', () => {
    it('rejects anonymous callers, member sessions on the universal route and other tenants', async () => {
      const { roles, tenant } = await seedTenant('alpha');
      await seedTenant('beta');
      const membershipId = await addMember({
        tenantId: tenant.id,
        email: 'member@alpha.test',
        roleId: roles.tenant_owner,
      });
      const cookie = await memberCookie(tenant.id, membershipId);
      const request = async (path: string, headers: Record<string, string> = {}) => {
        const res = await harness.app.request(path, { headers });
        const body = (await res.json()) as { error: { code: string } };
        return [res.status, body.error.code];
      };
      const unauthorized = [401, 'UNAUTHORIZED'];

      expect(await request('/api/v1/me/access')).toEqual(unauthorized);
      expect(await request('/api/v1/me/access', { cookie })).toEqual(unauthorized);
      expect(await request('/api/v1/t/alpha/me/access')).toEqual(unauthorized);
      expect(await request('/api/v1/t/nowhere/me/access')).toEqual(unauthorized);
      expect(await request('/api/v1/t/beta/me/access', { cookie })).toEqual([403, 'FORBIDDEN']);
      expect(await request('/api/v1/t/nowhere/me/access', { cookie })).toEqual([
        404,
        'TENANT_NOT_FOUND',
      ]);
    });

    it('answers 422 for a malformed tenant slug without looking the tenant up', async () => {
      const { roles, tenant } = await seedTenant('alpha');
      const membershipId = await addMember({
        tenantId: tenant.id,
        email: 'member@alpha.test',
        roleId: roles.tenant_owner,
      });
      const cookie = await memberCookie(tenant.id, membershipId);
      const lookup = vi.spyOn(harness.container.tenancyRepo, 'findTenantBySlug');

      try {
        for (const slug of ['Alpha', 'al_pha', 'a', '-alpha', 'alpha-', 'x'.repeat(64)]) {
          for (const headers of [{}, { cookie }] as Record<string, string>[]) {
            const res = await harness.app.request(`/api/v1/t/${slug}/me/access`, { headers });
            const body = (await res.json()) as {
              error: { code: string; details?: { field: string }[] };
            };
            expect([res.status, body.error.code], slug).toEqual([422, 'VALIDATION_ERROR']);
            expect(body.error.details?.map((d) => d.field)).toContain('tenantSlug');
          }
        }
        expect(lookup).not.toHaveBeenCalled();
      } finally {
        lookup.mockRestore();
      }
    });
  });
});
