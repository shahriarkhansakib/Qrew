import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AccessSnapshotDtoSchema,
  ApiErrorSchema,
  OfficeConfigSettingsDtoSchema,
  OfficeModulesDtoSchema,
} from '@qrew/contracts';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import {
  asOfficeId,
  asTenantId,
  isPermissionEligibleForCustomRole,
  PERMISSION_CATALOG,
} from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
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

  describe('happy paths', () => {
    it('grants office_config and dependents, opens Office Config endpoints, and lists them in snapshot', async () => {
      const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
      const { tenant, office, ownerCookie } = await seedShop('acme');

      const tenantGrantRes = await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/modules`,
        {
          granted: ['office_config', 'invoices', ...DEPENDENTS, 'products'],
          allowModuleToggle: true,
        },
      );
      expect(tenantGrantRes.status).toBe(200);

      const officeGrantRes = await request(
        admin.cookie,
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
        {
          granted: ['office_config', 'invoices', ...DEPENDENTS, 'products'],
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
        expect(err.missingDependencies).toEqual(
          dep === 'invoice_templates' ? ['invoices', 'office_config'] : ['office_config'],
        );
      }

      expect(
        (
          await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, {
            granted: ['office_config', 'invoices', ...DEPENDENTS],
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
            { granted: ['office_config', 'invoices', ...DEPENDENTS] },
          )
        ).status,
      ).toBe(200);

      // Revoking office_config at tenant level while dependents remain -> 409 MODULE_HAS_DEPENDENTS
      const tenantRevokeErr = await expectError(
        await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, {
          granted: ['invoices', ...DEPENDENTS],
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
          { granted: ['invoices', ...DEPENDENTS] },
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

      // Nothing granted -> Office Config write/config endpoints return 403 MODULE_DISABLED,
      // while GET /roles stays open for Office Admin assignment and GET /field-definitions
      // falls back to entity read keys for owner/admin/manager (#92).
      expect(
        (
          await request(
            ownerCookie,
            'GET',
            `/api/v1/tenants/${tenant.id}/offices/${office.id}/roles`,
          )
        ).status,
      ).toBe(200);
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
      expect(
        (
          await request(
            ownerCookie,
            'GET',
            `/api/v1/tenants/${tenant.id}/offices/${office.id}/field-definitions`,
          )
        ).status,
      ).toBe(200);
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

      // Snapshot omits Office Config permissions (except office.role.read which is ungated)
      const snapshotRes = await request(ownerCookie, 'GET', '/api/v1/me/access');
      expect(snapshotRes.status).toBe(200);
      const snapshot = AccessSnapshotDtoSchema.parse(await snapshotRes.json());
      const officeGrant = snapshot.grants.find(
        (g) => g.scope.type === 'office' && g.scope.officeId === office.id,
      );
      expect(officeGrant?.permissions).toContain('office.role.read');
      expect(officeGrant?.permissions).not.toContain('office.role.create');
      expect(officeGrant?.permissions).not.toContain('office.custom_field.read');
      expect(officeGrant?.permissions).not.toContain('office.module.enable');

      // Granted at office level, but explicitly disabled -> role writes still 403 MODULE_DISABLED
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
          'POST',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/roles`,
          { key: 'r1', name: 'R1', permissions: [] },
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

  describe('officeAdminRoleManagement & field-read fallback (#92)', () => {
    async function seedOfficeMemberWithRole(input: {
      tenantId: string;
      officeId: string;
      email: string;
      officeRoleId: string;
      emptyTenantRoleId: string;
    }) {
      const user = await signInUser(input.email, input.email);
      const membership = await harness.container.tenancyRepo.insertMembership({
        tenantId: asTenantId(input.tenantId),
        userId: asUserId(user.userId),
        email: input.email,
        name: input.email,
        roleId: input.emptyTenantRoleId,
      });
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId: asTenantId(input.tenantId),
        officeId: asOfficeId(input.officeId),
        membershipId: membership.id,
        roleId: input.officeRoleId,
      });
      return user;
    }

    describe('happy paths', () => {
      it('allows field-definitions read fallback without office_config and GET /roles without office_config', async () => {
        const { tenant, office, ownerCookie } = await seedShop('fallback');

        const emptyTenantRole = await harness.container.authzRepo.insertCustomRole({
          tenantId: asTenantId(tenant.id),
          officeId: null,
          scopeType: 'tenant',
          key: 'empty-tenant',
          name: 'Empty Tenant',
          permissions: [],
        });
        // The office already has its one owner, so the manager holds a custom role.
        const managerRole = await harness.container.authzRepo.insertCustomRole({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(office.id),
          scopeType: 'office',
          key: 'manager',
          name: 'Manager',
          permissions: PERMISSION_CATALOG.map((entry) => entry.key).filter((key) =>
            isPermissionEligibleForCustomRole(key, 'office'),
          ) as never,
        });
        const manager = await seedOfficeMemberWithRole({
          tenantId: tenant.id,
          officeId: office.id,
          email: 'manager@fallback.test',
          officeRoleId: managerRole.id,
          emptyTenantRoleId: emptyTenantRole.id,
        });

        const ownerFieldsRes = await request(
          ownerCookie,
          'GET',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/field-definitions`,
        );
        expect(ownerFieldsRes.status).toBe(200);

        const managerFieldsRes = await request(
          manager.cookie,
          'GET',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/field-definitions?entity=product`,
        );
        expect(managerFieldsRes.status).toBe(200);

        const managerRolesRes = await request(
          manager.cookie,
          'GET',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/roles`,
        );
        expect(managerRolesRes.status).toBe(200);
      });

      it('manages officeAdminRoleManagement via Office Config settings with audit logs and exposes it on GET /modules', async () => {
        const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
        const { roles, tenant, office, ownerCookie } = await seedShop('cfg-switch');

        await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, {
          granted: ['office_config', 'roles'],
        });
        await request(
          admin.cookie,
          'PUT',
          `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
          { granted: ['office_config', 'roles'] },
        );

        const initialCfgRes = await request(
          ownerCookie,
          'GET',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/config/settings`,
        );
        expect(initialCfgRes.status).toBe(200);
        expect(OfficeConfigSettingsDtoSchema.parse(await initialCfgRes.json())).toEqual({
          officeAdminRoleManagement: false,
        });

        const initialModulesRes = await request(
          ownerCookie,
          'GET',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules`,
        );
        expect(initialModulesRes.status).toBe(200);
        expect(
          OfficeModulesDtoSchema.parse(await initialModulesRes.json()).officeAdminRoleManagement,
        ).toBe(false);

        const emptyTenantRole = await harness.container.authzRepo.insertCustomRole({
          tenantId: asTenantId(tenant.id),
          officeId: null,
          scopeType: 'tenant',
          key: 'empty-tenant',
          name: 'Empty Tenant',
          permissions: [],
        });
        const roleWriterOnly = await harness.container.authzRepo.insertCustomRole({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(office.id),
          scopeType: 'office',
          key: 'role-writer-only',
          name: 'Role Writer Only',
          permissions: ['office.role.read', 'office.role.create', 'office.role.update'],
        });
        const settingsAndRoleWriter = await harness.container.authzRepo.insertCustomRole({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(office.id),
          scopeType: 'office',
          key: 'settings-role-writer',
          name: 'Settings Role Writer',
          permissions: [
            'office.settings.update',
            'office.role.read',
            'office.role.create',
            'office.role.update',
          ],
        });

        const officeAdminUser = await seedOfficeMemberWithRole({
          tenantId: tenant.id,
          officeId: office.id,
          email: 'office-admin@cfg-switch.test',
          officeRoleId: roleWriterOnly.id,
          emptyTenantRoleId: emptyTenantRole.id,
        });
        const configAdminUser = await seedOfficeMemberWithRole({
          tenantId: tenant.id,
          officeId: office.id,
          email: 'config-admin@cfg-switch.test',
          officeRoleId: settingsAndRoleWriter.id,
          emptyTenantRoleId: emptyTenantRole.id,
        });
        // Unused system role ref silenced by checking office_owner role exists
        expect(roles.office_owner).toBeTruthy();

        // Flag off: configAdminUser (has office.settings.update) succeeds
        const configCreateRes = await request(
          configAdminUser.cookie,
          'POST',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/roles`,
          { key: 'created-by-config', name: 'Created By Config', permissions: [] },
        );
        expect(configCreateRes.status).toBe(201);

        // Turn flag on via Office Config settings endpoint
        const patchRes = await request(
          ownerCookie,
          'PATCH',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/config/settings`,
          { officeAdminRoleManagement: true },
        );
        expect(patchRes.status).toBe(200);
        expect(OfficeConfigSettingsDtoSchema.parse(await patchRes.json())).toEqual({
          officeAdminRoleManagement: true,
        });

        const updatedModulesRes = await request(
          ownerCookie,
          'GET',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules`,
        );
        expect(
          OfficeModulesDtoSchema.parse(await updatedModulesRes.json()).officeAdminRoleManagement,
        ).toBe(true);

        const logs = await harness.container.db
          .select({ action: auditLogs.action, metadata: auditLogs.metadata })
          .from(auditLogs)
          .where(eq(auditLogs.tenantId, tenant.id));
        expect(logs).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              action: 'office.config.role_management.updated',
              metadata: expect.objectContaining({ officeAdminRoleManagement: true }),
            }),
          ]),
        );

        // Flag on: officeAdminUser (no office.settings.update) now succeeds
        const officeAdminCreateRes = await request(
          officeAdminUser.cookie,
          'POST',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/roles`,
          { key: 'created-by-office-admin', name: 'Created By Office Admin', permissions: [] },
        );
        expect(officeAdminCreateRes.status).toBe(201);
      });
    });

    describe('edge cases', () => {
      it('keeps access snapshot in sync with officeAdminRoleManagement and leaves tenant-scope role CRUD unaffected', async () => {
        const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
        const { tenant, office, ownerCookie } = await seedShop('edge-sync');

        await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, {
          granted: ['office_config', 'roles'],
        });
        await request(
          admin.cookie,
          'PUT',
          `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
          { granted: ['office_config', 'roles'] },
        );

        const emptyTenantRole = await harness.container.authzRepo.insertCustomRole({
          tenantId: asTenantId(tenant.id),
          officeId: null,
          scopeType: 'tenant',
          key: 'empty-tenant',
          name: 'Empty Tenant',
          permissions: [],
        });
        const roleWriterOnly = await harness.container.authzRepo.insertCustomRole({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(office.id),
          scopeType: 'office',
          key: 'role-writer-only',
          name: 'Role Writer Only',
          permissions: ['office.role.read', 'office.role.create'],
        });
        const writerUser = await seedOfficeMemberWithRole({
          tenantId: tenant.id,
          officeId: office.id,
          email: 'writer@edge-sync.test',
          officeRoleId: roleWriterOnly.id,
          emptyTenantRoleId: emptyTenantRole.id,
        });

        // Flag off -> snapshot omits office.role.create
        const snapOff = AccessSnapshotDtoSchema.parse(
          await (await request(writerUser.cookie, 'GET', '/api/v1/me/access')).json(),
        );
        const officeGrantOff = snapOff.grants.find(
          (g) => g.scope.type === 'office' && g.scope.officeId === office.id,
        );
        expect(officeGrantOff?.permissions).toContain('office.role.read');
        expect(officeGrantOff?.permissions).not.toContain('office.role.create');

        // Flag on -> snapshot includes office.role.create
        await request(
          ownerCookie,
          'PATCH',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/config/settings`,
          { officeAdminRoleManagement: true },
        );
        const snapOn = AccessSnapshotDtoSchema.parse(
          await (await request(writerUser.cookie, 'GET', '/api/v1/me/access')).json(),
        );
        const officeGrantOn = snapOn.grants.find(
          (g) => g.scope.type === 'office' && g.scope.officeId === office.id,
        );
        expect(officeGrantOn?.permissions).toContain('office.role.create');

        // Tenant-scope role CRUD works even when flag is false
        await request(
          ownerCookie,
          'PATCH',
          `/api/v1/tenants/${tenant.id}/offices/${office.id}/config/settings`,
          { officeAdminRoleManagement: false },
        );
        const tenantRoleRes = await request(
          ownerCookie,
          'POST',
          `/api/v1/tenants/${tenant.id}/roles`,
          {
            key: 'tenant-auditor',
            name: 'Tenant Auditor',
            scopeType: 'tenant',
            permissions: ['tenant.read'],
          },
        );
        expect(tenantRoleRes.status).toBe(201);
      });
    });

    describe('error cases', () => {
      it('refuses field-definitions with no read keys (403 FORBIDDEN), role writes without office.settings.update when flag is off (403 ROLE_MANAGEMENT_DISABLED), and unauthorized/cross-tenant config settings access', async () => {
        const admin = await signInUser('admin@qrew.test', 'Super Admin', true);
        const { tenant, office, ownerCookie } = await seedShop('err-92');
        const otherShop = await seedShop('other-92');

        const emptyTenantRole = await harness.container.authzRepo.insertCustomRole({
          tenantId: asTenantId(tenant.id),
          officeId: null,
          scopeType: 'tenant',
          key: 'empty-tenant',
          name: 'Empty Tenant',
          permissions: [],
        });
        const noReadRole = await harness.container.authzRepo.insertCustomRole({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(office.id),
          scopeType: 'office',
          key: 'no-read',
          name: 'No Read',
          permissions: ['office.profile.read'],
        });
        const roleWriterOnly = await harness.container.authzRepo.insertCustomRole({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(office.id),
          scopeType: 'office',
          key: 'role-writer-only',
          name: 'Role Writer Only',
          permissions: ['office.role.read', 'office.role.create'],
        });

        const noReadUser = await seedOfficeMemberWithRole({
          tenantId: tenant.id,
          officeId: office.id,
          email: 'noread@err-92.test',
          officeRoleId: noReadRole.id,
          emptyTenantRoleId: emptyTenantRole.id,
        });
        const roleWriterUser = await seedOfficeMemberWithRole({
          tenantId: tenant.id,
          officeId: office.id,
          email: 'writer@err-92.test',
          officeRoleId: roleWriterOnly.id,
          emptyTenantRoleId: emptyTenantRole.id,
        });

        // No read keys -> 403 FORBIDDEN on field-definitions
        await expectError(
          await request(
            noReadUser.cookie,
            'GET',
            `/api/v1/tenants/${tenant.id}/offices/${office.id}/field-definitions`,
          ),
          403,
          'FORBIDDEN',
        );

        // Config settings without office_config -> 403 MODULE_DISABLED
        await expectError(
          await request(
            ownerCookie,
            'GET',
            `/api/v1/tenants/${tenant.id}/offices/${office.id}/config/settings`,
          ),
          403,
          'MODULE_DISABLED',
        );
        await expectError(
          await request(
            ownerCookie,
            'PATCH',
            `/api/v1/tenants/${tenant.id}/offices/${office.id}/config/settings`,
            { officeAdminRoleManagement: true },
          ),
          403,
          'MODULE_DISABLED',
        );

        // Grant office_config + roles (flag remains false)
        await request(admin.cookie, 'PUT', `/api/v1/platform/tenants/${tenant.id}/modules`, {
          granted: ['office_config', 'roles'],
        });
        await request(
          admin.cookie,
          'PUT',
          `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
          { granted: ['office_config', 'roles'] },
        );

        // Role write without office.settings.update when flag is off -> 403 ROLE_MANAGEMENT_DISABLED
        await expectError(
          await request(
            roleWriterUser.cookie,
            'POST',
            `/api/v1/tenants/${tenant.id}/offices/${office.id}/roles`,
            { key: 'blocked-role', name: 'Blocked Role', permissions: [] },
          ),
          403,
          'ROLE_MANAGEMENT_DISABLED',
        );

        // Config settings without office.settings.update -> 403 FORBIDDEN
        await expectError(
          await request(
            roleWriterUser.cookie,
            'GET',
            `/api/v1/tenants/${tenant.id}/offices/${office.id}/config/settings`,
          ),
          403,
          'FORBIDDEN',
        );
        await expectError(
          await request(
            roleWriterUser.cookie,
            'PATCH',
            `/api/v1/tenants/${tenant.id}/offices/${office.id}/config/settings`,
            { officeAdminRoleManagement: true },
          ),
          403,
          'FORBIDDEN',
        );

        // Cross-tenant access to config settings -> 403 FORBIDDEN
        await expectError(
          await request(
            otherShop.ownerCookie,
            'GET',
            `/api/v1/tenants/${tenant.id}/offices/${office.id}/config/settings`,
          ),
          403,
          'FORBIDDEN',
        );
        await expectError(
          await request(
            otherShop.ownerCookie,
            'PATCH',
            `/api/v1/tenants/${tenant.id}/offices/${office.id}/config/settings`,
            { officeAdminRoleManagement: true },
          ),
          403,
          'FORBIDDEN',
        );
      });
    });
  });
});
