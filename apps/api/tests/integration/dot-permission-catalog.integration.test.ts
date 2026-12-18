import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import {
  asTenantId,
  PLATFORM_ROLE_PERMISSIONS,
  SYSTEM_ROLE_DEFINITIONS,
  type SystemTenantRoleKey,
} from '../../src/modules/authz/index.js';
import { rolePermissions } from '../../src/modules/authz/infrastructure/schema.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const MIGRATION_PATH = path.resolve(
  import.meta.dirname,
  '../../drizzle/0020_backfill_dot_permission_grants.sql',
);

const ALL_NEW_DOT_KEYS = [
  'platform.read',
  'platform.member.add',
  'platform.member.assign_role',
  'platform.member.remove',
  'platform.tenant.read',
  'platform.tenant.manage',
  'tenant.read',
  'tenant.update',
  'office.create',
  'office.read',
  'office.profile.read',
  'office.profile.update',
  'office.settings.read',
  'office.settings.update',
] as const;

describe('Dot permission catalog migration & Phase 1 compatibility', () => {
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
    it('backfills Table A dot equivalents and office.settings.* onto system and custom roles while keeping colon keys', async () => {
      const { authzRepo, tenancyRepo, db } = harness.container;
      const systemRoles = await authzRepo.ensureSystemRolesSeeded();
      const tenant = await tenancyRepo.insertTenant({ name: 'Acme', slug: 'acme' });

      const customTenantRole = await authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: null,
        scopeType: 'tenant',
        key: 'legacy-tenant-mgr',
        name: 'Legacy Tenant Manager',
        permissions: [
          'tenant:read',
          'tenant:manage',
          'office:create',
          'office:list',
          'office:manage',
        ],
      });

      // Simulate a pre-migration database where system roles only had colon/pre-existing keys.
      await db
        .delete(rolePermissions)
        .where(inArray(rolePermissions.permission, [...ALL_NEW_DOT_KEYS]));

      await db.execute(sql.raw(migrationSql));

      for (const roleKey of Object.keys(systemRoles) as SystemTenantRoleKey[]) {
        const stored = await getPermissionsForRole(systemRoles[roleKey]);
        const expected = [...new Set(SYSTEM_ROLE_DEFINITIONS[roleKey].permissions)].sort();
        expect(stored, `System role ${roleKey}`).toEqual(expected);
      }

      const customPerms = await getPermissionsForRole(customTenantRole.id);
      expect(customPerms).toEqual(
        [
          'office.create',
          'office.profile.update',
          'office.read',
          'office.settings.read',
          'office.settings.update',
          'office:create',
          'office:list',
          'office:manage',
          'tenant.read',
          'tenant.update',
          'tenant:manage',
          'tenant:read',
        ].sort(),
      );

      // Platform roles are evaluated from policy.ts; verify they still hold colon + dot keys.
      expect(PLATFORM_ROLE_PERMISSIONS.super_admin).toContain('platform:status:read');
      expect(PLATFORM_ROLE_PERMISSIONS.super_admin).toContain('platform.read');
    });

    it('allows a user with only a colon key to pass existing colon-guarded routes', async () => {
      const { authzRepo, tenancyRepo } = harness.container;
      const tenant = await tenancyRepo.insertTenant({ name: 'Beta', slug: 'beta' });
      await tenancyRepo.insertOffice({ tenantId: tenant.id, name: 'HQ', slug: 'hq' });

      const colonOnlyRole = await authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: null,
        scopeType: 'tenant',
        key: 'colon-office-lister',
        name: 'Colon Office Lister',
        permissions: ['office:list'],
      });

      const user = await signInVerifiedUser('colon@beta.test');
      await tenancyRepo.insertMembership({
        tenantId: asTenantId(tenant.id),
        userId: asUserId(user.userId),
        email: 'colon@beta.test',
        name: 'Colon User',
        roleId: colonOnlyRole.id,
      });

      const res = await harness.app.request(`/api/v1/tenants/${tenant.id}/offices`, {
        headers: { cookie: user.cookie },
      });
      expect(res.status).toBe(200);
    });
  });

  describe('edge cases', () => {
    it('is idempotent when the backfill migration runs twice and does not widen office:read into office.settings.*', async () => {
      const { authzRepo, tenancyRepo, db } = harness.container;
      await authzRepo.ensureSystemRolesSeeded();
      const tenant = await tenancyRepo.insertTenant({ name: 'Gamma', slug: 'gamma' });
      const office = await tenancyRepo.insertOffice({
        tenantId: tenant.id,
        name: 'Branch',
        slug: 'branch',
      });

      const readOnlyOfficeRole = await authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: office.id,
        scopeType: 'office',
        key: 'legacy-office-reader',
        name: 'Legacy Office Reader',
        permissions: ['office:read'],
      });

      await db.execute(sql.raw(migrationSql));
      const countAfterFirst = await db.select().from(rolePermissions);
      const permsAfterFirst = await getPermissionsForRole(readOnlyOfficeRole.id);

      await db.execute(sql.raw(migrationSql));
      const countAfterSecond = await db.select().from(rolePermissions);
      const permsAfterSecond = await getPermissionsForRole(readOnlyOfficeRole.id);

      expect(countAfterSecond).toHaveLength(countAfterFirst.length);
      expect(permsAfterSecond).toEqual(permsAfterFirst);
      expect(permsAfterSecond).toEqual(['office.profile.read', 'office:read']);
    });
  });

  describe('error cases', () => {
    it('still requires the colon key on existing colon-guarded routes in Phase 1', async () => {
      const { authzRepo, tenancyRepo } = harness.container;
      const tenant = await tenancyRepo.insertTenant({ name: 'Delta', slug: 'delta' });
      await tenancyRepo.insertOffice({ tenantId: tenant.id, name: 'Main', slug: 'main' });

      const dotOnlyRole = await authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: null,
        scopeType: 'tenant',
        key: 'dot-office-lister',
        name: 'Dot Office Lister',
        permissions: ['office.read'],
      });

      const user = await signInVerifiedUser('dot@delta.test');
      await tenancyRepo.insertMembership({
        tenantId: asTenantId(tenant.id),
        userId: asUserId(user.userId),
        email: 'dot@delta.test',
        name: 'Dot User',
        roleId: dotOnlyRole.id,
      });

      const res = await harness.app.request(`/api/v1/tenants/${tenant.id}/offices`, {
        headers: { cookie: user.cookie },
      });
      expect(res.status).toBe(403);
    });
  });
});
