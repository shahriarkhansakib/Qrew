import {
  ApiErrorSchema,
  PlatformOfficeModulesDtoSchema,
  PlatformTenantModulesDtoSchema,
} from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { PERMISSIONS } from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
import {
  officeModuleGrants,
  officeModules,
} from '../../src/modules/tenancy/infrastructure/schema.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'PlatformPassword#2026!';

describe('Platform module grants & dependency checks (#82)', () => {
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

  async function signInUser(email: string, name: string, isAdmin = false) {
    const { userDirectory, passwordHasher } = harness.container;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name,
      passwordHash: await passwordHasher.hash(PASSWORD),
    });

    const signInRes = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(signInRes.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(signInRes);

    if (isAdmin) {
      await harness.container.db
        .update(authUsers)
        .set({ twoFactorEnabled: true })
        .where(eq(authUsers.id, user.id));
      await harness.container.bootstrapSuperAdmin.execute({ email });
    }

    return { userId: user.id, cookie: jar.toHeader() };
  }

  async function seedShop(slug = 'acme') {
    const { authzRepo, tenancyRepo } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: `Shop ${slug}`, slug });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'Main Office',
      slug: 'main',
    });
    const owner = await signInUser(`owner@${slug}.test`, 'Owner', false);
    const membership = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: asUserId(owner.userId),
      email: `owner@${slug}.test`,
      name: 'Owner',
      roleId: roles.tenant_owner,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: tenant.id,
      officeId: office.id,
      membershipId: membership.id,
      roleId: roles.office_owner,
    });
    return { roles, tenant, office, ownerCookie: owner.cookie };
  }

  function request(cookie: string, method: string, path: string, body?: unknown) {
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

  describe('happy paths', () => {
    it('grants tenant and office modules (enable-by-default), records audit logs, and allows tenant toggle when enabled', async () => {
      const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
      const { tenant, office, ownerCookie } = await seedShop();

      const tenantRes = await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/modules`,
        {
          granted: ['products', 'inventory', 'clients', 'office_config'],
          allowModuleToggle: true,
        },
      );
      expect(tenantRes.status).toBe(200);
      expect(PlatformTenantModulesDtoSchema.parse(await tenantRes.json())).toEqual({
        tenantId: tenant.id,
        allowModuleToggle: true,
        granted: ['clients', 'inventory', 'office_config', 'products'],
      });

      const officeRes = await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
        {
          granted: ['products', 'inventory', 'office_config'],
        },
      );
      expect(officeRes.status).toBe(200);
      expect(PlatformOfficeModulesDtoSchema.parse(await officeRes.json())).toEqual({
        tenantId: tenant.id,
        officeId: office.id,
        tenantGranted: ['clients', 'inventory', 'office_config', 'products'],
        granted: ['inventory', 'office_config', 'products'],
        enabled: ['inventory', 'office_config', 'products'],
      });

      const getTenant = await request(
        admin.cookie,
        'GET',
        `/api/v1/platform/tenants/${tenant.id}/modules`,
      );
      expect(getTenant.status).toBe(200);
      expect(PlatformTenantModulesDtoSchema.parse(await getTenant.json()).granted).toEqual([
        'clients',
        'inventory',
        'office_config',
        'products',
      ]);

      const getOffice = await request(
        admin.cookie,
        'GET',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
      );
      expect(getOffice.status).toBe(200);
      expect(PlatformOfficeModulesDtoSchema.parse(await getOffice.json()).enabled).toEqual([
        'inventory',
        'office_config',
        'products',
      ]);

      const logs = await harness.container.db
        .select({ action: auditLogs.action })
        .from(auditLogs)
        .where(eq(auditLogs.tenantId, tenant.id));
      expect(logs.map((l) => l.action)).toEqual(
        expect.arrayContaining([
          'tenant.module.granted',
          'tenant.module_toggle.updated',
          'office.module.granted',
          'office.module.enabled',
        ]),
      );

      // Tenant owner can toggle within office grants when allowModuleToggle is true
      const disableInv = await request(
        ownerCookie,
        'DELETE',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/inventory`,
      );
      expect(disableInv.status).toBe(200);
      const enableInv = await request(
        ownerCookie,
        'PUT',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/inventory`,
      );
      expect(enableInv.status).toBe(200);
    });

    it('grants office.theme.* and office.dashboard_config.* to office_owner and not tenant_owner', async () => {
      const { roles } = await seedShop('roles');
      const { authzRepo } = harness.container;

      const officeOwnerPerms =
        (await authzRepo.findRoleWithPermissions(roles.office_owner))?.permissions ?? [];
      expect(officeOwnerPerms).toContain(PERMISSIONS.OFFICE_THEME_READ);
      expect(officeOwnerPerms).toContain(PERMISSIONS.OFFICE_THEME_UPDATE);
      expect(officeOwnerPerms).toContain(PERMISSIONS.OFFICE_DASHBOARD_CONFIG_READ);
      expect(officeOwnerPerms).toContain(PERMISSIONS.OFFICE_DASHBOARD_CONFIG_UPDATE);

      const tenantOwnerPerms =
        (await authzRepo.findRoleWithPermissions(roles.tenant_owner))?.permissions ?? [];
      expect(tenantOwnerPerms).not.toContain(PERMISSIONS.OFFICE_THEME_READ);
      expect(tenantOwnerPerms).not.toContain(PERMISSIONS.OFFICE_DASHBOARD_CONFIG_READ);
    });
  });

  describe('edge cases', () => {
    it('cascades batch-revoking products and inventory together from tenant to office grants and enabled rows', async () => {
      const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
      const { tenant, office } = await seedShop('cascade');

      await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, {
        granted: ['products', 'inventory', 'clients'],
      });
      await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
        {
          granted: ['products', 'inventory', 'clients'],
        },
      );

      const revokeRes = await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/modules`,
        {
          granted: ['clients'],
        },
      );
      expect(revokeRes.status).toBe(200);

      expect(
        await harness.container.db
          .select({ moduleKey: officeModuleGrants.moduleKey })
          .from(officeModuleGrants)
          .where(eq(officeModuleGrants.officeId, office.id)),
      ).toEqual([{ moduleKey: 'clients' }]);

      expect(
        await harness.container.db
          .select({ moduleKey: officeModules.moduleKey })
          .from(officeModules)
          .where(eq(officeModules.officeId, office.id)),
      ).toEqual([{ moduleKey: 'clients' }]);

      const cascadeLogs = await harness.container.db
        .select({
          action: auditLogs.action,
          officeId: auditLogs.officeId,
          targetId: auditLogs.targetId,
          metadata: auditLogs.metadata,
        })
        .from(auditLogs)
        .where(eq(auditLogs.tenantId, tenant.id));
      expect(cascadeLogs).toEqual(
        expect.arrayContaining([
          {
            action: 'office.module.revoked',
            officeId: office.id,
            targetId: 'inventory',
            metadata: { cascade: true },
          },
          {
            action: 'office.module.revoked',
            officeId: office.id,
            targetId: 'products',
            metadata: { cascade: true },
          },
        ]),
      );
    });

    it('lets a platform admin disable an office module even when allow_module_toggle is false', async () => {
      const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
      const { tenant, office } = await seedShop('override');

      await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, {
        granted: ['products', 'inventory'],
        allowModuleToggle: false,
      });
      await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
        { granted: ['products', 'inventory'] },
      );

      const disableRes = await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
        { granted: ['products', 'inventory'], enabled: ['products'] },
      );
      expect(disableRes.status).toBe(200);
      expect(PlatformOfficeModulesDtoSchema.parse(await disableRes.json())).toMatchObject({
        granted: ['inventory', 'products'],
        enabled: ['products'],
      });
    });
  });

  describe('error cases', () => {
    it('returns 409 MODULE_DEPENDENCY_MISSING with missingDependencies when enabling orders without prerequisites', async () => {
      const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
      const { tenant } = await seedShop('missing-deps');

      const res = await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/modules`,
        { granted: ['orders'] },
      );
      expect(res.status).toBe(409);
      const body = ApiErrorSchema.parse(await res.json());
      expect(body.error.code).toBe('MODULE_DEPENDENCY_MISSING');
      expect(body.error.missingDependencies).toEqual(['clients', 'inventory', 'products']);
    });

    it('returns 409 MODULE_HAS_DEPENDENTS at tenant, office grant, and enabled levels', async () => {
      const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
      const { tenant, office, ownerCookie } = await seedShop('has-deps');

      await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, {
        granted: ['products', 'inventory', 'office_config'],
        allowModuleToggle: true,
      });
      await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
        { granted: ['products', 'inventory', 'office_config'] },
      );

      // Tenant grant level
      const tenantRevoke = await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/modules`,
        { granted: ['inventory', 'office_config'] },
      );
      expect(tenantRevoke.status).toBe(409);
      expect(ApiErrorSchema.parse(await tenantRevoke.json()).error).toMatchObject({
        code: 'MODULE_HAS_DEPENDENTS',
        dependents: ['inventory'],
      });

      // Office grant level
      const officeRevoke = await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
        { granted: ['inventory', 'office_config'], enabled: ['inventory', 'office_config'] },
      );
      expect(officeRevoke.status).toBe(409);
      expect(ApiErrorSchema.parse(await officeRevoke.json()).error).toMatchObject({
        code: 'MODULE_HAS_DEPENDENTS',
        dependents: ['inventory'],
      });

      // Enabled level (platform PUT)
      const platformDisable = await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
        {
          granted: ['products', 'inventory', 'office_config'],
          enabled: ['inventory', 'office_config'],
        },
      );
      expect(platformDisable.status).toBe(409);
      expect(ApiErrorSchema.parse(await platformDisable.json()).error).toMatchObject({
        code: 'MODULE_HAS_DEPENDENTS',
        dependents: ['inventory'],
      });

      // Enabled level (tenant DELETE)
      const tenantDisable = await request(
        ownerCookie,
        'DELETE',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/products`,
      );
      expect(tenantDisable.status).toBe(409);
      expect(ApiErrorSchema.parse(await tenantDisable.json()).error).toMatchObject({
        code: 'MODULE_HAS_DEPENDENTS',
        dependents: ['inventory'],
      });
    });

    it('returns 403 when tenant user toggles modules while allow_module_toggle is false', async () => {
      const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
      const { tenant, office, ownerCookie } = await seedShop('toggle-off');

      await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, {
        granted: ['products', 'office_config'],
        allowModuleToggle: false,
      });
      await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
        { granted: ['products', 'office_config'], enabled: ['office_config'] },
      );

      const enableRes = await request(
        ownerCookie,
        'PUT',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/products`,
      );
      expect(enableRes.status).toBe(403);
      expect(ApiErrorSchema.parse(await enableRes.json()).error.code).toBe(
        'MODULE_TOGGLE_DISABLED',
      );

      const disableRes = await request(
        ownerCookie,
        'DELETE',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/products`,
      );
      expect(disableRes.status).toBe(403);
      expect(ApiErrorSchema.parse(await disableRes.json()).error.code).toBe(
        'MODULE_TOGGLE_DISABLED',
      );
    });

    it('returns 401 unauthenticated and 403 for non-admin calling platform endpoints', async () => {
      const { tenant, office, ownerCookie } = await seedShop('non-admin');
      const endpoints = [
        ['GET', `/api/v1/platform/tenants/${tenant.id}/modules`],
        ['PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, { granted: ['products'] }],
        ['GET', `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`],
        [
          'PUT',
          `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
          { granted: ['products'] },
        ],
      ] as const;

      for (const [method, path, body] of endpoints) {
        expect((await request('', method, path, body)).status).toBe(401);
        expect((await request(ownerCookie, method, path, body)).status).toBe(403);
      }
    });

    it('returns 422 for reserved or unknown module keys', async () => {
      const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
      const { tenant } = await seedShop('invalid-keys');

      for (const badKey of ['analytics', 'commerce', 'unknown_key']) {
        const res = await request(
          admin.cookie,
          'PUT',
          `/api/v1/platform/tenants/${tenant.id}/modules`,
          { granted: [badKey] },
        );
        expect(res.status).toBe(422);
      }
    });
  });
});
