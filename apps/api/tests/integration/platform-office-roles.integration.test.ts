import { ApiErrorSchema, PermissionCatalogItemDtoSchema, RoleDtoSchema } from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { asUserId } from '../../src/modules/authn/index.js';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { asOfficeId, asTenantId, PERMISSIONS } from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
import { offices } from '../../src/modules/tenancy/infrastructure/schema.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'PlatformPassword#2026!';
type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

const RoleListSchema = z.array(RoleDtoSchema);

describe('Platform office role routes (ADR-0011 §5, #142)', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness?.close();
  });

  function req(cookie: string, method: Method, path: string, body?: unknown) {
    return harness.app.request(path, {
      method,
      headers: {
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(cookie ? { cookie } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  async function expectError(res: Response, status: number, code: string) {
    const { error } = ApiErrorSchema.parse(await res.json());
    expect({ status: res.status, code: error.code }).toEqual({ status, code });
  }

  async function signInUser(email: string, name: string) {
    const { userDirectory, passwordHasher } = harness.container;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name,
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    const signInRes = await req('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    expect(signInRes.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(signInRes);
    return { userId: user.id, cookie: jar.toHeader() };
  }

  async function seedSuperAdmin() {
    const email = 'admin@qrew.test';
    const user = await signInUser(email, 'Super Admin');
    await harness.container.db
      .update(authUsers)
      .set({ twoFactorEnabled: true })
      .where(eq(authUsers.id, user.userId));
    await harness.container.bootstrapSuperAdmin.execute({ email });
    return user;
  }

  /** An office with its owner and one more tenant member who is not in the office yet. */
  async function seedOffice(slug = 'acme') {
    const { authzRepo, tenancyRepo } = harness.container;
    const systemRoles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: `Tenant ${slug}`, slug });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'Main Office',
      slug: 'main',
    });
    const addMember = async (name: string, roleId: string | null) => {
      const email = `${name}@${slug}.test`;
      const user = await signInUser(email, name);
      const membership = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: asUserId(user.userId),
        email,
        name,
        roleId,
      });
      return { ...user, membershipId: membership.id };
    };
    const owner = await addMember('owner', systemRoles.tenant_owner);
    await tenancyRepo.insertOfficeAssignment({
      tenantId: tenant.id,
      officeId: office.id,
      membershipId: owner.membershipId,
      roleId: systemRoles.office_owner,
    });
    const staff = await addMember('staff', null);
    const officePath = `/api/v1/tenants/${tenant.id}/offices/${office.id}`;
    return {
      tenant,
      office,
      owner,
      staff,
      systemRoles,
      officePath,
      platformPath: `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/roles`,
    };
  }

  /** Grants `roles` without enabling it (nor `office_config`). */
  async function grantRoles(tenantId: string, officeId: string) {
    const { officeModuleRepo } = harness.container;
    await officeModuleRepo.grantTenantModule({
      tenantId: asTenantId(tenantId),
      moduleKey: 'roles',
      grantedBy: null,
    });
    await officeModuleRepo.grantOfficeModule({
      tenantId: asTenantId(tenantId),
      officeId: asOfficeId(officeId),
      moduleKey: 'roles',
      grantedBy: null,
    });
  }

  async function seedGranted() {
    const admin = await seedSuperAdmin();
    const seeded = await seedOffice();
    await grantRoles(seeded.tenant.id, seeded.office.id);
    // The office itself adds people, which needs the members module on.
    await harness.container.officeModuleRepo.enableModule({
      tenantId: asTenantId(seeded.tenant.id),
      officeId: asOfficeId(seeded.office.id),
      moduleKey: 'members',
      enabledBy: null,
    });
    return { admin, ...seeded };
  }

  async function createRole(cookie: string, path: string, permissions: string[]) {
    const res = await req(cookie, 'POST', path, { key: 'clerk', name: 'Clerk', permissions });
    expect(res.status).toBe(201);
    return RoleDtoSchema.parse(await res.json());
  }

  describe('happy paths', () => {
    it('creates a role while roles is only granted, and the office assigns it', async () => {
      const { admin, staff, owner, officePath, platformPath } = await seedGranted();

      const role = await createRole(admin.cookie, platformPath, [PERMISSIONS.OFFICE_ROLE_READ]);

      const assignRes = await req(owner.cookie, 'POST', `${officePath}/members`, {
        membershipId: staff.membershipId,
        roleId: role.id,
      });
      expect(assignRes.status).toBe(201);
      expect((await req(staff.cookie, 'GET', `${officePath}/roles`)).status).toBe(200);

      const listRes = await req(admin.cookie, 'GET', platformPath);
      expect(listRes.status).toBe(200);
      const keys = RoleListSchema.parse(await listRes.json()).map((r) => r.key);
      expect(keys).toEqual(expect.arrayContaining(['office_owner', 'clerk']));
    });

    it('lists only the permissions an office role may hold', async () => {
      const { admin, platformPath } = await seedGranted();

      const res = await req(admin.cookie, 'GET', `${platformPath}/permissions`);
      expect(res.status).toBe(200);
      const items = z.array(PermissionCatalogItemDtoSchema).parse(await res.json());
      const keys = items.map((item) => item.key);
      expect(keys).toContain(PERMISSIONS.OFFICE_ROLE_CREATE);
      expect(keys).toContain(PERMISSIONS.SHARED_AUDIT_READ);
      expect(keys).not.toContain(PERMISSIONS.OFFICE_OWNER_TRANSFER);
      expect(new Set(items.map((item) => item.scopeType))).toEqual(new Set(['office', 'shared']));
    });

    it('renames and deletes a role, auditing each change with the admin name', async () => {
      const { admin, platformPath } = await seedGranted();
      // No delegation limit: the admin holds none of these keys in the office.
      const role = await createRole(admin.cookie, platformPath, [PERMISSIONS.OFFICE_ROLE_CREATE]);

      const patchRes = await req(admin.cookie, 'PATCH', `${platformPath}/${role.id}`, {
        name: 'Senior Clerk',
      });
      expect(patchRes.status).toBe(200);
      expect(RoleDtoSchema.parse(await patchRes.json()).name).toBe('Senior Clerk');
      expect((await req(admin.cookie, 'DELETE', `${platformPath}/${role.id}`)).status).toBe(200);

      const logs = await harness.container.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.targetId, role.id));
      expect(logs.map((log) => log.action).sort()).toEqual([
        'role.created',
        'role.deleted',
        'role.updated',
      ]);
      for (const log of logs) {
        expect(log.scopeType).toBe('platform');
        expect(log.actorUserId).toBe(admin.userId);
        expect(log.metadata).toMatchObject({ actorName: 'Super Admin' });
      }
    });
  });

  describe('edge cases', () => {
    it('changes what members of a role in use may do on their next request', async () => {
      const { admin, staff, owner, officePath, platformPath } = await seedGranted();
      const role = await createRole(admin.cookie, platformPath, [PERMISSIONS.OFFICE_ROLE_READ]);
      await req(owner.cookie, 'POST', `${officePath}/members`, {
        membershipId: staff.membershipId,
        roleId: role.id,
      });
      expect((await req(staff.cookie, 'GET', `${officePath}/audit-logs`)).status).toBe(403);

      const patchRes = await req(admin.cookie, 'PATCH', `${platformPath}/${role.id}`, {
        permissions: [PERMISSIONS.SHARED_AUDIT_READ],
      });
      expect(patchRes.status).toBe(200);

      expect((await req(staff.cookie, 'GET', `${officePath}/audit-logs`)).status).toBe(200);
      expect((await req(staff.cookie, 'GET', `${officePath}/roles`)).status).toBe(403);
      await expectError(
        await req(admin.cookie, 'DELETE', `${platformPath}/${role.id}`),
        409,
        'ROLE_IN_USE',
      );
    });
  });

  describe('error cases', () => {
    it('refuses owner-only and tenant keys on create and update', async () => {
      const { admin, platformPath } = await seedGranted();
      const role = await createRole(admin.cookie, platformPath, []);
      const refused = [
        [PERMISSIONS.OFFICE_OWNER_TRANSFER, 'PERMISSION_OWNER_ONLY'],
        [PERMISSIONS.TENANT_ROLE_CREATE, 'PERMISSION_SCOPE_INELIGIBLE'],
      ] as const;

      for (const [permission, code] of refused) {
        const createRes = await req(admin.cookie, 'POST', platformPath, {
          key: 'sneaky',
          name: 'Sneaky',
          permissions: [permission],
        });
        await expectError(createRes, 403, code);
        const patchRes = await req(admin.cookie, 'PATCH', `${platformPath}/${role.id}`, {
          permissions: [permission],
        });
        await expectError(patchRes, 403, code);
      }
    });

    it('refuses to change or delete the built-in Office Owner role', async () => {
      const { admin, systemRoles, platformPath } = await seedGranted();
      const path = `${platformPath}/${systemRoles.office_owner}`;

      await expectError(
        await req(admin.cookie, 'PATCH', path, { name: 'Boss' }),
        403,
        'SYSTEM_ROLE_IMMUTABLE',
      );
      await expectError(await req(admin.cookie, 'DELETE', path), 403, 'SYSTEM_ROLE_IMMUTABLE');
    });

    it('refuses every route when roles is not granted', async () => {
      const admin = await seedSuperAdmin();
      const { platformPath, systemRoles } = await seedOffice();
      const rolePath = `${platformPath}/${systemRoles.office_owner}`;
      const calls = [
        ['GET', platformPath],
        ['GET', `${platformPath}/permissions`],
        ['POST', platformPath],
        ['PATCH', rolePath],
        ['DELETE', rolePath],
      ] as const;

      for (const [method, path] of calls) {
        await expectError(await req(admin.cookie, method, path), 403, 'MODULE_NOT_GRANTED');
      }
    });

    it('refuses customer accounts and anonymous callers', async () => {
      const { owner, platformPath } = await seedGranted();

      await expectError(await req(owner.cookie, 'GET', platformPath), 403, 'FORBIDDEN');
      const createRes = await req(owner.cookie, 'POST', platformPath, {
        key: 'clerk',
        name: 'Clerk',
        permissions: [],
      });
      await expectError(createRes, 403, 'FORBIDDEN');
      expect((await req('', 'GET', platformPath)).status).toBe(401);
    });

    it('does not reach the roles of a sibling office in the same tenant', async () => {
      const { admin, tenant, platformPath } = await seedGranted();
      const role = await createRole(admin.cookie, platformPath, []);
      const sibling = await harness.container.tenancyRepo.insertOffice({
        tenantId: tenant.id,
        name: 'Branch Office',
        slug: 'branch',
      });
      await grantRoles(tenant.id, sibling.id);
      const path = `/api/v1/platform/tenants/${tenant.id}/offices/${sibling.id}/roles/${role.id}`;

      await expectError(
        await req(admin.cookie, 'PATCH', path, { name: 'Taken' }),
        404,
        'ROLE_NOT_FOUND',
      );
      await expectError(await req(admin.cookie, 'DELETE', path), 404, 'ROLE_NOT_FOUND');
    });

    it('refuses to read or change the roles of an archived office', async () => {
      const { admin, office, platformPath } = await seedGranted();
      const role = await createRole(admin.cookie, platformPath, []);
      await harness.container.db
        .update(offices)
        .set({ status: 'archived' })
        .where(eq(offices.id, office.id));
      const rolePath = `${platformPath}/${role.id}`;

      const calls = [
        ['GET', platformPath, undefined],
        ['PATCH', rolePath, { name: 'Renamed' }],
        ['DELETE', rolePath, undefined],
      ] as const;
      for (const [method, path, body] of calls) {
        await expectError(await req(admin.cookie, method, path, body), 404, 'OFFICE_NOT_FOUND');
      }
    });

    it('does not reach the roles of another tenant', async () => {
      const { admin, platformPath } = await seedGranted();
      const role = await createRole(admin.cookie, platformPath, []);
      const other = await seedOffice('other');
      await grantRoles(other.tenant.id, other.office.id);

      await expectError(
        await req(admin.cookie, 'PATCH', `${other.platformPath}/${role.id}`, { name: 'Taken' }),
        404,
        'ROLE_NOT_FOUND',
      );
      const crossTenant = platformPath.replace(/offices\/[^/]+/, `offices/${other.office.id}`);
      await expectError(await req(admin.cookie, 'GET', crossTenant), 404, 'OFFICE_NOT_FOUND');
    });
  });
});
