import { ApiErrorSchema } from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import type { ErrorContext, ErrorTracker } from '../../src/shared/error-tracker.js';
import { InternalServerError } from '../../src/shared/errors.js';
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
    await harness.container.officeModuleRepo.enableModule({
      tenantId: asTenantId(tenant.id),
      officeId: asOfficeId(office.id),
      moduleKey: 'products',
      enabledBy: null,
    });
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

interface CapturedReport {
  error: unknown;
  context: ErrorContext;
}

function createRecordingTracker(): ErrorTracker & { reports: CapturedReport[] } {
  const reports: CapturedReport[] = [];
  return {
    reports,
    captureException(error, context) {
      reports.push({ error, context });
    },
    async close() {},
  };
}

describe('HTTP 500 error tracking', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness.close();
  });

  async function seedShopWithTracker(setupRoutes?: (app: ReturnType<typeof createApp>) => void) {
    const tracker = createRecordingTracker();
    const app = createApp({ ...harness.container, errorTracker: tracker });
    setupRoutes?.(app);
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
    await harness.container.officeModuleRepo.enableModule({
      tenantId: asTenantId(tenant.id),
      officeId: asOfficeId(office.id),
      moduleKey: 'products',
      enabledBy: null,
    });
    tracker.reports.length = 0;

    return {
      app,
      tracker,
      headers: authed,
      tenantId: tenant.id,
      officeId: office.id,
      products: `${base}/commerce/products`,
    };
  }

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

  it('reports unhandled API exception once with requestId, route template, and tenant/office IDs', async () => {
    const { app, tracker, headers, tenantId, officeId, products } = await seedShopWithTracker();
    const res = await withoutTable('products', () =>
      app.request(products, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: PII, variants: [{ sku: 'SKU-1', priceMinor: 100 }] }),
      }),
    );

    expect(res.status).toBe(500);
    const { error } = ApiErrorSchema.parse(await res.json());
    expect(tracker.reports).toHaveLength(1);
    expect(tracker.reports[0]?.context).toEqual({
      requestId: error.requestId,
      route: '/api/v1/tenants/:tenantId/offices/:officeId/commerce/products',
      method: 'POST',
      statusCode: 500,
      tenantId,
      officeId,
    });
  });

  it('reports InternalServerError and directly returned 500 responses once each', async () => {
    const tracker = createRecordingTracker();
    const app = createApp({ ...harness.container, errorTracker: tracker });
    app.get('/api/test-app-500', () => {
      throw new InternalServerError('internal boom');
    });
    app.get('/api/test-direct-500', (c) => c.json({ ok: false }, 500));

    const res1 = await app.request('/api/test-app-500');
    expect(res1.status).toBe(500);
    const body1 = ApiErrorSchema.parse(await res1.json());

    const res2 = await app.request('/api/test-direct-500');
    expect(res2.status).toBe(500);

    expect(tracker.reports).toHaveLength(2);
    expect(tracker.reports[0]?.error).toBeInstanceOf(InternalServerError);
    expect(tracker.reports[0]?.context.requestId).toBe(body1.error.requestId);
    expect(tracker.reports[0]?.context.route).toBe('/api/test-app-500');
    expect(tracker.reports[1]?.error).toBeInstanceOf(Error);
    expect(tracker.reports[1]?.context.route).toBe('/api/test-direct-500');
  });

  it('reports Better Auth 500 failure with the caught exception', async () => {
    const tracker = createRecordingTracker();
    const app = createApp({ ...harness.container, errorTracker: tracker });
    const res = await withoutTable('verification', () =>
      app.request('/api/auth/reset-password', {
        method: 'POST',
        headers: { origin: harness.env.WEB_PUBLIC_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ token: PII, newPassword: PASSWORD }),
      }),
    );

    expect(res.status).toBe(500);
    expect(await res.text()).toBe('');
    expect(tracker.reports).toHaveLength(1);
    expect(tracker.reports[0]?.error).toBeInstanceOf(Error);
    expect(tracker.reports[0]?.context.route).toBe('/api/auth/*');
    expect(tracker.reports[0]?.context.requestId).toEqual(expect.any(String));
  });

  it('ignores 200, 4xx, 422 validation errors, and 503 degraded health responses', async () => {
    const { app, tracker, headers, products } = await seedShopWithTracker();

    const okRes = await app.request('/api/health/live');
    expect(okRes.status).toBe(200);

    const notFoundRes = await app.request('/api/v1/does-not-exist');
    expect(notFoundRes.status).toBe(404);

    const validationRes = await app.request(products, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(validationRes.status).toBe(422);

    const degradedApp = createApp({
      ...harness.container,
      errorTracker: tracker,
      db: {
        execute: async () => {
          throw new Error('db down');
        },
      } as never,
    });
    const degradedRes = await degradedApp.request('/api/health');
    expect(degradedRes.status).toBe(503);

    expect(tracker.reports).toHaveLength(0);
  });

  it('isolates tenant and office context across concurrent 500 requests', async () => {
    const { app, tracker, headers, tenantId, officeId, products } = await seedShopWithTracker(
      (instance) => {
        instance.get('/api/test-no-tenant-500', async () => {
          await new Promise((resolve) => setTimeout(resolve, 15));
          throw new InternalServerError('no tenant');
        });
      },
    );

    const [r1, r2] = await Promise.all([
      withoutTable('products', () =>
        app.request(products, {
          method: 'POST',
          headers,
          body: JSON.stringify({ name: PII, variants: [{ sku: 'SKU-1', priceMinor: 100 }] }),
        }),
      ),
      app.request('/api/test-no-tenant-500'),
    ]);

    expect(r1.status).toBe(500);
    expect(r2.status).toBe(500);
    expect(tracker.reports).toHaveLength(2);

    const tenantReport = tracker.reports.find((r) => r.context.route.includes('commerce/products'));
    const plainReport = tracker.reports.find((r) => r.context.route === '/api/test-no-tenant-500');
    expect(tenantReport?.context.tenantId).toBe(tenantId);
    expect(tenantReport?.context.officeId).toBe(officeId);
    expect(plainReport?.context.tenantId).toBeUndefined();
    expect(plainReport?.context.officeId).toBeUndefined();
  });
});
