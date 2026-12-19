import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AccessSnapshotDtoSchema } from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runOnboard } from '../../src/cli/onboarding/run-onboard.js';
import {
  DEFAULT_TEMPLATES_DIR,
  type OnboardingTemplate,
} from '../../src/cli/onboarding/template.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const EXPECTED_ECOMMERCE_MODULES = [
  'products',
  'inventory',
  'customers',
  'orders',
  'channels',
  'office_config',
  'roles',
  'members',
  'custom_fields',
  'settings',
] as const;

const EXPECTED_SORTED_MODULES = [...EXPECTED_ECOMMERCE_MODULES].sort();

const PASSWORD = 'Password#2026!';

const SHOP = {
  'tenant-name': 'Rahim Traders',
  'tenant-slug': 'rahim-traders',
  'office-name': 'Main Shop',
  'office-slug': 'main-shop',
  currency: 'USD',
  'owner-email': 'Rahim@Example.test',
  'owner-name': 'Rahim',
  template: 'ecommerce-basic',
};

const WRITTEN_TABLES = [
  'user',
  'account',
  'tenants',
  'tenant_memberships',
  'offices',
  'office_settings',
  'tenant_module_grants',
  'office_module_grants',
  'office_modules',
  'field_definitions',
  'roles',
  'role_permissions',
  'audit_logs',
] as const;

function args(overrides: Partial<typeof SHOP> = {}): string[] {
  return Object.entries({ ...SHOP, ...overrides }).flatMap(([flag, value]) => [`--${flag}`, value]);
}

describe('Onboarding CLI', () => {
  let harness: TestHarness;
  let templatesDir: string;

  beforeAll(async () => {
    harness = await createTestHarness();
    templatesDir = await mkdtemp(path.join(tmpdir(), 'qrew-onboard-'));
  });

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness.close();
    await rm(templatesDir, { recursive: true, force: true });
  });

  function onboard(argv: string[], directory?: string) {
    return runOnboard(argv, {
      container: harness.container,
      emailFailed: () => false,
      templatesDir: directory,
    });
  }

  async function query<Row extends Record<string, unknown>>(statement: ReturnType<typeof sql>) {
    return (await harness.container.db.execute<Row>(statement)).rows as Row[];
  }

  async function rowCounts() {
    const counts: Record<string, number> = {};
    for (const table of WRITTEN_TABLES) {
      const [row] = await query<{ total: number }>(
        sql`SELECT count(*)::int AS total FROM ${sql.identifier(table)}`,
      );
      counts[table] = row?.total ?? -1;
    }
    return counts;
  }

  async function writeTemplate(name: string, change: (template: OnboardingTemplate) => void) {
    const template = JSON.parse(
      await readFile(path.join(DEFAULT_TEMPLATES_DIR, 'ecommerce-basic.json'), 'utf8'),
    );
    change(template);
    await writeFile(path.join(templatesDir, `${name}.json`), JSON.stringify(template));
  }

  async function post(route: string, body: unknown, cookie = '') {
    return harness.app.request(route, {
      method: 'POST',
      headers: {
        cookie,
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  }

  describe('happy paths', () => {
    it('lets the new owner set a password, sign in and see commerce', async () => {
      const result = await onboard(args());

      expect(result).toMatchObject({ status: 'created', ownerAccount: 'new', setupEmail: 'sent' });
      expect(JSON.stringify(result)).not.toMatch(/password|token/i);

      const [mail] = harness.emailSpy.sent;
      expect(mail?.to).toBe('rahim@example.test');
      expect(mail?.subject).toBe('Set up your Qrew account');
      expect(mail?.text).toContain('Rahim Traders');
      expect(mail?.text).toMatch(/set your password/i);
      expect(mail?.html).toContain('Rahim Traders');
      expect(mail?.html).toContain('href=');
      const link = new URL(mail?.text.match(/https?:\/\/\S+/)?.[0] ?? '');
      const opened = await harness.app.request(`${link.pathname}${link.search}`);
      const landing = new URL(opened.headers.get('location') ?? '');
      expect(`${landing.origin}${landing.pathname}`).toBe(
        `${harness.env.WEB_PUBLIC_ORIGIN}/reset-password`,
      );
      const token = landing.searchParams.get('token');
      expect(
        (await post('/api/auth/reset-password', { token, newPassword: PASSWORD })).status,
      ).toBe(200);
      const signIn = await post('/api/auth/sign-in/email', {
        email: 'rahim@example.test',
        password: PASSWORD,
      });
      expect(signIn.status).toBe(200);
      const jar = new TestCookieJar();
      jar.ingest(signIn);

      const res = await harness.app.request('/api/v1/me/access', {
        headers: { cookie: jar.toHeader() },
      });
      const snapshot = AccessSnapshotDtoSchema.parse(await res.json());
      expect(snapshot.entitlements).toEqual([
        expect.objectContaining({ modules: EXPECTED_SORTED_MODULES }),
      ]);
    });

    it('grants and enables all template modules across all three tables with audit logs', async () => {
      await onboard(args());

      expect(
        await query(sql`SELECT module_key FROM tenant_module_grants ORDER BY module_key`),
      ).toEqual(EXPECTED_SORTED_MODULES.map((module_key) => ({ module_key })));
      expect(
        await query(sql`SELECT module_key FROM office_module_grants ORDER BY module_key`),
      ).toEqual(EXPECTED_SORTED_MODULES.map((module_key) => ({ module_key })));
      expect(await query(sql`SELECT module_key FROM office_modules ORDER BY module_key`)).toEqual(
        EXPECTED_SORTED_MODULES.map((module_key) => ({ module_key })),
      );
      expect(
        await query(
          sql`SELECT action, target_id FROM audit_logs WHERE action IN ('tenant.module.granted', 'office.module.granted', 'office.module.enabled') ORDER BY action, target_id`,
        ),
      ).toEqual([
        ...EXPECTED_SORTED_MODULES.map((target_id) => ({
          action: 'office.module.enabled',
          target_id,
        })),
        ...EXPECTED_SORTED_MODULES.map((target_id) => ({
          action: 'office.module.granted',
          target_id,
        })),
        ...EXPECTED_SORTED_MODULES.map((target_id) => ({
          action: 'tenant.module.granted',
          target_id,
        })),
      ]);
    });

    it('writes the office currency, roles and fields as ordinary rows', async () => {
      await onboard(args());

      expect(await query(sql`SELECT currency FROM office_settings`)).toEqual([{ currency: 'USD' }]);
      expect(
        await query(
          sql`SELECT key, scope_type FROM roles WHERE tenant_id IS NOT NULL AND office_id IS NOT NULL ORDER BY key`,
        ),
      ).toEqual(
        ['inventory-staff', 'order-staff', 'store-manager'].map((key) => ({
          key,
          scope_type: 'office',
        })),
      );
      expect(
        await query(sql`SELECT entity, key FROM field_definitions ORDER BY sort_order`),
      ).toEqual([
        { entity: 'product', key: 'category' },
        { entity: 'product', key: 'description' },
        { entity: 'customer', key: 'address' },
        { entity: 'customer', key: 'district' },
      ]);
    });

    it('prints the plan of a dry run and writes nothing', async () => {
      const before = await rowCounts();

      const result = await onboard([...args(), '--dry-run']);

      expect(result).toMatchObject({
        status: 'dry_run',
        plan: { currency: 'USD', modules: [...EXPECTED_ECOMMERCE_MODULES] },
      });
      expect(await rowCounts()).toEqual(before);
      expect(harness.emailSpy.sent).toHaveLength(0);
    });

    it('still sends the reset email for normal forgot-password requests', async () => {
      await onboard(args());
      expect(harness.emailSpy.sent).toHaveLength(1);
      expect(harness.emailSpy.sent[0]?.subject).toBe('Set up your Qrew account');

      const res = await post('/api/auth/request-password-reset', {
        email: 'rahim@example.test',
        redirectTo: `${harness.env.WEB_PUBLIC_ORIGIN}/reset-password`,
      });
      expect(res.status).toBe(200);
      expect(harness.emailSpy.sent).toHaveLength(2);
      const resetMail = harness.emailSpy.sent[1];
      expect(resetMail?.subject).toBe('Reset your Qrew password');
      expect(resetMail?.text).toContain('Reset your Qrew password');
      expect(resetMail?.html).toContain('Reset your Qrew password');
    });
  });

  describe('edge cases', () => {
    it('reports "already exists" on a re-run and creates nothing', async () => {
      await onboard(args());
      const before = await rowCounts();

      const again = await onboard(args({ currency: 'BDT' }));

      expect(again).toMatchObject({ status: 'already_exists', setupEmail: 'not_needed' });
      expect(await rowCounts()).toEqual(before);
      expect(harness.emailSpy.sent).toHaveLength(1);
    });

    it('refuses a tenant slug used by someone else, or for another office', async () => {
      await onboard(args());
      const before = await rowCounts();

      await expect(onboard(args({ 'owner-email': 'karim@example.test' }))).rejects.toMatchObject({
        code: 'TENANT_SLUG_TAKEN',
      });
      await expect(onboard(args({ 'office-slug': 'branch' }))).rejects.toMatchObject({
        code: 'TENANT_SLUG_TAKEN',
      });
      expect(await rowCounts()).toEqual(before);
    });

    it('gives offices added in the app the chosen or the tenant currency', async () => {
      await onboard(args());
      // A younger tenant, so inheriting across tenants would give it USD.
      await onboard(args({ 'tenant-slug': 'rahim-two', currency: 'GBP' }));
      const token = harness.emailSpy.sent[0]?.text.match(/reset-password\/([^?\s]+)/)?.[1];
      await post('/api/auth/reset-password', { token, newPassword: PASSWORD });
      const jar = new TestCookieJar();
      jar.ingest(
        await post('/api/auth/sign-in/email', {
          email: 'rahim@example.test',
          password: PASSWORD,
        }),
      );
      const [first, second] = await query<{ id: string }>(
        sql`SELECT id FROM tenants ORDER BY slug`,
      );
      const create = (slug: string, currency?: string, tenantId = first?.id) =>
        post(`/api/v1/tenants/${tenantId}/offices`, { name: slug, slug, currency }, jar.toHeader());

      expect((await create('invalid', 'ZZZ')).status).toBe(422);
      expect((await create('chosen', 'EUR')).status).toBe(201);
      expect((await create('inherited')).status).toBe(201);
      expect((await create('other', undefined, second?.id)).status).toBe(201);

      expect(
        await query(sql`SELECT o.slug, s.currency FROM offices o
          JOIN office_settings s ON s.office_id = o.id
          ORDER BY o.slug, s.currency DESC`),
      ).toEqual([
        { slug: 'chosen', currency: 'EUR' },
        { slug: 'inherited', currency: 'USD' },
        { slug: 'main-shop', currency: 'USD' },
        { slug: 'main-shop', currency: 'GBP' },
        { slug: 'other', currency: 'GBP' },
      ]);

      await query(sql`DELETE FROM office_settings`);
      expect((await create('nothing-to-inherit')).status).toBe(201);
      expect(await query(sql`SELECT * FROM office_settings`)).toEqual([]);
    });

    it('gives a second shop to an existing verified owner without emailing them', async () => {
      await onboard(args());

      const second = await onboard(args({ 'tenant-slug': 'rahim-two' }));

      expect(second).toMatchObject({
        status: 'created',
        ownerAccount: 'existing',
        setupEmail: 'not_needed',
      });
      expect(harness.emailSpy.sent).toHaveLength(1);
    });

    it('keeps nothing tied to the template file', async () => {
      await writeTemplate('custom', () => {});
      await onboard(args({ template: 'custom' }), templatesDir);
      const rows = () =>
        query(sql`SELECT r.key, p.permission FROM roles r
          JOIN role_permissions p ON p.role_id = r.id
          WHERE r.tenant_id IS NOT NULL ORDER BY 1, 2`);
      const before = await rows();

      await writeTemplate('custom', (template) => {
        template.roles = [];
      });
      await onboard(args({ template: 'custom' }), templatesDir);

      expect(await rows()).toEqual(before);
    });

    it('leaves all three module tables empty when the template has no modules', async () => {
      await writeTemplate('no-modules', (template) => {
        template.modules = [];
      });

      const result = await onboard(args({ template: 'no-modules' }), templatesDir);

      expect(result).toMatchObject({ status: 'created' });
      const counts = await rowCounts();
      expect(counts.tenant_module_grants).toBe(0);
      expect(counts.office_module_grants).toBe(0);
      expect(counts.office_modules).toBe(0);
    });
  });

  describe('error cases', () => {
    it.each([
      ['an invalid currency', { currency: 'XXXX' }],
      ['an invalid email', { 'owner-email': 'not-an-email' }],
      ['a reserved tenant slug', { 'tenant-slug': 'admin' }],
      ['a missing template', { template: 'nope' }],
    ])('fails on %s before any write', async (_name, overrides) => {
      const before = await rowCounts();

      await expect(onboard(args(overrides))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(await rowCounts()).toEqual(before);
    });

    it('fails on an unknown permission key before any write', async () => {
      await writeTemplate('unknown-key', (template) => {
        template.roles[2]?.permissions.push('office.commerce.stock.teleport');
      });
      const before = await rowCounts();

      await expect(onboard(args({ template: 'unknown-key' }), templatesDir)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
      expect(await rowCounts()).toEqual(before);
    });

    it('fails on a missing module dependency before any write', async () => {
      await writeTemplate('missing-dep', (template) => {
        template.modules = ['products', 'customers', 'orders'];
      });
      const before = await rowCounts();

      await expect(onboard(args({ template: 'missing-dep' }), templatesDir)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
      expect(await rowCounts()).toEqual(before);
    });

    it('fails on a reserved module key before any write', async () => {
      await writeTemplate('reserved-mod', (template) => {
        (template.modules as string[]).push('analytics');
      });
      const before = await rowCounts();

      await expect(onboard(args({ template: 'reserved-mod' }), templatesDir)).rejects.toMatchObject(
        {
          code: 'VALIDATION_ERROR',
        },
      );
      expect(await rowCounts()).toEqual(before);
    });

    it('rolls everything back when a late write fails', async () => {
      const before = await rowCounts();
      await query(sql`ALTER TABLE field_definitions
        ADD CONSTRAINT onboard_test_reject CHECK (key <> 'district')`);
      try {
        await expect(onboard(args())).rejects.toThrow();
      } finally {
        await query(sql`ALTER TABLE field_definitions DROP CONSTRAINT onboard_test_reject`);
      }

      expect(await rowCounts()).toEqual(before);
      expect(harness.emailSpy.sent).toHaveLength(0);
    });

    it('refuses a platform administrator as the owner', async () => {
      const { authzRepo, userDirectory, passwordHasher } = harness.container;
      await authzRepo.ensureSystemRolesSeeded();
      const admin = await userDirectory.provisionVerifiedCredentialUser({
        email: 'rahim@example.test',
        name: 'Admin',
        passwordHash: await passwordHasher.hash(PASSWORD),
      });
      await authzRepo.insertPlatformAssignment({
        userId: admin.id,
        roleKey: 'platform_admin',
        grantedByUserId: admin.id,
      });
      const before = await rowCounts();

      await expect(onboard(args())).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(await rowCounts()).toEqual(before);
    });

    it.each([
      ['the mail server rejects it', true],
      ['the request throws', false],
    ])('keeps the shop and reports a failed setup email when %s', async (_name, rejected) => {
      const spy = vi.spyOn(harness.container.auth.api, 'requestPasswordReset');
      if (!rejected) spy.mockRejectedValueOnce(new Error('mail is down'));
      try {
        const result = await runOnboard(args(), {
          container: harness.container,
          emailFailed: () => rejected,
        });

        expect(result).toMatchObject({ status: 'created', setupEmail: 'failed' });
        expect((await rowCounts()).tenants).toBe(1);
      } finally {
        spy.mockRestore();
      }
    });

    it('refuses an existing account with an unverified email', async () => {
      await harness.container.auth.api.signUpEmail({
        body: { name: 'Squatter', email: 'rahim@example.test', password: PASSWORD },
      });
      const before = await rowCounts();

      await expect(onboard(args())).rejects.toMatchObject({ code: 'EMAIL_NOT_VERIFIED' });
      expect(await rowCounts()).toEqual(before);
    });
  });
});
