import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asOfficeId, asTenantId, PERMISSIONS } from '../../src/modules/authz/index.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

describe('Access scope separation & two owner roles (ADR-0011)', () => {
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

  async function createSignedInUser(email: string): Promise<{ userId: string; cookie: string }> {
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

  async function seedTenantWithOwnerAndOffice() {
    const { authzRepo, tenancyRepo } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const owner = await createSignedInUser('tenant-owner@scope.test');

    const tenant = await tenancyRepo.insertTenant({ name: 'Scope Co', slug: 'scope-co' });
    const tenantId = asTenantId(tenant.id);
    const ownerMembership = await tenancyRepo.insertMembership({
      tenantId,
      userId: owner.userId as never,
      email: 'tenant-owner@scope.test',
      name: 'Tenant Owner',
      roleId: roles.tenant_owner,
      status: 'active',
    });

    const office = await tenancyRepo.insertOffice({
      tenantId,
      name: 'Main Office',
      slug: 'main-office',
    });
    const officeId = asOfficeId(office.id);

    await harness.container.officeModuleRepo.grantTenantModules(
      tenantId,
      ['office_config', 'members', 'roles'],
      null,
    );
    await harness.container.officeModuleRepo.grantOfficeModules(
      { tenantId, officeId },
      ['office_config', 'members', 'roles'],
      null,
    );
    await harness.container.officeModuleRepo.enableOfficeModules(
      { tenantId, officeId },
      ['office_config', 'members', 'roles'],
      null,
    );

    return { roles, owner, tenant, tenantId, ownerMembership, office, officeId };
  }

  describe('happy paths', () => {
    it('allows tenant_owner on tenant summary without todayOrders and allows office_owner on office routes including modules', async () => {
      const { roles, owner, tenantId, officeId } = await seedTenantWithOwnerAndOffice();

      const summaryRes = await harness.app.request(`/api/v1/tenants/${tenantId}/summary`, {
        headers: { cookie: owner.cookie },
      });
      expect(summaryRes.status).toBe(200);
      const summaryBody = (await summaryRes.json()) as Record<string, unknown>;
      expect(summaryBody).toMatchObject({
        officeCount: 1,
        memberCount: 1,
        pendingInvitations: 0,
      });
      expect('todayOrders' in summaryBody).toBe(false);

      const officeUser = await createSignedInUser('office-owner@scope.test');
      const officeOwnerMembership = await harness.container.tenancyRepo.insertMembership({
        tenantId,
        userId: officeUser.userId as never,
        email: 'office-owner@scope.test',
        name: 'Office Owner',
        roleId: null,
        status: 'active',
      });
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId,
        officeId,
        membershipId: officeOwnerMembership.id,
        roleId: roles.office_owner,
      });

      const officeRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/offices/${officeId}`,
        { headers: { cookie: officeUser.cookie } },
      );
      expect(officeRes.status).toBe(200);

      const modulesRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/offices/${officeId}/modules`,
        { headers: { cookie: officeUser.cookie } },
      );
      expect(modulesRes.status).toBe(200);

      const mineRes = await harness.app.request(`/api/v1/tenants/${tenantId}/my-offices`, {
        headers: { cookie: officeUser.cookie },
      });
      expect(mineRes.status).toBe(200);
      const mine = (await mineRes.json()) as Array<{ effectiveRoleKey: string | null }>;
      expect(mine).toHaveLength(1);
      expect(mine[0]?.effectiveRoleKey).toBe('office_owner');
    });

    it('allows shared.audit.event.* in both tenant and office custom roles', async () => {
      const { roles, owner, tenantId, ownerMembership, officeId } =
        await seedTenantWithOwnerAndOffice();

      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId,
        officeId,
        membershipId: ownerMembership.id,
        roleId: roles.office_owner,
      });

      const tenantRoleRes = await harness.app.request(`/api/v1/tenants/${tenantId}/roles`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: owner.cookie,
          origin: harness.env.WEB_PUBLIC_ORIGIN,
        },
        body: JSON.stringify({
          key: 'tenant-auditor',
          name: 'Tenant Auditor',
          scopeType: 'tenant',
          permissions: [PERMISSIONS.TENANT_READ, PERMISSIONS.SHARED_AUDIT_READ],
        }),
      });
      expect(tenantRoleRes.status).toBe(201);

      const officeRoleRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/offices/${officeId}/roles`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: owner.cookie,
            origin: harness.env.WEB_PUBLIC_ORIGIN,
          },
          body: JSON.stringify({
            key: 'office-auditor',
            name: 'Office Auditor',
            permissions: [PERMISSIONS.OFFICE_PROFILE_READ, PERMISSIONS.SHARED_AUDIT_READ],
          }),
        },
      );
      expect(officeRoleRes.status).toBe(201);
    });

    it('allows tenant.office.member.assign in custom tenant roles and refuses it in office roles', async () => {
      const { roles, owner, tenantId, ownerMembership, officeId } =
        await seedTenantWithOwnerAndOffice();
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId,
        officeId,
        membershipId: ownerMembership.id,
        roleId: roles.office_owner,
      });

      const tenantRoleRes = await harness.app.request(`/api/v1/tenants/${tenantId}/roles`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: owner.cookie,
          origin: harness.env.WEB_PUBLIC_ORIGIN,
        },
        body: JSON.stringify({
          key: 'office-assigner',
          name: 'Office Assigner',
          scopeType: 'tenant',
          permissions: [PERMISSIONS.TENANT_READ, PERMISSIONS.TENANT_OFFICE_MEMBER_ASSIGN],
        }),
      });
      expect(tenantRoleRes.status).toBe(201);

      const officeRoleRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/offices/${officeId}/roles`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: owner.cookie,
            origin: harness.env.WEB_PUBLIC_ORIGIN,
          },
          body: JSON.stringify({
            key: 'bad-office-assigner',
            name: 'Bad Office Assigner',
            permissions: [PERMISSIONS.TENANT_OFFICE_MEMBER_ASSIGN],
          }),
        },
      );
      expect(officeRoleRes.status).toBe(403);
      expect(((await officeRoleRes.json()) as { error: { code: string } }).error.code).toBe(
        'PERMISSION_SCOPE_INELIGIBLE',
      );
    });
  });

  describe('edge cases', () => {
    it('supports null primary roleId on membership and office assignment and resolves custom roles', async () => {
      const { owner, tenantId, officeId } = await seedTenantWithOwnerAndOffice();
      const staff = await createSignedInUser('staff@scope.test');

      const membership = await harness.container.tenancyRepo.insertMembership({
        tenantId,
        userId: staff.userId as never,
        email: 'staff@scope.test',
        name: 'Null Role Staff',
        roleId: null,
        status: 'active',
      });
      const assignment = await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId,
        officeId,
        membershipId: membership.id,
        roleId: null,
      });

      // Null role returns null in contracts
      const membersRes = await harness.app.request(`/api/v1/tenants/${tenantId}/members`, {
        headers: { cookie: owner.cookie },
      });
      expect(membersRes.status).toBe(200);
      const members = (await membersRes.json()) as Array<{
        email: string;
        officeAssignments: unknown[];
      }>;
      const staffSummary = members.find((m: { email: string }) => m.email === 'staff@scope.test');
      expect(staffSummary).toMatchObject({
        roleId: null,
        roleKey: null,
        roleName: null,
      });
      expect(staffSummary?.officeAssignments[0]).toMatchObject({
        roleId: null,
        roleKey: null,
        roleName: null,
      });

      // With no primary or custom role -> 403 on office route
      const deniedRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/offices/${officeId}`,
        { headers: { cookie: staff.cookie } },
      );
      expect(deniedRes.status).toBe(403);

      // Attach an office custom role -> authorized cleanly even with primary roleId = null
      const officeViewerRole = await harness.container.authzRepo.insertCustomRole({
        tenantId,
        officeId,
        scopeType: 'office',
        key: 'office-viewer',
        name: 'Office Viewer',
        permissions: [PERMISSIONS.OFFICE_PROFILE_READ],
      });
      await harness.container.tenancyRepo.attachOfficeAssignmentCustomRole({
        tenantId,
        officeId,
        assignmentId: assignment.id,
        roleId: officeViewerRole.id,
      });

      const allowedRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/offices/${officeId}`,
        { headers: { cookie: staff.cookie } },
      );
      expect(allowedRes.status).toBe(200);
      const detail = (await allowedRes.json()) as {
        effectiveRoleKey: string | null;
        customRoles: Array<{ key: string }>;
      };
      expect(detail.effectiveRoleKey).toBeNull();
      expect(detail.customRoles.map((r) => r.key)).toContain('office-viewer');
    });
  });

  describe('error cases', () => {
    it('denies tenant_owner without office assignment on office routes and excludes unassigned offices from mine', async () => {
      const { owner, tenantId, officeId } = await seedTenantWithOwnerAndOffice();

      const mineRes = await harness.app.request(`/api/v1/tenants/${tenantId}/my-offices`, {
        headers: { cookie: owner.cookie },
      });
      expect(mineRes.status).toBe(200);
      const mine = (await mineRes.json()) as Array<Record<string, unknown>>;
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        assignmentId: null,
        effectiveRoleKey: null,
        permissions: [],
      });

      const officeRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/offices/${officeId}`,
        { headers: { cookie: owner.cookie } },
      );
      expect(officeRes.status).toBe(403);

      const modulesRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/offices/${officeId}/modules`,
        { headers: { cookie: owner.cookie } },
      );
      expect(modulesRes.status).toBe(403);
    });

    it('denies office_owner on tenant routes', async () => {
      const { roles, tenantId, officeId } = await seedTenantWithOwnerAndOffice();
      const officeUser = await createSignedInUser('office-only@scope.test');

      const membership = await harness.container.tenancyRepo.insertMembership({
        tenantId,
        userId: officeUser.userId as never,
        email: 'office-only@scope.test',
        name: 'Office Only',
        roleId: null,
        status: 'active',
      });
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId,
        officeId,
        membershipId: membership.id,
        roleId: roles.office_owner,
      });

      const membersRes = await harness.app.request(`/api/v1/tenants/${tenantId}/members`, {
        headers: { cookie: officeUser.cookie },
      });
      expect(membersRes.status).toBe(403);

      const createOfficeRes = await harness.app.request(`/api/v1/tenants/${tenantId}/offices`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: officeUser.cookie,
          origin: harness.env.WEB_PUBLIC_ORIGIN,
        },
        body: JSON.stringify({ name: 'Second', slug: 'second' }),
      });
      expect(createOfficeRes.status).toBe(403);
    });

    it('refuses ownerOnly permissions in custom roles with 403 PERMISSION_OWNER_ONLY and refuses cross-scope permissions', async () => {
      const { roles, owner, tenantId, ownerMembership, officeId } =
        await seedTenantWithOwnerAndOffice();

      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId,
        officeId,
        membershipId: ownerMembership.id,
        roleId: roles.office_owner,
      });

      for (const ownerKey of [
        PERMISSIONS.TENANT_OWNER_TRANSFER,
        PERMISSIONS.TENANT_OWNER_MANAGE,
        PERMISSIONS.TENANT_OFFICE_ASSIGN_OWNER,
        'office.delete',
      ]) {
        const res = await harness.app.request(`/api/v1/tenants/${tenantId}/roles`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: owner.cookie,
            origin: harness.env.WEB_PUBLIC_ORIGIN,
          },
          body: JSON.stringify({
            key: `bad-${ownerKey.replace(/\./g, '-')}`,
            name: 'Bad Owner Role',
            scopeType: 'tenant',
            permissions: [ownerKey],
          }),
        });
        expect(res.status).toBe(403);
        const err = (await res.json()) as { error: { code: string } };
        expect(err.error.code).toBe('PERMISSION_OWNER_ONLY');
      }

      for (const officeOwnerKey of [
        PERMISSIONS.OFFICE_OWNER_TRANSFER,
        PERMISSIONS.OFFICE_OWNER_MANAGE,
      ]) {
        const res = await harness.app.request(
          `/api/v1/tenants/${tenantId}/offices/${officeId}/roles`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              cookie: owner.cookie,
              origin: harness.env.WEB_PUBLIC_ORIGIN,
            },
            body: JSON.stringify({
              key: `bad-${officeOwnerKey.replace(/\./g, '-')}`,
              name: 'Bad Office Owner Role',
              permissions: [officeOwnerKey],
            }),
          },
        );
        expect(res.status).toBe(403);
        const err = (await res.json()) as { error: { code: string } };
        expect(err.error.code).toBe('PERMISSION_OWNER_ONLY');
      }

      // Cross-scope: office.module.read in tenant custom role -> 403 PERMISSION_SCOPE_INELIGIBLE
      const crossTenantRes = await harness.app.request(`/api/v1/tenants/${tenantId}/roles`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: owner.cookie,
          origin: harness.env.WEB_PUBLIC_ORIGIN,
        },
        body: JSON.stringify({
          key: 'cross-tenant',
          name: 'Cross Tenant',
          scopeType: 'tenant',
          permissions: [PERMISSIONS.OFFICE_MODULE_READ],
        }),
      });
      expect(crossTenantRes.status).toBe(403);
      expect(((await crossTenantRes.json()) as { error: { code: string } }).error.code).toBe(
        'PERMISSION_SCOPE_INELIGIBLE',
      );

      // Cross-scope: tenant.read in office custom role -> 403 PERMISSION_SCOPE_INELIGIBLE
      const crossOfficeRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/offices/${officeId}/roles`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: owner.cookie,
            origin: harness.env.WEB_PUBLIC_ORIGIN,
          },
          body: JSON.stringify({
            key: 'cross-office',
            name: 'Cross Office',
            permissions: [PERMISSIONS.TENANT_READ],
          }),
        },
      );
      expect(crossOfficeRes.status).toBe(403);
      expect(((await crossOfficeRes.json()) as { error: { code: string } }).error.code).toBe(
        'PERMISSION_SCOPE_INELIGIBLE',
      );
    });

    it('refuses built-in office_owner and tenant_owner on ordinary assignment, invitation, role-update, and custom-role routes', async () => {
      const { roles, owner, tenantId, ownerMembership, officeId } =
        await seedTenantWithOwnerAndOffice();
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId,
        officeId,
        membershipId: ownerMembership.id,
        roleId: roles.office_owner,
      });

      const targetUser = await createSignedInUser('target@scope.test');
      const targetMembership = await harness.container.tenancyRepo.insertMembership({
        tenantId,
        userId: targetUser.userId as never,
        email: 'target@scope.test',
        name: 'Target Member',
        roleId: null,
        status: 'active',
      });
      const existingAssignment = await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId,
        officeId,
        membershipId: targetMembership.id,
        roleId: null,
      });

      const headers = {
        'content-type': 'application/json',
        cookie: owner.cookie,
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      };

      const secondUser = await createSignedInUser('second@scope.test');
      await harness.container.tenancyRepo.insertMembership({
        tenantId,
        userId: secondUser.userId as never,
        email: 'second@scope.test',
        name: 'Second Member',
        roleId: null,
        status: 'active',
      });

      // 1. POST /offices/:officeId/members with office_owner -> 403 OWNER_ROLE_ASSIGNMENT_FORBIDDEN
      const assignRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/offices/${officeId}/members`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ email: 'second@scope.test', roleId: roles.office_owner }),
        },
      );
      expect(assignRes.status).toBe(403);
      expect(((await assignRes.json()) as { error: { code: string } }).error.code).toBe(
        'OWNER_ROLE_ASSIGNMENT_FORBIDDEN',
      );

      // 2. PATCH /offices/:officeId/members/:assignmentId with office_owner -> 403 OWNER_ROLE_ASSIGNMENT_FORBIDDEN
      const patchAssignRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/offices/${officeId}/members/${existingAssignment.id}`,
        {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ roleId: roles.office_owner }),
        },
      );
      expect(patchAssignRes.status).toBe(403);
      expect(((await patchAssignRes.json()) as { error: { code: string } }).error.code).toBe(
        'OWNER_ROLE_ASSIGNMENT_FORBIDDEN',
      );

      // 3. POST /offices/:officeId/members/:assignmentId/custom-roles with office_owner -> 422 VALIDATION_ERROR
      const attachOfficeRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/offices/${officeId}/members/${existingAssignment.id}/custom-roles`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ roleId: roles.office_owner }),
        },
      );
      expect(attachOfficeRes.status).toBe(422);

      // 4. POST /invitations with officeRoleId: office_owner -> 403 OWNER_ROLE_ASSIGNMENT_FORBIDDEN
      const tenantHelper = await harness.container.authzRepo.insertCustomRole({
        tenantId: asTenantId(tenantId),
        officeId: null,
        scopeType: 'tenant',
        key: 'tenant-helper',
        name: 'Tenant Helper',
        permissions: ['tenant.read'],
      });
      const inviteOfficeOwnerRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/invitations`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            email: 'invited-owner@scope.test',
            roleId: tenantHelper.id,
            officeId,
            officeRoleId: roles.office_owner,
          }),
        },
      );
      expect(inviteOfficeOwnerRes.status).toBe(403);
      expect(((await inviteOfficeOwnerRes.json()) as { error: { code: string } }).error.code).toBe(
        'OWNER_ROLE_ASSIGNMENT_FORBIDDEN',
      );

      // 5. PATCH /members/:membershipId/role with tenant_owner -> 403 OWNER_ROLE_ASSIGNMENT_FORBIDDEN
      const patchMemberRoleRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/members/${targetMembership.id}/role`,
        {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ roleId: roles.tenant_owner }),
        },
      );
      expect(patchMemberRoleRes.status).toBe(403);
      expect(((await patchMemberRoleRes.json()) as { error: { code: string } }).error.code).toBe(
        'OWNER_ROLE_ASSIGNMENT_FORBIDDEN',
      );

      // 6. POST /members/:membershipId/custom-roles with tenant_owner -> 422 VALIDATION_ERROR
      const attachTenantRes = await harness.app.request(
        `/api/v1/tenants/${tenantId}/members/${targetMembership.id}/custom-roles`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ roleId: roles.tenant_owner }),
        },
      );
      expect(attachTenantRes.status).toBe(422);
    });
  });
});
