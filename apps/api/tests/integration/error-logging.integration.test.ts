import { ApiErrorSchema } from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { asUserId } from '../../src/modules/authn/index.js';
import { createLogger } from '../../src/shared/logger.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';
/** Stands for personal data: it must reach PostgreSQL but never the log. */
const PII = 'rahim-01711000000';

describe('Database errors in logs', () => {
  let harness: TestHarness;
  let lines: string[];
  let logger: ReturnType<typeof createLogger>;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  beforeEach(async () => {
    await harness.resetDatabase();
    lines = [];
    logger = createLogger(
      { NODE_ENV: 'development', LOG_LEVEL: 'info' },
      { write: (line) => void lines.push(line) },
    );
  });

  afterAll(async () => {
    await harness.close();
  });

  /** A signed-in owner of one office with commerce enabled, on an app that logs into `lines`. */
  async function seedShop() {
    const app = createApp({ ...harness.container, logger });
    const { authzRepo, tenancyRepo, userDirectory, passwordHasher } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: 'Shop', slug: 'shop' });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'North',
      slug: 'north',
    });
    const email = 'owner@shop.test';
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name: 'Owner',
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: asUserId(user.id),
      email,
      name: 'Owner',
      roleId: roles.tenant_owner,
    });

    const headers = { origin: harness.env.WEB_PUBLIC_ORIGIN, 'content-type': 'application/json' };
    const signIn = await app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    const jar = new TestCookieJar();
    jar.ingest(signIn);
    const authed = { ...headers, cookie: jar.toHeader() };
    const base = `/api/v1/tenants/${tenant.id}/offices/${office.id}`;
    const enable = await app.request(`${base}/modules/commerce`, {
      method: 'PUT',
      headers: authed,
    });
    expect(enable.status).toBe(200);
    lines.length = 0;
    return { app, headers: authed, products: `${base}/commerce/products` };
  }

  /** The one entry with that message, after checking that nothing logged holds the value. */
  function loggedError(msg = 'unhandled_api_error') {
    expect(lines.join('')).not.toContain(PII);
    const entries = lines.map((line) => JSON.parse(line)).filter((entry) => entry.msg === msg);
    expect(entries).toHaveLength(1);
    return entries[0];
  }

  /** Makes any query on `table` fail, with its values as params, however valid the request is. */
  async function withoutTable<T>(table: string, run: () => T | Promise<T>): Promise<T> {
    const { db } = harness.container;
    const hidden = `${table}_hidden`;
    await db.execute(sql`ALTER TABLE ${sql.identifier(table)} RENAME TO ${sql.identifier(hidden)}`);
    try {
      return await run();
    } finally {
      await db.execute(
        sql`ALTER TABLE ${sql.identifier(hidden)} RENAME TO ${sql.identifier(table)}`,
      );
    }
  }

  async function expectSafeFailure(res: Response) {
    expect(res.status).toBe(500);
    const { error } = ApiErrorSchema.parse(await res.json());
    expect(error).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected internal error occurred',
      requestId: error.requestId,
    });
    const entry = loggedError();
    expect(entry.requestId).toBe(error.requestId);
    expect(entry.err.type).toBe('DrizzleQueryError');
    expect(entry.err.stack).toMatch(/^\s+at /);
    // undefined_table
    expect(entry.err.cause.code).toBe('42P01');
  }

  it('logs a failed write without its values', async () => {
    const { app, headers, products } = await seedShop();
    const res = await withoutTable('products', () =>
      app.request(products, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: PII, variants: [{ sku: 'SKU-1', priceMinor: 100 }] }),
      }),
    );
    await expectSafeFailure(res);
  });

  it('logs a failed search without the search text', async () => {
    const { app, headers, products } = await seedShop();
    const res = await withoutTable('products', () =>
      app.request(`${products}?search=${PII}`, { headers }),
    );
    await expectSafeFailure(res);
  });

  it('logs a failed auth request without its values, and nothing to the console', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createApp({ ...harness.container, logger });
    const res = await withoutTable('verification', () =>
      app.request('/api/auth/reset-password', {
        method: 'POST',
        headers: { origin: harness.env.WEB_PUBLIC_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ token: PII, newPassword: PASSWORD }),
      }),
    );

    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 500, body: '' });
    const entry = loggedError('unhandled_auth_error');
    expect(entry.requestId).toEqual(expect.any(String));
    expect(entry.err.cause.code).toBe('42P01');
  });

  it('keeps the constraint of a violation and drops its detail', async () => {
    const { tenancyRepo } = harness.container;
    await tenancyRepo.insertTenant({ name: PII, slug: PII });
    const err = await tenancyRepo.insertTenant({ name: PII, slug: PII }).catch((error) => error);

    logger.error({ requestId: 'r1', err }, 'unhandled_api_error');

    const { err: logged } = loggedError();
    expect(logged.cause).toMatchObject({ code: '23505', table: 'tenants' });
    expect(logged.cause.constraint).toContain('slug');
  });
});
