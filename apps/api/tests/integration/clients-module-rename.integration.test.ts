import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ApiErrorSchema,
  CustomerListDtoSchema,
  OfficeModuleKeySchema,
  UpdatePlatformTenantModulesRequestSchema,
} from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId, PERMISSIONS } from '../../src/modules/authz/index.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';
const MIGRATION = '0026_rename_customers_module_to_clients.sql';
const CLIENT_VERBS = ['read', 'create', 'update', 'archive', 'import', 'export'] as const;

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

describe('customers module renamed to clients, crm dropped (#95)', () => {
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

  async function request(cookie: string, method: Method, path: string, body?: unknown) {
    return harness.app.request(path, {
      method,
      headers: {
        cookie,
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function runMigration() {
    const file = path.resolve(import.meta.dirname, '../../drizzle', MIGRATION);
    const statements = (await readFile(file, 'utf8'))
      .split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    for (const statement of statements) {
      await harness.container.db.execute(sql.raw(statement));
    }
  }

  async function seedShop(slug: string) {
    const { authzRepo, tenancyRepo, userDirectory, passwordHasher } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: slug, slug });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'north',
      slug: 'north',
    });
    const email = `owner@${slug}.test`;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name: 'Owner',
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    const membership = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: asUserId(user.id),
      email,
      name: 'Owner',
      roleId: roles.tenant_owner,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: tenant.id,
      officeId: office.id,
      membershipId: membership.id,
      roleId: roles.office_owner,
    });
    for (const moduleKey of ['products', 'clients', 'office_config', 'roles'] as const) {
      await harness.container.officeModuleRepo.enableModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(office.id),
        moduleKey,
        enabledBy: null,
      });
    }
    const signIn = await request('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    expect(signIn.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(signIn);
    return {
      roles,
      tenant,
      office,
      ownerCookie: jar.toHeader(),
      shop: `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce`,
      officeBase: `/api/v1/tenants/${tenant.id}/offices/${office.id}`,
    };
  }

  /** Member of the office holding a custom office role with the given permissions. */
  async function seedMember(
    seeded: Awaited<ReturnType<typeof seedShop>>,
    name: string,
    permissions: readonly string[],
  ) {
    const { authzRepo, tenancyRepo } = harness.container;
    const tenantId = seeded.tenant.id;
    const emptyTenantRole = await authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantId),
      officeId: null,
      scopeType: 'tenant',
      key: `${name}-tenant`,
      name: `${name}-tenant`,
      permissions: [],
    });
    const officeRole = await authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantId),
      officeId: asOfficeId(seeded.office.id),
      scopeType: 'office',
      key: name,
      name,
      permissions,
    });
    const membership = await tenancyRepo.insertMembership({
      tenantId,
      userId: null,
      email: `${name}@qrew.test`,
      name,
      roleId: emptyTenantRole.id,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId,
      officeId: seeded.office.id,
      membershipId: membership.id,
      roleId: officeRole.id,
    });
    const token = `token-${membership.id}`;
    await tenancyRepo.insertMemberSession({
      tenantId,
      membershipId: membership.id,
      tokenHash: hashMemberToken(token),
      expiresAt: new Date(Date.now() + 60_000),
    });
    return { roleId: officeRole.id, cookie: `qrew_member_session=${token}` };
  }

  /**
   * Rewrites the seeded state into what a database holds before the migration:
   * old permission keys and group, the 12 crm permissions, and every module key table
   * keyed `customers`.
   */
  async function rewindToPreMigrationState(seeded: Awaited<ReturnType<typeof seedShop>>) {
    const { db } = harness.container;
    await db.execute(sql`
      UPDATE role_permissions
      SET permission = 'office.crm.contact.' || substr(permission, length('office.client.') + 1)
      WHERE permission LIKE 'office.client.%'`);
    await db.execute(sql`
      UPDATE permissions
      SET key = 'office.crm.contact.' || substr(key, length('office.client.') + 1),
          module_key = 'CRM'
      WHERE key LIKE 'office.client.%'`);
    const crmKeys = [
      ['PER_000108', 'office.crm.activity.read'],
      ['PER_000109', 'office.crm.activity.log'],
      ['PER_000110', 'office.crm.pipeline.read'],
      ['PER_000117', 'office.crm.deal.move_stage'],
    ] as const;
    for (const [code, key] of crmKeys) {
      await db.execute(sql`
        INSERT INTO permissions (id, catalog_code, key, scope_type, module_key, description)
        VALUES (uuidv7(), ${code}, ${key}, 'office', 'CRM', 'retired')`);
    }
    await db.execute(sql`
      INSERT INTO role_permissions (id, role_id, permission)
      SELECT uuidv7(), r.id, 'office.crm.deal.move_stage'
      FROM roles r WHERE r.key = 'tenant_owner' AND r.tenant_id IS NULL`);

    const { tenant, office } = seeded;
    await db.execute(sql`
      INSERT INTO tenant_module_grants (tenant_id, module_key, granted_by)
      VALUES (${tenant.id}, 'customers', NULL)`);
    await db.execute(sql`
      INSERT INTO office_module_grants (tenant_id, office_id, module_key)
      VALUES (${tenant.id}, ${office.id}, 'customers')`);
    await db.execute(sql`
      INSERT INTO office_modules (tenant_id, office_id, module_key)
      VALUES (${tenant.id}, ${office.id}, 'customers')`);
    await db.execute(sql`
      INSERT INTO office_module_configs (tenant_id, office_id, module_key, config)
      VALUES (${tenant.id}, ${office.id}, 'customers',
              '{"labels":{"nav":"Buyers"}}'::jsonb)`);
    await db.execute(sql`
      INSERT INTO tenant_labels (tenant_id, labels)
      VALUES (${tenant.id}, '{"customers":{"nav":"Patients"},"orders":{"nav":"Sales"}}'::jsonb)`);
  }

  async function keysOf(table: 'tenant_module_grants' | 'office_module_grants' | 'office_modules') {
    const rows = await harness.container.db.execute<{ module_key: string }>(
      sql`SELECT module_key FROM ${sql.identifier(table)} ORDER BY module_key`,
    );
    return rows.rows.map((row) => row.module_key);
  }

  describe('happy paths', () => {
    it('migrates pre-migration module rows, configs, labels and permissions', async () => {
      const seeded = await seedShop('acme');
      await seedMember(seeded, 'reader', [PERMISSIONS.OFFICE_CLIENT_READ]);
      await rewindToPreMigrationState(seeded);
      const { db } = harness.container;

      await runMigration();

      expect(await keysOf('tenant_module_grants')).toEqual([
        'clients',
        'office_config',
        'products',
        'roles',
      ]);
      expect(await keysOf('office_module_grants')).toEqual([
        'clients',
        'office_config',
        'products',
        'roles',
      ]);
      expect(await keysOf('office_modules')).toEqual([
        'clients',
        'office_config',
        'products',
        'roles',
      ]);

      const configs = await db.execute<{ module_key: string; config: unknown }>(
        sql`SELECT module_key, config FROM office_module_configs`,
      );
      expect(configs.rows).toEqual([
        { module_key: 'clients', config: { labels: { nav: 'Buyers' } } },
      ]);

      const labels = await db.execute<{ labels: unknown }>(sql`SELECT labels FROM tenant_labels`);
      expect(labels.rows[0]?.labels).toEqual({
        clients: { nav: 'Patients' },
        orders: { nav: 'Sales' },
      });

      const permissionRows = await db.execute<{ key: string; module_key: string }>(
        sql`SELECT key, module_key FROM permissions WHERE module_key IN ('Clients', 'CRM') ORDER BY key`,
      );
      expect(permissionRows.rows).toEqual(
        CLIENT_VERBS.map((verb) => ({ key: `office.client.${verb}`, module_key: 'Clients' })).sort(
          (a, b) => a.key.localeCompare(b.key),
        ),
      );

      const oldRolePermissions = await db.execute(
        sql`SELECT 1 FROM role_permissions WHERE permission LIKE 'office.crm.%'`,
      );
      expect(oldRolePermissions.rows).toHaveLength(0);

      // System roles keep their client access.
      const ownerPermissions = await db.execute<{ permission: string }>(sql`
        SELECT rp.permission FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
        WHERE r.key = 'office_owner' AND r.tenant_id IS NULL AND rp.permission LIKE 'office.client.%'`);
      expect(ownerPermissions.rows.map((row) => row.permission).sort()).toEqual(
        ['read', 'create', 'update', 'archive', 'export', 'import']
          .map((verb) => `office.client.${verb}`)
          .sort(),
      );
    });

    it('keeps custom roles working after the migration', async () => {
      const seeded = await seedShop('keep');
      const reader = await seedMember(seeded, 'reader', [PERMISSIONS.OFFICE_CLIENT_READ]);
      const editor = await seedMember(seeded, 'editor', [
        PERMISSIONS.OFFICE_CLIENT_READ,
        PERMISSIONS.OFFICE_CLIENT_CREATE,
      ]);
      await rewindToPreMigrationState(seeded);

      await runMigration();

      const customerList = await request(reader.cookie, 'GET', `${seeded.shop}/customers`);
      expect(customerList.status).toBe(200);
      CustomerListDtoSchema.parse(await customerList.json());

      const created = await request(editor.cookie, 'POST', `${seeded.shop}/customers`, {
        name: 'Rahim Uddin',
        phone: '01711-000001',
      });
      expect(created.status).toBe(201);

      const forbidden = await request(reader.cookie, 'POST', `${seeded.shop}/customers`, {
        name: 'Karim',
      });
      expect(forbidden.status).toBe(403);

      const stored = await harness.container.db.execute<{ permission: string }>(sql`
        SELECT permission FROM role_permissions WHERE role_id = ${editor.roleId} ORDER BY permission`);
      expect(stored.rows.map((row) => row.permission)).toEqual([
        'office.client.create',
        'office.client.read',
      ]);
    });

    it('serves client CRUD and storefront-side permissions with office.client.*', async () => {
      const seeded = await seedShop('crud');
      const created = await request(seeded.ownerCookie, 'POST', `${seeded.shop}/customers`, {
        name: 'Amina',
        phone: '01800-000001',
      });
      expect(created.status).toBe(201);
      const { id } = (await created.json()) as { id: string };

      const patched = await request(seeded.ownerCookie, 'PATCH', `${seeded.shop}/customers/${id}`, {
        name: 'Amina Khatun',
      });
      expect(patched.status).toBe(200);
      const archived = await request(
        seeded.ownerCookie,
        'POST',
        `${seeded.shop}/customers/${id}/archive`,
      );
      expect(archived.status).toBe(200);

      const logs = await harness.container.authzRepo.listAuditLogs({
        tenantId: asTenantId(seeded.tenant.id),
      });
      expect(logs.map((log) => log.action)).toEqual(
        expect.arrayContaining([
          'office.client.created',
          'office.client.updated',
          'office.client.archived',
        ]),
      );
      expect(logs.some((log) => log.action.startsWith('office.crm.'))).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('is idempotent and leaves new-key rows alone on a second run', async () => {
      const seeded = await seedShop('twice');
      await rewindToPreMigrationState(seeded);

      await runMigration();
      await runMigration();

      expect(await keysOf('tenant_module_grants')).toEqual([
        'clients',
        'office_config',
        'products',
        'roles',
      ]);
      expect(await keysOf('office_modules')).toEqual([
        'clients',
        'office_config',
        'products',
        'roles',
      ]);
    });

    it('lets an existing clients label win over the old customers label', async () => {
      const seeded = await seedShop('labels');
      await harness.container.db.execute(sql`
        INSERT INTO tenant_labels (tenant_id, labels)
        VALUES (${seeded.tenant.id},
                '{"customers":{"nav":"Old"},"clients":{"nav":"New"}}'::jsonb)`);

      await runMigration();

      const labels = await harness.container.db.execute<{ labels: unknown }>(
        sql`SELECT labels FROM tenant_labels`,
      );
      expect(labels.rows[0]?.labels).toEqual({ clients: { nav: 'New' } });
    });

    it('keeps ops_files and invoice_templates as active keys', () => {
      expect(OfficeModuleKeySchema.safeParse('ops_files').success).toBe(true);
      expect(OfficeModuleKeySchema.safeParse('invoice_templates').success).toBe(true);
      expect(OfficeModuleKeySchema.safeParse('clients').success).toBe(true);
    });
  });

  describe('error cases', () => {
    it('refuses the old customers and crm module keys in contracts', () => {
      for (const key of ['customers', 'crm']) {
        expect(OfficeModuleKeySchema.safeParse(key).success).toBe(false);
        expect(UpdatePlatformTenantModulesRequestSchema.safeParse({ granted: [key] }).success).toBe(
          false,
        );
      }
    });

    it('refuses the old office.crm.* permissions for custom roles', async () => {
      const seeded = await seedShop('old');
      for (const permission of [
        'office.crm.contact.read',
        'office.crm.deal.read',
        'office.crm.activity.log',
      ]) {
        const res = await request(seeded.ownerCookie, 'POST', `${seeded.officeBase}/roles`, {
          key: `old-${permission.replaceAll('.', '-')}`,
          name: 'Old',
          permissions: [permission],
        });
        expect(res.status).toBe(422);
        ApiErrorSchema.parse(await res.json());
      }
    });

    it('denies client endpoints to a member without office.client.* keys', async () => {
      const seeded = await seedShop('deny');
      const noClients = await seedMember(seeded, 'noclients', [PERMISSIONS.OFFICE_PROFILE_READ]);
      const res = await request(noClients.cookie, 'GET', `${seeded.shop}/customers`);
      expect(res.status).toBe(403);
    });
  });
});
