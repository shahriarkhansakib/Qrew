import {
  SUBSCRIPTION_PLAN_ERROR_CODES,
  SubscriptionPlanDtoSchema,
  SubscriptionPlanListResponseSchema,
  SubscriptionPlanTenantListResponseSchema,
} from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { tenants } from '../../src/modules/tenancy/infrastructure/schema.js';
import { generateId } from '../../src/shared/id.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'PlatformPassword#2026!';

async function createSignedInUser(
  harness: TestHarness,
  input: { readonly name: string; readonly email: string; readonly isAdmin?: boolean },
): Promise<{ readonly userId: string; readonly jar: TestCookieJar }> {
  const signUpRes = await harness.app.request('/api/auth/sign-up/email', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: harness.env.WEB_PUBLIC_ORIGIN,
    },
    body: JSON.stringify({
      name: input.name,
      email: input.email,
      password: PASSWORD,
    }),
  });
  expect(signUpRes.status).toBe(200);
  const signUpBody = (await signUpRes.json()) as { user: { id: string } };

  await harness.container.db
    .update(authUsers)
    .set({ emailVerified: true })
    .where(eq(authUsers.id, signUpBody.user.id));

  const jar = new TestCookieJar();
  const signInRes = await harness.app.request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: harness.env.WEB_PUBLIC_ORIGIN,
    },
    body: JSON.stringify({
      email: input.email,
      password: PASSWORD,
    }),
  });
  expect(signInRes.status).toBe(200);
  jar.ingest(signInRes);

  if (input.isAdmin) {
    await harness.container.db
      .update(authUsers)
      .set({ twoFactorEnabled: true })
      .where(eq(authUsers.id, signUpBody.user.id));
    await harness.container.bootstrapSuperAdmin.execute({ email: input.email });
  }

  return { userId: signUpBody.user.id, jar };
}

describe('Platform subscription plans API (#10)', () => {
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

  async function seedAdmin(email = 'plans-admin@qrew.test') {
    return createSignedInUser(harness, {
      name: 'Platform Owner',
      email,
      isAdmin: true,
    });
  }

  async function listPlans(jar: TestCookieJar) {
    const res = await harness.app.request(
      '/api/v1/platform/subscription-plans?page=1&pageSize=25',
      {
        method: 'GET',
        headers: { cookie: jar.toHeader() },
      },
    );
    expect(res.status).toBe(200);
    return SubscriptionPlanListResponseSchema.parse(await res.json());
  }

  async function createCustomPlan(jar: TestCookieJar, body: Record<string, unknown>) {
    const res = await harness.app.request('/api/v1/platform/subscription-plans', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: jar.toHeader(),
      },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(201);
    return SubscriptionPlanDtoSchema.parse(await res.json());
  }

  describe('happy paths', () => {
    it('lists seeded built-in plans in catalog order with tenantCount', async () => {
      const admin = await seedAdmin();
      await harness.container.tenancyRepo.insertTenant({
        name: 'Acme Logistics',
        slug: 'acme-logistics',
      });

      const listBody = await listPlans(admin.jar);
      expect(listBody.items.map((p) => p.key)).toEqual([
        'Starter',
        'Standard',
        'Professional',
        'Enterprise',
      ]);
      expect(listBody.items.find((p) => p.key === 'Enterprise')?.tenantCount).toBe(1);
      expect(listBody.items.find((p) => p.key === 'Professional')?.isPopular).toBe(true);
    });

    it('reads a single plan by ID', async () => {
      const admin = await seedAdmin();
      const listBody = await listPlans(admin.jar);
      const enterprise = listBody.items.find((p) => p.key === 'Enterprise');

      const res = await harness.app.request(
        `/api/v1/platform/subscription-plans/${enterprise?.id}`,
        { method: 'GET', headers: { cookie: admin.jar.toHeader() } },
      );
      expect(res.status).toBe(200);
      const plan = SubscriptionPlanDtoSchema.parse(await res.json());
      expect(plan.key).toBe('Enterprise');
    });

    it('lists paginated tenants assigned to a plan', async () => {
      const admin = await seedAdmin();
      const tenant = await harness.container.tenancyRepo.insertTenant({
        name: 'Acme Logistics',
        slug: 'acme-logistics',
      });
      const listBody = await listPlans(admin.jar);
      const enterprise = listBody.items.find((p) => p.key === 'Enterprise');

      const res = await harness.app.request(
        `/api/v1/platform/subscription-plans/${enterprise?.id}/tenants?page=1&pageSize=10`,
        { method: 'GET', headers: { cookie: admin.jar.toHeader() } },
      );
      expect(res.status).toBe(200);
      const body = SubscriptionPlanTenantListResponseSchema.parse(await res.json());
      expect(body.items.map((t) => t.id)).toEqual([tenant.id]);
    });

    it('creates a custom plan with default quotas/entitlements and demotes prior isPopular', async () => {
      const admin = await seedAdmin();
      const created = await createCustomPlan(admin.jar, {
        name: 'Growth USD',
        key: 'growth-usd',
        accentColor: '#3b82f6',
        currency: 'USD',
        monthlyPriceMinor: 19900,
        annualPriceMinor: 15900,
        isPopular: true,
        quotas: { offices: 12 },
      });

      expect(created.isCustom).toBe(true);
      expect(created.accentColor).toBe('#3B82F6');
      expect(created.quotas.offices).toBe(12);
      expect(created.quotas.staff).toBe(50);
      expect(created.entitlements).toHaveLength(12);
      expect(created.entitlements.every((e) => e.included === false)).toBe(true);

      const afterList = await listPlans(admin.jar);
      const prof = afterList.items.find((p) => p.key === 'Professional');
      expect(prof?.isPopular).toBe(false);
      expect(prof?.badge).toBe('');
    });

    it('updates a custom plan, merges quotas, and cascades key rename to tenants', async () => {
      const admin = await seedAdmin();
      const created = await createCustomPlan(admin.jar, {
        name: 'Growth USD',
        key: 'growth-usd',
        currency: 'USD',
        monthlyPriceMinor: 19900,
        annualPriceMinor: 15900,
        quotas: { offices: 12 },
      });

      const tenant = await harness.container.tenancyRepo.insertTenant({
        name: 'Growth Co',
        slug: 'growth-co',
      });
      await harness.container.db
        .update(tenants)
        .set({ planKey: 'growth-usd' })
        .where(eq(tenants.id, tenant.id));

      const patchRes = await harness.app.request(
        `/api/v1/platform/subscription-plans/${created.id}`,
        {
          method: 'PATCH',
          headers: {
            'content-type': 'application/json',
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: admin.jar.toHeader(),
          },
          body: JSON.stringify({ key: 'growth-plus', quotas: { staff: 80 } }),
        },
      );
      expect(patchRes.status).toBe(200);
      const patched = SubscriptionPlanDtoSchema.parse(await patchRes.json());
      expect(patched.key).toBe('growth-plus');
      expect(patched.tenantCount).toBe(1);
      expect(patched.quotas.offices).toBe(12);
      expect(patched.quotas.staff).toBe(80);
    });

    it('deletes an in-use custom plan when reassignTo matches its currency', async () => {
      const admin = await seedAdmin();
      const listBody = await listPlans(admin.jar);
      const starter = listBody.items.find((p) => p.key === 'Starter');

      const created = await createCustomPlan(admin.jar, {
        name: 'Growth USD',
        key: 'growth-usd',
        currency: 'USD',
        monthlyPriceMinor: 19900,
        annualPriceMinor: 15900,
      });
      const tenant = await harness.container.tenancyRepo.insertTenant({
        name: 'Growth Co',
        slug: 'growth-co',
      });
      await harness.container.db
        .update(tenants)
        .set({ planKey: 'growth-usd' })
        .where(eq(tenants.id, tenant.id));

      const deleteRes = await harness.app.request(
        `/api/v1/platform/subscription-plans/${created.id}?reassignTo=${starter?.id}`,
        {
          method: 'DELETE',
          headers: {
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: admin.jar.toHeader(),
          },
        },
      );
      expect(deleteRes.status).toBe(204);

      const [moved] = await harness.container.db
        .select({ planKey: tenants.planKey })
        .from(tenants)
        .where(eq(tenants.id, tenant.id));
      expect(moved?.planKey).toBe('Starter');
    });

    it('resets built-ins, deletes USD custom plans, and moves their tenants to Enterprise', async () => {
      const admin = await seedAdmin();
      const custom = await createCustomPlan(admin.jar, {
        name: 'Custom Reset Plan',
        currency: 'USD',
        monthlyPriceMinor: 9900,
        annualPriceMinor: 7900,
      });
      const tenant = await harness.container.tenancyRepo.insertTenant({
        name: 'Reset Co',
        slug: 'reset-co',
      });
      await harness.container.db
        .update(tenants)
        .set({ planKey: custom.key })
        .where(eq(tenants.id, tenant.id));

      const resetRes = await harness.app.request('/api/v1/platform/subscription-plans/reset', {
        method: 'POST',
        headers: {
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: admin.jar.toHeader(),
        },
      });
      expect(resetRes.status).toBe(200);
      const resetBody = SubscriptionPlanListResponseSchema.parse(await resetRes.json());
      expect(resetBody.items.map((p) => p.key)).toEqual([
        'Starter',
        'Standard',
        'Professional',
        'Enterprise',
      ]);
      expect(resetBody.items.find((p) => p.key === 'Professional')?.isPopular).toBe(true);
      expect(resetBody.items.find((p) => p.key === 'Enterprise')?.tenantCount).toBe(1);
    });
  });

  describe('edge cases', () => {
    it('rejects duplicate name or key case-insensitively with 409 PLAN_NAME_TAKEN', async () => {
      const admin = await seedAdmin('plans-edge@qrew.test');
      const dupRes = await harness.app.request('/api/v1/platform/subscription-plans', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: admin.jar.toHeader(),
        },
        body: JSON.stringify({
          name: 'starter',
          key: 'ENTERPRISE',
          currency: 'USD',
          monthlyPriceMinor: 1000,
          annualPriceMinor: 800,
        }),
      });
      expect(dupRes.status).toBe(409);
      const dupBody = (await dupRes.json()) as {
        error: { code: string; details?: Array<{ field?: string }> };
      };
      expect(dupBody.error.code).toBe(SUBSCRIPTION_PLAN_ERROR_CODES.nameTaken);
      expect(dupBody.error.details?.map((d) => d.field).sort()).toEqual(['key', 'name']);
    });

    it('requires both monthlyPriceMinor and annualPriceMinor when changing currency', async () => {
      const admin = await seedAdmin('plans-edge2@qrew.test');
      const bdtPlan = await createCustomPlan(admin.jar, {
        name: 'Dhaka BDT',
        currency: 'BDT',
        monthlyPriceMinor: 500000,
        annualPriceMinor: 400000,
      });

      const res = await harness.app.request(`/api/v1/platform/subscription-plans/${bdtPlan.id}`, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: admin.jar.toHeader(),
        },
        body: JSON.stringify({ currency: 'USD', monthlyPriceMinor: 5000 }),
      });
      expect(res.status).toBe(422);
    });

    it('rejects reset with 422 VALIDATION_ERROR when a non-USD custom plan has tenants', async () => {
      const admin = await seedAdmin('plans-edge3@qrew.test');
      const bdtPlan = await createCustomPlan(admin.jar, {
        name: 'Dhaka BDT',
        currency: 'BDT',
        monthlyPriceMinor: 500000,
        annualPriceMinor: 400000,
      });
      const tenant = await harness.container.tenancyRepo.insertTenant({
        name: 'BDT Co',
        slug: 'bdt-co',
      });
      await harness.container.db
        .update(tenants)
        .set({ planKey: bdtPlan.key })
        .where(eq(tenants.id, tenant.id));

      const res = await harness.app.request('/api/v1/platform/subscription-plans/reset', {
        method: 'POST',
        headers: {
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: admin.jar.toHeader(),
        },
      });
      expect(res.status).toBe(422);
    });
  });

  describe('error cases', () => {
    it('returns 403 for non-admin callers on read and write routes', async () => {
      const customer = await createSignedInUser(harness, {
        name: 'Customer',
        email: 'plans-customer@qrew.test',
      });

      const readRes = await harness.app.request('/api/v1/platform/subscription-plans', {
        method: 'GET',
        headers: { cookie: customer.jar.toHeader() },
      });
      expect(readRes.status).toBe(403);

      const writeRes = await harness.app.request('/api/v1/platform/subscription-plans/reset', {
        method: 'POST',
        headers: {
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: customer.jar.toHeader(),
        },
      });
      expect(writeRes.status).toBe(403);
    });

    it('returns 422 for malformed planId and 404 PLAN_NOT_FOUND for unknown UUIDv7', async () => {
      const admin = await seedAdmin('plans-err1@qrew.test');

      const badIdRes = await harness.app.request('/api/v1/platform/subscription-plans/not-a-uuid', {
        method: 'GET',
        headers: { cookie: admin.jar.toHeader() },
      });
      expect(badIdRes.status).toBe(422);

      const notFoundRes = await harness.app.request(
        `/api/v1/platform/subscription-plans/${generateId()}`,
        { method: 'GET', headers: { cookie: admin.jar.toHeader() } },
      );
      expect(notFoundRes.status).toBe(404);
      expect(((await notFoundRes.json()) as { error: { code: string } }).error.code).toBe(
        SUBSCRIPTION_PLAN_ERROR_CODES.notFound,
      );
    });

    it('returns 400 PLAN_BUILT_IN_IMMUTABLE when renaming a built-in plan', async () => {
      const admin = await seedAdmin('plans-err2@qrew.test');
      const listBody = await listPlans(admin.jar);
      const starter = listBody.items.find((p) => p.key === 'Starter');

      const res = await harness.app.request(`/api/v1/platform/subscription-plans/${starter?.id}`, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: admin.jar.toHeader(),
        },
        body: JSON.stringify({ name: 'Starter Renamed' }),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        SUBSCRIPTION_PLAN_ERROR_CODES.builtInImmutable,
      );
    });

    it('returns 409 PLAN_BUILT_IN when deleting a built-in plan', async () => {
      const admin = await seedAdmin('plans-err3@qrew.test');
      const listBody = await listPlans(admin.jar);
      const starter = listBody.items.find((p) => p.key === 'Starter');

      const res = await harness.app.request(`/api/v1/platform/subscription-plans/${starter?.id}`, {
        method: 'DELETE',
        headers: {
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: admin.jar.toHeader(),
        },
      });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        SUBSCRIPTION_PLAN_ERROR_CODES.builtIn,
      );
    });

    it('returns 409 PLAN_IN_USE without reassignTo and 422 on cross-currency reassignTo', async () => {
      const admin = await seedAdmin('plans-err4@qrew.test');
      const listBody = await listPlans(admin.jar);
      const starter = listBody.items.find((p) => p.key === 'Starter');

      const bdtPlan = await createCustomPlan(admin.jar, {
        name: 'BDT In Use',
        currency: 'BDT',
        monthlyPriceMinor: 300000,
        annualPriceMinor: 250000,
      });
      const tenant = await harness.container.tenancyRepo.insertTenant({
        name: 'In Use Co',
        slug: 'in-use-co',
      });
      await harness.container.db
        .update(tenants)
        .set({ planKey: bdtPlan.key })
        .where(eq(tenants.id, tenant.id));

      const inUseRes = await harness.app.request(
        `/api/v1/platform/subscription-plans/${bdtPlan.id}`,
        {
          method: 'DELETE',
          headers: {
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: admin.jar.toHeader(),
          },
        },
      );
      expect(inUseRes.status).toBe(409);
      expect(((await inUseRes.json()) as { error: { code: string } }).error.code).toBe(
        SUBSCRIPTION_PLAN_ERROR_CODES.inUse,
      );

      const crossCurrencyRes = await harness.app.request(
        `/api/v1/platform/subscription-plans/${bdtPlan.id}?reassignTo=${starter?.id}`,
        {
          method: 'DELETE',
          headers: {
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: admin.jar.toHeader(),
          },
        },
      );
      expect(crossCurrencyRes.status).toBe(422);
    });
  });
});
