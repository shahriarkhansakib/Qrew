import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runAddTemplateRoles } from '../../src/cli/onboarding/add-template-roles.js';
import { runOnboard } from '../../src/cli/onboarding/run-onboard.js';
import {
  DEFAULT_TEMPLATES_DIR,
  type OnboardingTemplate,
} from '../../src/cli/onboarding/template.js';
import { runSampleSeed } from '../../src/cli/sample-seed/run-sample-seed.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';
const OWNER = 'owner@test-shop.test';

const ROLE_ARGS = [
  '--tenant-slug',
  'test-shop',
  '--office-slug',
  'main',
  '--template',
  'ecommerce-basic',
];
const SEED_ARGS = ['--tenant-slug', 'test-shop', '--office-slug', 'main'];

describe('Launch CLIs: template roles and sample catalogue', () => {
  let harness: TestHarness;
  let templatesDir: string;

  beforeAll(async () => {
    harness = await createTestHarness();
    templatesDir = await mkdtemp(path.join(tmpdir(), 'qrew-launch-'));
    // The template as it was before `staff` and the office roles' `office.profile.read`.
    const old = JSON.parse(
      await readFile(path.join(DEFAULT_TEMPLATES_DIR, 'ecommerce-basic.json'), 'utf8'),
    ) as OnboardingTemplate;
    old.roles = old.roles
      .filter((role) => role.key !== 'staff')
      .map((role) => ({
        ...role,
        permissions: role.permissions.filter((permission) => permission !== 'office.profile.read'),
      }));
    await writeFile(path.join(templatesDir, 'ecommerce-old.json'), JSON.stringify(old));
  });

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness.close();
    await rm(templatesDir, { recursive: true, force: true });
  });

  async function query<Row extends Record<string, unknown>>(statement: ReturnType<typeof sql>) {
    return (await harness.container.db.execute<Row>(statement)).rows as Row[];
  }

  async function rowCounts() {
    const counts: Record<string, number> = {};
    for (const table of [
      'roles',
      'role_permissions',
      'products',
      'product_variants',
      'stock_movements',
      'customers',
      'orders',
      'order_items',
      'audit_logs',
    ]) {
      const [row] = await query<{ total: number }>(
        sql`SELECT count(*)::int AS total FROM ${sql.identifier(table)}`,
      );
      counts[table] = row?.total ?? -1;
    }
    return counts;
  }

  /** Onboards `slug` with office `main`, for an owner who can already sign in. */
  async function onboard(slug = 'test-shop', template = 'ecommerce-basic') {
    const { userDirectory, passwordHasher } = harness.container;
    if (!(await userDirectory.findByEmail(OWNER))) {
      await userDirectory.provisionVerifiedCredentialUser({
        email: OWNER,
        name: 'Owner',
        passwordHash: await passwordHasher.hash(PASSWORD),
      });
    }
    const flags = {
      'tenant-name': 'Test Shop',
      'tenant-slug': slug,
      'office-name': 'Main',
      'office-slug': 'main',
      currency: 'BDT',
      'owner-email': OWNER,
      'owner-name': 'Owner',
      template,
    };
    await runOnboard(
      Object.entries(flags).flatMap(([flag, value]) => [`--${flag}`, value]),
      {
        container: harness.container,
        emailFailed: () => false,
        templatesDir: template === 'ecommerce-old' ? templatesDir : undefined,
      },
    );
  }

  async function request(cookie: string, method: 'GET' | 'POST', route: string, body?: unknown) {
    return harness.app.request(route, {
      method,
      headers: {
        cookie,
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  function cookieOf(res: Response): string {
    const jar = new TestCookieJar();
    jar.ingest(res);
    return jar.toHeader();
  }

  function addRoles(extra: string[] = []) {
    return runAddTemplateRoles([...ROLE_ARGS, ...extra], { container: harness.container });
  }

  function seed(argv: string[] = [...SEED_ARGS, '--confirm'], allowedTenants?: string) {
    return runSampleSeed(argv, { container: harness.container, allowedTenants });
  }

  describe('happy paths', () => {
    it('adds staff to an existing shop, and a Staff + Order Staff member can only use orders', async () => {
      await onboard('test-shop', 'ecommerce-old');

      const result = await addRoles();

      expect(result.roles).toEqual([
        { key: 'store-manager', scope: 'office', change: 'office_read_added' },
        { key: 'order-staff', scope: 'office', change: 'office_read_added' },
        { key: 'inventory-staff', scope: 'office', change: 'office_read_added' },
        { key: 'staff', scope: 'tenant', change: 'created' },
      ]);

      const signIn = await request('', 'POST', '/api/auth/sign-in/email', {
        email: OWNER,
        password: PASSWORD,
      });
      const owner = cookieOf(signIn);
      const [ids] = await query<{ tenant: string; office: string }>(
        sql`SELECT tenant_id AS tenant, id AS office FROM offices`,
      );
      const tenant = `/api/v1/tenants/${ids?.tenant}`;
      const office = `${tenant}/offices/${ids?.office}`;
      const rolesRes = await request(owner, 'GET', `${tenant}/roles`);
      const roles = (await rolesRes.json()) as { id: string; key: string; scopeType: string }[];
      const roleId = (key: string) => roles.find((role) => role.key === key)?.id;
      expect(roles.find((role) => role.key === 'staff')?.scopeType).toBe('tenant');

      harness.emailSpy.clear();
      const invited = await request(owner, 'POST', `${tenant}/invitations`, {
        email: 'staff@test-shop.test',
        roleId: roleId('staff'),
        officeId: ids?.office,
        officeRoleId: roleId('order-staff'),
      });
      expect(invited.status).toBe(201);
      const token = new URL(
        harness.emailSpy.sent[0]?.text.match(/https?:\/\/\S+/)?.[0] ?? '',
      ).searchParams.get('token');
      const accepted = await request('', 'POST', '/api/v1/t/test-shop/invitations/accept', {
        token,
        name: 'Staff Member',
        password: PASSWORD,
      });
      expect(accepted.status).toBe(200);

      const login = await request('', 'POST', '/api/v1/t/test-shop/auth/login', {
        email: 'staff@test-shop.test',
        password: PASSWORD,
      });
      expect(login.status).toBe(200);
      const staff = cookieOf(login);

      const context = await request(staff, 'GET', '/api/v1/t/test-shop/access-context');
      expect(await context.json()).toMatchObject({ entryScope: 'office' });
      const mine = await request(staff, 'GET', `${tenant}/my-offices`);
      expect(await mine.json()).toEqual([expect.objectContaining({ id: ids?.office })]);
      expect((await request(staff, 'GET', office)).status).toBe(200);
      expect((await request(staff, 'GET', `${office}/commerce/orders`)).status).toBe(200);
      for (const route of [`${tenant}/members`, `${tenant}/roles`, `${office}/members`]) {
        expect({ route, status: (await request(staff, 'GET', route)).status }).toEqual({
          route,
          status: 403,
        });
      }
    });

    it('seeds products, stock, customers and orders in mixed statuses', async () => {
      await onboard();

      const result = await seed();

      expect(result).toMatchObject({
        status: 'seeded',
        products: { created: 8, skipped: 0 },
        customers: { created: 10, skipped: 0 },
        orders: { created: 10, skipped: 0 },
      });
      expect(
        await query(
          sql`SELECT status, count(*)::int AS total FROM orders GROUP BY status ORDER BY status`,
        ),
      ).toEqual([
        { status: 'cancelled', total: 1 },
        { status: 'confirmed', total: 2 },
        { status: 'delivered', total: 2 },
        { status: 'pending', total: 3 },
        { status: 'shipped', total: 2 },
      ]);
      const [stock] = await query<{ opening: number; variants: number }>(
        sql`SELECT (SELECT count(*)::int FROM stock_movements WHERE reason = 'opening') AS opening,
                   (SELECT count(*)::int FROM product_variants) AS variants`,
      );
      expect(stock?.opening).toBe(stock?.variants);
      const [audit] = await query<{ total: number }>(
        sql`SELECT count(*)::int AS total FROM audit_logs
            WHERE action = 'office.commerce.product.created' AND actor_user_id IS NOT NULL`,
      );
      expect(audit?.total).toBe(8);
      expect(
        await query(sql`SELECT metadata->>'actorKind' AS kind FROM audit_logs
            WHERE action = 'office.sample_data.seed_started'`),
      ).toEqual([{ kind: 'system' }]);
    });
  });

  describe('edge cases', () => {
    it('changes nothing when the role CLI runs twice or as a dry run', async () => {
      await onboard('test-shop', 'ecommerce-old');
      const before = await rowCounts();

      const preview = await addRoles(['--dry-run']);
      expect(preview.roles.filter((role) => role.change !== 'unchanged')).toHaveLength(4);
      expect(await rowCounts()).toEqual(before);

      await addRoles();
      const after = await rowCounts();
      const again = await addRoles();

      expect(again.roles.map((role) => role.change)).toEqual(Array(4).fill('unchanged'));
      expect(await rowCounts()).toEqual(after);
    });

    it('keeps a role the shop has edited, apart from adding office.profile.read', async () => {
      await onboard('test-shop', 'ecommerce-old');
      await harness.container.db.execute(
        sql`DELETE FROM role_permissions WHERE permission = 'office.commerce.order.update'
            AND role_id IN (SELECT id FROM roles WHERE key = 'order-staff')`,
      );

      await addRoles();

      const permissions = await query<{ permission: string }>(
        sql`SELECT p.permission FROM role_permissions p JOIN roles r ON r.id = p.role_id
            WHERE r.key = 'order-staff'`,
      );
      const keys = permissions.map((row) => row.permission);
      expect(keys).toContain('office.profile.read');
      expect(keys).not.toContain('office.commerce.order.update');
    });

    it('seeds only once', async () => {
      await onboard();
      await seed();
      const before = await rowCounts();

      const again = await seed();

      expect(again).toMatchObject({
        products: { created: 0, skipped: 8 },
        customers: { created: 0, skipped: 10 },
        orders: { created: 0, skipped: 10 },
      });
      expect(await rowCounts()).toEqual(before);
    });

    it('does not recreate an archived sample customer or their order', async () => {
      await onboard();
      await seed();
      await harness.container.db.execute(
        sql`UPDATE customers SET status = 'archived', archived_at = now()
            WHERE phone = '+8801000000001'`,
      );
      const before = await rowCounts();

      const again = await seed();

      expect(again).toMatchObject({
        customers: { created: 0, skipped: 10 },
        orders: { created: 0, skipped: 10 },
      });
      expect(await rowCounts()).toEqual(before);
    });

    it('reports a staff role that already has permissions and leaves it alone', async () => {
      await onboard();
      await harness.container.db.execute(
        sql`INSERT INTO role_permissions (id, role_id, permission)
            SELECT uuidv7(), id, 'tenant.member.read' FROM roles WHERE key = 'staff'`,
      );
      const before = await rowCounts();

      const result = await addRoles();

      expect(result.roles).toContainEqual({
        key: 'staff',
        scope: 'tenant',
        change: 'has_extra_permissions',
      });
      expect(await rowCounts()).toEqual(before);
    });

    it('previews a seed without writing', async () => {
      await onboard();
      const before = await rowCounts();

      const result = await seed([...SEED_ARGS, '--dry-run']);

      expect(result).toMatchObject({ status: 'dry_run', products: { created: 8, skipped: 0 } });
      expect(await rowCounts()).toEqual(before);
    });
  });

  describe('error cases', () => {
    it('refuses the role CLI for an unknown tenant or office', async () => {
      await onboard();

      await expect(
        runAddTemplateRoles(
          ['--tenant-slug', 'nobody', '--office-slug', 'main', '--template', 'ecommerce-basic'],
          { container: harness.container },
        ),
      ).rejects.toMatchObject({
        code: 'TENANT_NOT_FOUND',
        message: expect.stringMatching(/nobody/),
      });
      await expect(
        runAddTemplateRoles(
          [
            '--tenant-slug',
            'test-shop',
            '--office-slug',
            'nowhere',
            '--template',
            'ecommerce-basic',
          ],
          { container: harness.container },
        ),
      ).rejects.toMatchObject({ code: 'OFFICE_NOT_FOUND' });
    });

    it('refuses to seed without --confirm or outside the allow-list, writing nothing', async () => {
      await onboard('real-shop');
      const before = await rowCounts();
      const realShop = ['--tenant-slug', 'real-shop', '--office-slug', 'main'];

      await expect(seed([...realShop, '--confirm'])).rejects.toMatchObject({
        code: 'SEED_TENANT_NOT_ALLOWED',
      });
      await expect(seed(realShop, 'real-shop')).rejects.toThrow(/--confirm/);
      await expect(seed([...SEED_ARGS, '--confirm'], 'real-shop')).rejects.toMatchObject({
        code: 'SEED_TENANT_NOT_ALLOWED',
      });
      expect(await rowCounts()).toEqual(before);
    });
  });
});
