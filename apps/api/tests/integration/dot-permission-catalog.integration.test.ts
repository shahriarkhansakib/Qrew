import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import {
  asOfficeId,
  asTenantId,
  PERMISSION_CATALOG,
  PLATFORM_ROLE_PERMISSIONS,
  SYSTEM_ROLE_DEFINITIONS,
  type SystemTenantRoleKey,
} from '../../src/modules/authz/index.js';
import { permissions, rolePermissions } from '../../src/modules/authz/infrastructure/schema.js';
import { generateId } from '../../src/shared/id.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const MIGRATION_PATH = path.resolve(
  import.meta.dirname,
  '../../drizzle/0021_retire_colon_permissions.sql',
);

const RETIRED_COLON_KEYS = [
  'platform:status:read',
  'platform:admins:manage',
  'platform:tenants:read',
  'platform:tenants:manage',
  'tenant:read',
  'tenant:manage',
  'office:create',
  'office:list',
  'office:read',
  'office:manage',
] as const;

describe('Dot permission catalog migration & Phase 2 retirement', () => {
  let harness: TestHarness;
  let migrationSql: string;

  beforeAll(async () => {
    harness = await createTestHarness();
    migrationSql = await readFile(MIGRATION_PATH, 'utf8');
  });

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness.close();
  });

  async function signInVerifiedUser(email: string): Promise<{ userId: string; cookie: string }> {
    const { userDirectory, passwordHasher } = harness.container;
    const password = 'Password#2026!';
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name: email,
      passwordHash: await passwordHasher.hash(password),
    });
    const res = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: harness.env.WEB_PUBLIC_ORIGIN },
      body: JSON.stringify({ email, password }),
    });
    expect(res.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(res);
    return { userId: user.id, cookie: jar.toHeader() };
  }

  async function getPermissionsForRole(roleId: string): Promise<string[]> {
    const rows = await harness.container.db
      .select({ permission: rolePermissions.permission })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, roleId));
    return rows.map((r) => r.permission).sort();
  }

  describe('happy paths', () => {
    it('seeds system roles with dot-only keys and returns zero colon keys from GET /api/v1/permissions', async () => {
      const { authzRepo, tenancyRepo } = harness.container;
      const systemRoles = await authzRepo.ensureSystemRolesSeeded();
      const tenant = await tenancyRepo.insertTenant({ name: 'Acme', slug: 'acme' });

      for (const roleKey of Object.keys(systemRoles) as SystemTenantRoleKey[]) {
        const stored = await getPermissionsForRole(systemRoles[roleKey]);
        const expected = [...new Set(SYSTEM_ROLE_DEFINITIONS[roleKey].permissions)].sort();
        expect(stored, `System role ${roleKey}`).toEqual(expected);
        for (const perm of stored) {
          expect(perm).not.toContain(':');
        }
      }

      for (const perm of PLATFORM_ROLE_PERMISSIONS.super_admin) {
        expect(perm).not.toContain(':');
      }
      for (const perm of PLATFORM_ROLE_PERMISSIONS.platform_admin) {
        expect(perm).not.toContain(':');
      }

      const owner = await signInVerifiedUser('owner@acme.test');
      await tenancyRepo.insertMembership({
        tenantId: asTenantId(tenant.id),
        userId: asUserId(owner.userId),
        email: 'owner@acme.test',
        name: 'Owner',
        roleId: systemRoles.tenant_owner,
      });

      const catalogRes = await harness.app.request('/api/v1/permissions', {
        headers: { cookie: owner.cookie },
      });
      expect(catalogRes.status).toBe(200);
      const catalogBody = (await catalogRes.json()) as Array<{ key: string }>;
      expect(catalogBody.length).toBeGreaterThan(0);
      for (const item of catalogBody) {
        expect(item.key).not.toContain(':');
      }
    });

    it('replaces a stored permission text that names a key, which seeding alone never does', async () => {
      const { authzRepo, db } = harness.container;
      await authzRepo.ensureSystemRolesSeeded();
      const current = PERMISSION_CATALOG.find((p) => p.key === 'office.member.update')?.description;
      const storedText = async () =>
        (await authzRepo.listPermissionCatalog()).find((p) => p.key === 'office.member.update')
          ?.description;
      const old = 'A role change also requires office.member.assign_role.';
      await db
        .update(permissions)
        .set({ description: old })
        .where(eq(permissions.key, 'office.member.update'));
      expect(await storedText()).toBe(old);

      const textMigration = await readFile(
        path.resolve(import.meta.dirname, '../../drizzle/0042_permission_text_without_key.sql'),
        'utf8',
      );
      await db.execute(sql.raw(textMigration));

      expect(await storedText()).toBe(current);
    });

    it('allows guarded tenant and office routes with dot keys', async () => {
      const { authzRepo, tenancyRepo } = harness.container;
      const tenant = await tenancyRepo.insertTenant({ name: 'Beta', slug: 'beta' });
      const office = await tenancyRepo.insertOffice({
        tenantId: tenant.id,
        name: 'HQ',
        slug: 'hq',
      });

      const dotTenantRole = await authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: null,
        scopeType: 'tenant',
        key: 'dot-office-lister',
        name: 'Dot Office Lister',
        permissions: ['office.read'],
      });
      const dotOfficeRole = await authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(office.id),
        scopeType: 'office',
        key: 'dot-office-reader',
        name: 'Dot Office Reader',
        permissions: ['office.profile.read'],
      });

      const user = await signInVerifiedUser('dot@beta.test');
      const membership = await tenancyRepo.insertMembership({
        tenantId: asTenantId(tenant.id),
        userId: asUserId(user.userId),
        email: 'dot@beta.test',
        name: 'Dot User',
        roleId: dotTenantRole.id,
      });
      await tenancyRepo.insertOfficeAssignment({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(office.id),
        membershipId: membership.id,
        roleId: dotOfficeRole.id,
      });

      const listRes = await harness.app.request(`/api/v1/tenants/${tenant.id}/offices`, {
        headers: { cookie: user.cookie },
      });
      expect(listRes.status).toBe(200);

      const detailRes = await harness.app.request(
        `/api/v1/tenants/${tenant.id}/offices/${office.id}`,
        { headers: { cookie: user.cookie } },
      );
      expect(detailRes.status).toBe(200);
    });
  });

  describe('edge cases', () => {
    it('retires colon grants on custom roles while preserving dot equivalents and is idempotent', async () => {
      const { authzRepo, tenancyRepo, db } = harness.container;
      await authzRepo.ensureSystemRolesSeeded();
      const tenant = await tenancyRepo.insertTenant({ name: 'Gamma', slug: 'gamma' });
      const office = await tenancyRepo.insertOffice({
        tenantId: tenant.id,
        name: 'Branch',
        slug: 'branch',
      });

      // Create empty custom roles and insert legacy colon rows directly in DB to simulate pre-0021 state.
      const legacyTenantRole = await authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: null,
        scopeType: 'tenant',
        key: 'legacy-tenant-mgr',
        name: 'Legacy Tenant Manager',
        permissions: [],
      });
      const legacyOfficeRole = await authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: office.id,
        scopeType: 'office',
        key: 'legacy-office-reader',
        name: 'Legacy Office Reader',
        permissions: [],
      });

      await db.insert(rolePermissions).values([
        { id: generateId(), roleId: legacyTenantRole.id, permission: 'tenant:read' },
        { id: generateId(), roleId: legacyTenantRole.id, permission: 'tenant:manage' },
        { id: generateId(), roleId: legacyTenantRole.id, permission: 'office:create' },
        { id: generateId(), roleId: legacyTenantRole.id, permission: 'office:list' },
        { id: generateId(), roleId: legacyTenantRole.id, permission: 'office:manage' },
        { id: generateId(), roleId: legacyOfficeRole.id, permission: 'office:read' },
      ]);

      await db
        .insert(permissions)
        .values({
          id: generateId(),
          catalogCode: 'SYS_000007',
          key: 'office:read',
          scopeType: 'office',
          moduleKey: 'Tenancy',
          description: 'Legacy colon key',
          isActive: true,
        })
        .onConflictDoNothing();

      await db.execute(sql.raw(migrationSql));
      const countAfterFirst = await db.select().from(rolePermissions);
      const tenantPermsFirst = await getPermissionsForRole(legacyTenantRole.id);
      const officePermsFirst = await getPermissionsForRole(legacyOfficeRole.id);

      await db.execute(sql.raw(migrationSql));
      const countAfterSecond = await db.select().from(rolePermissions);
      const tenantPermsSecond = await getPermissionsForRole(legacyTenantRole.id);
      const officePermsSecond = await getPermissionsForRole(legacyOfficeRole.id);

      expect(countAfterSecond).toHaveLength(countAfterFirst.length);
      expect(tenantPermsSecond).toEqual(tenantPermsFirst);
      expect(tenantPermsSecond).toEqual([
        'office.create',
        'office.profile.update',
        'office.read',
        'office.settings.read',
        'office.settings.update',
        'tenant.read',
        'tenant.update',
      ]);
      expect(officePermsSecond).toEqual(officePermsFirst);
      expect(officePermsSecond).toEqual(['office.profile.read']);

      const remainingColonGrants = await db
        .select()
        .from(rolePermissions)
        .where(inArray(rolePermissions.permission, [...RETIRED_COLON_KEYS]));
      expect(remainingColonGrants).toHaveLength(0);

      const remainingColonCatalog = await db
        .select()
        .from(permissions)
        .where(inArray(permissions.key, [...RETIRED_COLON_KEYS]));
      expect(remainingColonCatalog).toHaveLength(0);
    });
  });

  describe('error cases', () => {
    it('refuses requests with 403 when a role holds only a retired colon grant', async () => {
      const { authzRepo, tenancyRepo, db } = harness.container;
      const tenant = await tenancyRepo.insertTenant({ name: 'Delta', slug: 'delta' });
      const office = await tenancyRepo.insertOffice({
        tenantId: tenant.id,
        name: 'Main',
        slug: 'main',
      });

      const colonOnlyRole = await authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: null,
        scopeType: 'tenant',
        key: 'colon-only-role',
        name: 'Colon Only Role',
        permissions: [],
      });
      await db.insert(rolePermissions).values([
        { id: generateId(), roleId: colonOnlyRole.id, permission: 'office:list' },
        { id: generateId(), roleId: colonOnlyRole.id, permission: 'office:read' },
      ]);

      const user = await signInVerifiedUser('colon@delta.test');
      await tenancyRepo.insertMembership({
        tenantId: asTenantId(tenant.id),
        userId: asUserId(user.userId),
        email: 'colon@delta.test',
        name: 'Colon User',
        roleId: colonOnlyRole.id,
      });

      const listRes = await harness.app.request(`/api/v1/tenants/${tenant.id}/offices`, {
        headers: { cookie: user.cookie },
      });
      expect(listRes.status).toBe(403);

      const detailRes = await harness.app.request(
        `/api/v1/tenants/${tenant.id}/offices/${office.id}`,
        { headers: { cookie: user.cookie } },
      );
      expect(detailRes.status).toBe(403);
    });

    it('rejects retired colon keys and unknown keys with 422 VALIDATION_ERROR on custom role creation', async () => {
      const { authzRepo, tenancyRepo } = harness.container;
      const systemRoles = await authzRepo.ensureSystemRolesSeeded();
      const tenant = await tenancyRepo.insertTenant({ name: 'Echo', slug: 'echo' });

      const owner = await signInVerifiedUser('owner@echo.test');
      await tenancyRepo.insertMembership({
        tenantId: asTenantId(tenant.id),
        userId: asUserId(owner.userId),
        email: 'owner@echo.test',
        name: 'Owner',
        roleId: systemRoles.tenant_owner,
      });

      const retiredKeyRes = await harness.app.request(`/api/v1/tenants/${tenant.id}/roles`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.cookie,
        },
        body: JSON.stringify({
          key: 'bad-colon-role',
          name: 'Bad Colon Role',
          scopeType: 'tenant',
          permissions: ['office:list'],
        }),
      });
      expect(retiredKeyRes.status).toBe(422);

      const unknownKeyRes = await harness.app.request(`/api/v1/tenants/${tenant.id}/roles`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.cookie,
        },
        body: JSON.stringify({
          key: 'bad-unknown-role',
          name: 'Bad Unknown Role',
          scopeType: 'tenant',
          permissions: ['office.nonexistent.read'],
        }),
      });
      expect(unknownKeyRes.status).toBe(422);
    });
  });
});
