import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { AccessSnapshotDtoSchema, ApiErrorSchema } from '@qrew/contracts';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import {
  officeModuleGrants,
  officeModules,
  tenantModuleGrants,
} from '../../src/modules/tenancy/infrastructure/schema.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';
const DEPENDENTS = [
  'roles',
  'custom_fields',
  'theme',
  'invoice_templates',
  'dashboard_config',
] as const;

describe('office_config module (#90)', () => {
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
    const owner = await signInUser(`owner@${slug}.test`, `Owner ${slug}`);
    await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: asUserId(owner.userId),
      email: `owner@${slug}.test`,
      name: `Owner ${slug}`,
      roleId: roles.tenant_owner,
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

  describe('happy paths', () => {
    it('grants office_config and dependents, opens Office Config endpoints, and lists them in snapshot', async () => {
      const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
      const { tenant, office, ownerCookie } = await seedShop('acme');

      const tenantGrantRes = await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/modules`,
        {
          granted: ['office_config', ...DEPENDENTS, 'products'],
          allowModuleToggle: true,
        },
      );
      expect(tenantGrantRes.status).toBe(200);

      const officeGrantRes = await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
        {
          granted: ['office_config', ...DEPENDENTS, 'products'],
        },
      );
      expect(officeGrantRes.status).toBe(200);

      const listRolesRes = await request(
        ownerCookie,
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/roles`,
      );
      expect(listRolesRes.status).toBe(200);

      const createRoleRes = await request(
        ownerCookie,
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/roles`,
        {
          key: 'catalog-editor',
          name: 'Catalog Editor',
          permissions: ['office.commerce.product.read'],
        },
      );
      expect(createRoleRes.status).toBe(201);

      const listFieldsRes = await request(
        ownerCookie,
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/field-definitions`,
      );
      expect(listFieldsRes.status).toBe(200);

      const createFieldRes = await request(
        ownerCookie,
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/field-definitions`,
        {
          entity: 'product',
          key: 'material',
          label: 'Material',
          type: 'text',
          required: false,
        },
      );
      expect(createFieldRes.status).toBe(201);

      const disableProductRes = await request(
        ownerCookie,
        'DELETE',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/products`,
      );
      expect(disableProductRes.status).toBe(200);

      const enableProductRes = await request(
        ownerCookie,
        'PUT',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/products`,
      );
      expect(enableProductRes.status).toBe(200);

      const snapshotRes = await request(ownerCookie, 'GET', '/api/v1/me/access');
      expect(snapshotRes.status).toBe(200);
      const snapshot = AccessSnapshotDtoSchema.parse(await snapshotRes.json());
      const officeGrant = snapshot.grants.find(
        (g) => g.scope.type === 'office' && g.scope.officeId === office.id,
      );
      expect(officeGrant?.permissions).toContain('office.role.read');
      expect(officeGrant?.permissions).toContain('office.custom_field.create');
      expect(officeGrant?.permissions).toContain('office.module.enable');

      const entitlement = snapshot.entitlements.find((e) => e.officeId === office.id);
      expect(entitlement?.modules).toContain('office_config');
      for (const dep of DEPENDENTS) {
        expect(entitlement?.modules).toContain(dep);
      }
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
        ['roles', 'custom_fields', 'products'],
        null,
      );
      await officeModuleRepo.grantOfficeModules(
        { tenantId: asTenantId(tenantA.id), officeId: asOfficeId(officeA.id) },
        ['roles'],
        null,
      );
      await officeModuleRepo.grantOfficeModules(
        { tenantId: asTenantId(tenantA.id), officeId: asOfficeId(officeB.id) },
        ['custom_fields'],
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

    it('enforces office_config dependency conflicts on grant, revoke, and batch revoke', async () => {
      const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
      const { tenant, office, ownerCookie } = await seedShop('deps');

      for (const dep of DEPENDENTS) {
        const missingRes = await request(
          admin.cookie,
          'PUT',
          `/api/v1/platform/tenants/${tenant.id}/modules`,
          { granted: [dep] },
        );
        const err = await expectError(missingRes, 409, 'MODULE_DEPENDENCY_MISSING');
        expect(err.missingDependencies).toEqual(['office_config']);
      }

      expect(
        (
          await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, {
            granted: ['office_config', ...DEPENDENTS],
            allowModuleToggle: true,
          })
        ).status,
      ).toBe(200);

      expect(
        (
          await request(
            admin.cookie,
            'PUT',
            `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
            { granted: ['office_config', ...DEPENDENTS] },
          )
        ).status,
      ).toBe(200);

      // Revoking office_config at tenant level while dependents remain -> 409 MODULE_HAS_DEPENDENTS
      const tenantRevokeErr = await expectError(
        await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, {
          granted: [...DEPENDENTS],
        }),
        409,
        'MODULE_HAS_DEPENDENTS',
      );
      expect(tenantRevokeErr.dependents).toEqual([...DEPENDENTS].sort());

      // Revoking office_config at office grant level while dependents remain -> 409
      const officeRevokeErr = await expectError(
        await request(
          admin.cookie,
          'PUT',
          `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
          { granted: [...DEPENDENTS] },
        ),
        409,
        'MODULE_HAS_DEPENDENTS',
      );
      expect(officeRevokeErr.dependents).toEqual([...DEPENDENTS].sort());

      // Disabling office_config on tenant side while dependents remain enabled -> 409
      const tenantDisableErr = await expectError(
        await request(
          ownerCookie,
          'DELETE',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/office_config`,
        ),
        409,
        'MODULE_HAS_DEPENDENTS',
      );
      expect(tenantDisableErr.dependents).toEqual([...DEPENDENTS].sort());

      // Batch revoking office_config + all dependents succeeds and cascades cleanly
      const batchRevokeRes = await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/modules`,
        { granted: [] },
      );
      expect(batchRevokeRes.status).toBe(200);

      const remainingOfficeGrants = await harness.container.db
        .select()
        .from(officeModuleGrants)
        .where(eq(officeModuleGrants.officeId, office.id));
      expect(remainingOfficeGrants).toEqual([]);
    });
  });

  describe('error cases', () => {
    it('returns 403 MODULE_DISABLED on Office Config endpoints when office_config is not granted or disabled, and omits from snapshot', async () => {
      const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
      const { tenant, office, ownerCookie } = await seedShop('nogrant');

      // Nothing granted -> all Office Config endpoints return 403 MODULE_DISABLED
      await expectError(
        await request(
          ownerCookie,
          'GET',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/roles`,
        ),
        403,
        'MODULE_DISABLED',
      );
      await expectError(
        await request(
          ownerCookie,
          'POST',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/roles`,
          { key: 'r1', name: 'R1', permissions: [] },
        ),
        403,
        'MODULE_DISABLED',
      );
      await expectError(
        await request(
          ownerCookie,
          'GET',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/field-definitions`,
        ),
        403,
        'MODULE_DISABLED',
      );
      await expectError(
        await request(
          ownerCookie,
          'POST',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/field-definitions`,
          { entity: 'product', key: 'brand', label: 'Brand', type: 'text', required: false },
        ),
        403,
        'MODULE_DISABLED',
      );
      await expectError(
        await request(
          ownerCookie,
          'PUT',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/products`,
        ),
        403,
        'MODULE_DISABLED',
      );
      await expectError(
        await request(
          ownerCookie,
          'DELETE',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/products`,
        ),
        403,
        'MODULE_DISABLED',
      );

      // Snapshot omits Office Config permissions
      const snapshotRes = await request(ownerCookie, 'GET', '/api/v1/me/access');
      expect(snapshotRes.status).toBe(200);
      const snapshot = AccessSnapshotDtoSchema.parse(await snapshotRes.json());
      const officeGrant = snapshot.grants.find(
        (g) => g.scope.type === 'office' && g.scope.officeId === office.id,
      );
      expect(officeGrant?.permissions).not.toContain('office.role.read');
      expect(officeGrant?.permissions).not.toContain('office.custom_field.read');
      expect(officeGrant?.permissions).not.toContain('office.module.enable');

      // Granted at office level, but explicitly disabled -> still 403 MODULE_DISABLED
      expect(
        (
          await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, {
            granted: ['office_config'],
            allowModuleToggle: true,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(
            admin.cookie,
            'PUT',
            `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
            { granted: ['office_config'], enabled: [] },
          )
        ).status,
      ).toBe(200);

      await expectError(
        await request(
          ownerCookie,
          'GET',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/roles`,
        ),
        403,
        'MODULE_DISABLED',
      );
    });

    it('returns 403 MODULE_TOGGLE_DISABLED when office_config is enabled but allow_module_toggle is false', async () => {
      const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
      const { tenant, office, ownerCookie } = await seedShop('notoggle');

      expect(
        (
          await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, {
            granted: ['office_config', 'products'],
            allowModuleToggle: false,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(
            admin.cookie,
            'PUT',
            `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
            { granted: ['office_config', 'products'] },
          )
        ).status,
      ).toBe(200);

      await expectError(
        await request(
          ownerCookie,
          'DELETE',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/products`,
        ),
        403,
        'MODULE_TOGGLE_DISABLED',
      );
      await expectError(
        await request(
          ownerCookie,
          'PUT',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/products`,
        ),
        403,
        'MODULE_TOGGLE_DISABLED',
      );
    });

    it('returns 403 FORBIDDEN (not MODULE_DISABLED) on cross-tenant Office Config requests', async () => {
      const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
      const shopA = await seedShop('tenant-a');
      const shopB = await seedShop('tenant-b');

      await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${shopA.tenant.id}/modules`, {
        granted: ['office_config', 'roles', 'custom_fields'],
        allowModuleToggle: true,
      });
      await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${shopA.tenant.id}/offices/${shopA.office.id}/modules`,
        { granted: ['office_config', 'roles', 'custom_fields'] },
      );

      await expectError(
        await request(
          shopB.ownerCookie,
          'GET',
          `/api/v1/tenants/${shopA.tenant.id}/offices/${shopA.office.id}/roles`,
        ),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await request(
          shopB.ownerCookie,
          'POST',
          `/api/v1/tenants/${shopA.tenant.id}/offices/${shopA.office.id}/field-definitions`,
          { entity: 'product', key: 'brand', label: 'Brand', type: 'text', required: false },
        ),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await request(
          shopB.ownerCookie,
          'DELETE',
          `/api/v1/tenants/${shopA.tenant.id}/offices/${shopA.office.id}/modules/roles`,
        ),
        403,
        'FORBIDDEN',
      );
    });
  });
});
