import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { AccessSnapshotDtoSchema, ApiErrorSchema, type OfficeModuleKey } from '@qrew/contracts';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import {
  officeModuleGrants,
  officeModules,
  tenantModuleGrants,
} from '../../src/modules/tenancy/infrastructure/schema.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

describe('office_config is only a switch (ADR-0011)', () => {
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

  async function seedShop(slug: string) {
    const { authzRepo, tenancyRepo } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: `Shop ${slug}`, slug });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'Main Office',
      slug: 'main',
    });
    await harness.container.db
      .insert(officeSettings)
      .values({ tenantId: tenant.id, officeId: office.id, currency: 'BDT' });
    const owner = await signInUser(`owner@${slug}.test`, `Owner ${slug}`);
    const membership = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: asUserId(owner.userId),
      email: `owner@${slug}.test`,
      name: `Owner ${slug}`,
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

  function request(cookie: string, method: string, urlPath: string, body?: unknown) {
    return harness.app.request(urlPath, {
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
    expect(res.status).toBe(status);
    const parsed = ApiErrorSchema.parse(await res.json());
    expect(parsed.error.code).toBe(code);
    return parsed.error;
  }

  type Shop = Awaited<ReturnType<typeof seedShop>>;

  const officePath = (shop: Shop) => `/api/v1/tenants/${shop.tenant.id}/offices/${shop.office.id}`;

  /** The platform is the only one who grants and enables. */
  async function setModules(
    adminCookie: string,
    shop: Shop,
    granted: readonly OfficeModuleKey[],
    enabled: readonly OfficeModuleKey[] = granted,
  ) {
    const platform = `/api/v1/platform/tenants/${shop.tenant.id}`;
    const tenantRes = await request(adminCookie, 'PUT', `${platform}/modules`, { granted });
    expect(tenantRes.status).toBe(200);
    const officeRes = await request(
      adminCookie,
      'PUT',
      `${platform}/offices/${shop.office.id}/modules`,
      { granted, enabled },
    );
    expect(officeRes.status).toBe(200);
  }

  async function officePermissions(cookie: string, officeId: string): Promise<readonly string[]> {
    const res = await request(cookie, 'GET', '/api/v1/me/access');
    expect(res.status).toBe(200);
    const snapshot = AccessSnapshotDtoSchema.parse(await res.json());
    const grant = snapshot.grants.find(
      (g) => g.scope.type === 'office' && g.scope.officeId === officeId,
    );
    return grant?.permissions ?? [];
  }

  const createRole = (cookie: string, shop: Shop, key: string, permissions: string[] = []) =>
    request(cookie, 'POST', `${officePath(shop)}/roles`, { key, name: key, permissions });

  const superAdmin = () => signInUser('admin@qrew.test', 'Super Admin', true);

  const SETUP_MODULES = ['members', 'roles', 'products', 'invoices', 'invoice_templates'] as const;

  describe('happy paths', () => {
    it('opens Roles, Members and Invoice Templates routes without office_config', async () => {
      const admin = await superAdmin();
      const shop = await seedShop('acme');
      await setModules(admin.cookie, shop, SETUP_MODULES);

      expect((await createRole(shop.ownerCookie, shop, 'catalog-editor')).status).toBe(201);
      for (const path of ['roles', 'field-definitions', 'invoice-templates']) {
        const res = await request(shop.ownerCookie, 'GET', `${officePath(shop)}/${path}`);
        expect(res.status).toBe(200);
      }
      expect(await officePermissions(shop.ownerCookie, shop.office.id)).toEqual(
        expect.arrayContaining([
          'office.role.create',
          'office.member.add',
          'office.invoice_template.create',
          'office.custom_field.create',
        ]),
      );
    });
  });

  describe('edge cases', () => {
    it('backfills office_config idempotently only for tenants and offices with a dependent module granted', async () => {
      const { tenancyRepo, officeModuleRepo } = harness.container;

      const tenantA = await tenancyRepo.insertTenant({ name: 'Tenant A', slug: 'tenant-a' });
      const officeA = await tenancyRepo.insertOffice({
        tenantId: tenantA.id,
        name: 'Office A',
        slug: 'office-a',
      });
      const officeB = await tenancyRepo.insertOffice({
        tenantId: tenantA.id,
        name: 'Office B',
        slug: 'office-b',
      });

      const tenantC = await tenancyRepo.insertTenant({ name: 'Tenant C', slug: 'tenant-c' });
      const officeC = await tenancyRepo.insertOffice({
        tenantId: tenantC.id,
        name: 'Office C',
        slug: 'office-c',
      });

      await officeModuleRepo.grantTenantModules(
        asTenantId(tenantA.id),
        ['roles', 'theme', 'products'],
        null,
      );
      await officeModuleRepo.grantOfficeModules(
        { tenantId: asTenantId(tenantA.id), officeId: asOfficeId(officeA.id) },
        ['roles'],
        null,
      );
      await officeModuleRepo.grantOfficeModules(
        { tenantId: asTenantId(tenantA.id), officeId: asOfficeId(officeB.id) },
        ['theme'],
        null,
      );

      await officeModuleRepo.grantTenantModules(
        asTenantId(tenantC.id),
        ['products', 'members', 'settings'],
        null,
      );
      await officeModuleRepo.grantOfficeModules(
        { tenantId: asTenantId(tenantC.id), officeId: asOfficeId(officeC.id) },
        ['products', 'members', 'settings'],
        null,
      );

      const migrationPath = path.resolve(
        import.meta.dirname,
        '../../drizzle/0023_backfill_office_config_module.sql',
      );
      const migrationSql = await readFile(migrationPath, 'utf8');
      const statements = migrationSql
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

      // Run twice to verify idempotency.
      for (let run = 0; run < 2; run++) {
        for (const statement of statements) {
          await harness.container.db.execute(sql.raw(statement));
        }
      }

      const tenantAGrants = await harness.container.db
        .select({ moduleKey: tenantModuleGrants.moduleKey })
        .from(tenantModuleGrants)
        .where(eq(tenantModuleGrants.tenantId, tenantA.id));
      expect(tenantAGrants.map((r) => r.moduleKey)).toContain('office_config');

      const tenantCGrants = await harness.container.db
        .select({ moduleKey: tenantModuleGrants.moduleKey })
        .from(tenantModuleGrants)
        .where(eq(tenantModuleGrants.tenantId, tenantC.id));
      expect(tenantCGrants.map((r) => r.moduleKey)).not.toContain('office_config');

      for (const officeId of [officeA.id, officeB.id]) {
        const grants = await harness.container.db
          .select({ moduleKey: officeModuleGrants.moduleKey })
          .from(officeModuleGrants)
          .where(eq(officeModuleGrants.officeId, officeId));
        expect(grants.map((r) => r.moduleKey)).toContain('office_config');

        const enabled = await harness.container.db
          .select({ moduleKey: officeModules.moduleKey })
          .from(officeModules)
          .where(eq(officeModules.officeId, officeId));
        expect(enabled.map((r) => r.moduleKey)).toContain('office_config');
      }

      const officeCGrants = await harness.container.db
        .select({ moduleKey: officeModuleGrants.moduleKey })
        .from(officeModuleGrants)
        .where(eq(officeModuleGrants.officeId, officeC.id));
      expect(officeCGrants.map((r) => r.moduleKey)).not.toContain('office_config');

      const officeCEnabled = await harness.container.db
        .select({ moduleKey: officeModules.moduleKey })
        .from(officeModules)
        .where(eq(officeModules.officeId, officeC.id));
      expect(officeCEnabled.map((r) => r.moduleKey)).not.toContain('office_config');
    });

    it("keeps a role's permissions while its module is off and back on", async () => {
      const admin = await superAdmin();
      const shop = await seedShop('offon');
      await setModules(admin.cookie, shop, SETUP_MODULES);
      const created = await createRole(shop.ownerCookie, shop, 'editor', [
        'office.commerce.product.read',
      ]);
      expect(created.status).toBe(201);
      const stored = async () => {
        const rows = await harness.container.db.execute(
          sql`SELECT permission FROM role_permissions JOIN roles ON roles.id = role_permissions.role_id WHERE roles.key = 'editor'`,
        );
        return rows.rows;
      };

      await setModules(admin.cookie, shop, SETUP_MODULES, ['members', 'roles']);
      expect(await officePermissions(shop.ownerCookie, shop.office.id)).not.toContain(
        'office.commerce.product.read',
      );
      expect(await stored()).toEqual([{ permission: 'office.commerce.product.read' }]);

      await setModules(admin.cookie, shop, SETUP_MODULES);
      expect(await officePermissions(shop.ownerCookie, shop.office.id)).toContain(
        'office.commerce.product.read',
      );
    });

    it('makes roles depend on members and invoice_templates on invoices', async () => {
      const admin = await superAdmin();
      const shop = await seedShop('deps');

      for (const [module, dependency] of [
        ['roles', 'members'],
        ['invoice_templates', 'invoices'],
      ] as const) {
        const res = await request(
          admin.cookie,
          'PUT',
          `/api/v1/platform/tenants/${shop.tenant.id}/modules`,
          { granted: [module] },
        );
        const err = await expectError(res, 409, 'MODULE_DEPENDENCY_MISSING');
        expect(err.missingDependencies).toEqual([dependency]);
      }
    });
  });

  describe('error cases', () => {
    it('refuses a module that is not granted, or granted but off, and omits it from the snapshot', async () => {
      const admin = await superAdmin();
      const shop = await seedShop('nogrant');

      const expectClosed = async () => {
        await expectError(await createRole(shop.ownerCookie, shop, 'r1'), 403, 'MODULE_DISABLED');
        const permissions = await officePermissions(shop.ownerCookie, shop.office.id);
        expect(permissions).toContain('office.role.read');
        expect(permissions).not.toContain('office.role.create');
      };

      await expectClosed();
      await setModules(admin.cookie, shop, ['members', 'roles'], ['members']);
      await expectClosed();
    });

    it('has no client routes for module toggles or office config settings', async () => {
      const shop = await seedShop('removed');

      for (const [method, path] of [
        ['PUT', 'modules/products'],
        ['DELETE', 'modules/products'],
        ['GET', 'config/settings'],
        ['PATCH', 'config/settings'],
      ] as const) {
        const res = await request(shop.ownerCookie, method, `${officePath(shop)}/${path}`);
        expect(res.status).toBe(404);
      }
    });

    it('answers FORBIDDEN, not MODULE_DISABLED, across tenants', async () => {
      const shopA = await seedShop('tenant-a');
      const shopB = await seedShop('tenant-b');

      await expectError(await createRole(shopB.ownerCookie, shopA, 'r1'), 403, 'FORBIDDEN');
      await expectError(
        await request(shopB.ownerCookie, 'GET', `${officePath(shopA)}/roles`),
        403,
        'FORBIDDEN',
      );
    });
  });
});
