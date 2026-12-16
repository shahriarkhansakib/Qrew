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

  describe('happy paths', () => {
    it('lists built-ins in catalog order, reads one plan, and lists tenants on a plan', async () => {
      const admin = await createSignedInUser(harness, {
        name: 'Platform Owner',
        email: 'plans-admin@qrew.test',
        isAdmin: true,
      });

      const tenant = await harness.container.tenancyRepo.insertTenant({
        name: 'Acme Logistics',
        slug: 'acme-logistics',
      });

      const listRes = await harness.app.request(
        '/api/v1/platform/subscription-plans?page=1&pageSize=25',
        { method: 'GET', headers: { cookie: admin.jar.toHeader() } },
      );
      expect(listRes.status).toBe(200);
      const listBody = SubscriptionPlanListResponseSchema.parse(await listRes.json());
      expect(listBody.items.map((p) => p.key)).toEqual([
        'Starter',
        'Standard',
        'Professional',
        'Enterprise',
      ]);
      const enterprise = listBody.items.find((p) => p.key === 'Enterprise');
      expect(enterprise?.tenantCount).toBe(1);
      expect(listBody.items.find((p) => p.key === 'Professional')?.isPopular).toBe(true);

      const getRes = await harness.app.request(
        `/api/v1/platform/subscription-plans/${enterprise?.id}`,
        { method: 'GET', headers: { cookie: admin.jar.toHeader() } },
      );
      expect(getRes.status).toBe(200);
      const planDto = SubscriptionPlanDtoSchema.parse(await getRes.json());
      expect(planDto.tenantCount).toBe(1);

      const tenantsRes = await harness.app.request(
        `/api/v1/platform/subscription-plans/${enterprise?.id}/tenants?page=1&pageSize=10`,
        { method: 'GET', headers: { cookie: admin.jar.toHeader() } },
      );
      expect(tenantsRes.status).toBe(200);
      const tenantsBody = SubscriptionPlanTenantListResponseSchema.parse(await tenantsRes.json());
      expect(tenantsBody.items.map((t) => t.id)).toEqual([tenant.id]);
    });

    it('creates, updates (with key cascade and isPopular demotion), deletes with reassignTo, and resets', async () => {
      const admin = await createSignedInUser(harness, {
        name: 'Platform Owner',
        email: 'plans-admin2@qrew.test',
        isAdmin: true,
      });

      const createRes = await harness.app.request('/api/v1/platform/subscription-plans', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: admin.jar.toHeader(),
        },
        body: JSON.stringify({
          name: 'Growth USD',
          key: 'growth-usd',
          accentColor: '#3b82f6',
          currency: 'USD',
          monthlyPriceMinor: 19900,
          annualPriceMinor: 15900,
          isPopular: true,
          quotas: { offices: 12 },
        }),
      });
      expect(createRes.status).toBe(201);
      const created = SubscriptionPlanDtoSchema.parse(await createRes.json());
      expect(created.isCustom).toBe(true);
      expect(created.accentColor).toBe('#3B82F6');
      expect(created.quotas.offices).toBe(12);
      expect(created.quotas.staff).toBe(50);
      expect(created.entitlements).toHaveLength(12);
      expect(created.entitlements.every((e) => e.included === false)).toBe(true);

      // Creating with isPopular: true demoted Professional
      const afterCreateList = SubscriptionPlanListResponseSchema.parse(
        await (
          await harness.app.request('/api/v1/platform/subscription-plans', {
            method: 'GET',
            headers: { cookie: admin.jar.toHeader() },
          })
        ).json(),
      );
      const prof = afterCreateList.items.find((p) => p.key === 'Professional');
      const starter = afterCreateList.items.find((p) => p.key === 'Starter');
      expect(prof?.isPopular).toBe(false);
      expect(prof?.badge).toBe('');

      // Assign a tenant to growth-usd, then rename key -> tenant moves to new key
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
          body: JSON.stringify({
            key: 'growth-plus',
            quotas: { staff: 80 },
          }),
        },
      );
      expect(patchRes.status).toBe(200);
      const patched = SubscriptionPlanDtoSchema.parse(await patchRes.json());
      expect(patched.key).toBe('growth-plus');
      expect(patched.tenantCount).toBe(1);
      expect(patched.quotas.offices).toBe(12);
      expect(patched.quotas.staff).toBe(80);

      // Delete with reassignTo -> tenant moves to Starter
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

      const [movedTenant] = await harness.container.db
        .select({ planKey: tenants.planKey })
        .from(tenants)
        .where(eq(tenants.id, tenant.id));
      expect(movedTenant?.planKey).toBe('Starter');

      // Create another USD custom plan with a tenant, then reset -> moves to Enterprise
      const custom2 = SubscriptionPlanDtoSchema.parse(
        await (
          await harness.app.request('/api/v1/platform/subscription-plans', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin: harness.env.WEB_PUBLIC_ORIGIN,
              cookie: admin.jar.toHeader(),
            },
            body: JSON.stringify({
              name: 'Custom Reset Plan',
              currency: 'USD',
              monthlyPriceMinor: 9900,
              annualPriceMinor: 7900,
            }),
          })
        ).json(),
      );
      await harness.container.db
        .update(tenants)
        .set({ planKey: 'Custom Reset Plan' })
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
      expect(resetBody.items.some((p) => p.id === custom2.id)).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('enforces case-insensitive uniqueness, currency-change prices, and non-USD reset guard', async () => {
      const admin = await createSignedInUser(harness, {
        name: 'Platform Owner',
        email: 'plans-edge@qrew.test',
        isAdmin: true,
      });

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

      const bdtPlan = SubscriptionPlanDtoSchema.parse(
        await (
          await harness.app.request('/api/v1/platform/subscription-plans', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin: harness.env.WEB_PUBLIC_ORIGIN,
              cookie: admin.jar.toHeader(),
            },
            body: JSON.stringify({
              name: 'Dhaka BDT',
              currency: 'BDT',
              monthlyPriceMinor: 500000,
              annualPriceMinor: 400000,
            }),
          })
        ).json(),
      );

      // Currency change without both prices -> 422
      const badCurrencyPatch = await harness.app.request(
        `/api/v1/platform/subscription-plans/${bdtPlan.id}`,
        {
          method: 'PATCH',
          headers: {
            'content-type': 'application/json',
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: admin.jar.toHeader(),
          },
          body: JSON.stringify({ currency: 'USD', monthlyPriceMinor: 5000 }),
        },
      );
      expect(badCurrencyPatch.status).toBe(422);

      // Non-USD custom plan with tenant blocks reset -> 422
      const tenant = await harness.container.tenancyRepo.insertTenant({
        name: 'BDT Co',
        slug: 'bdt-co',
      });
      await harness.container.db
        .update(tenants)
        .set({ planKey: bdtPlan.key })
        .where(eq(tenants.id, tenant.id));

      const blockedReset = await harness.app.request('/api/v1/platform/subscription-plans/reset', {
        method: 'POST',
        headers: {
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: admin.jar.toHeader(),
        },
      });
      expect(blockedReset.status).toBe(422);
    });
  });

  describe('error cases', () => {
    it('enforces authz, built-in immutability, delete guards, 404, and 422', async () => {
      const admin = await createSignedInUser(harness, {
        name: 'Platform Owner',
        email: 'plans-err@qrew.test',
        isAdmin: true,
      });
      const customer = await createSignedInUser(harness, {
        name: 'Customer',
        email: 'plans-customer@qrew.test',
      });

      const forbiddenRead = await harness.app.request('/api/v1/platform/subscription-plans', {
        method: 'GET',
        headers: { cookie: customer.jar.toHeader() },
      });
      expect(forbiddenRead.status).toBe(403);

      const forbiddenWrite = await harness.app.request(
        '/api/v1/platform/subscription-plans/reset',
        {
          method: 'POST',
          headers: {
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: customer.jar.toHeader(),
          },
        },
      );
      expect(forbiddenWrite.status).toBe(403);

      const badIdRes = await harness.app.request('/api/v1/platform/subscription-plans/not-a-uuid', {
        method: 'GET',
        headers: { cookie: admin.jar.toHeader() },
      });
      expect(badIdRes.status).toBe(422);

      const unknownId = generateId();
      const notFoundRes = await harness.app.request(
        `/api/v1/platform/subscription-plans/${unknownId}`,
        { method: 'GET', headers: { cookie: admin.jar.toHeader() } },
      );
      expect(notFoundRes.status).toBe(404);
      expect(((await notFoundRes.json()) as { error: { code: string } }).error.code).toBe(
        SUBSCRIPTION_PLAN_ERROR_CODES.notFound,
      );

      const listBody = SubscriptionPlanListResponseSchema.parse(
        await (
          await harness.app.request('/api/v1/platform/subscription-plans', {
            method: 'GET',
            headers: { cookie: admin.jar.toHeader() },
          })
        ).json(),
      );
      const starter = listBody.items.find((p) => p.key === 'Starter');

      // Built-in immutable on PATCH name/key -> 400
      const immutableRes = await harness.app.request(
        `/api/v1/platform/subscription-plans/${starter?.id}`,
        {
          method: 'PATCH',
          headers: {
            'content-type': 'application/json',
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: admin.jar.toHeader(),
          },
          body: JSON.stringify({ name: 'Starter Renamed' }),
        },
      );
      expect(immutableRes.status).toBe(400);
      expect(((await immutableRes.json()) as { error: { code: string } }).error.code).toBe(
        SUBSCRIPTION_PLAN_ERROR_CODES.builtInImmutable,
      );

      // Built-in delete -> 409 PLAN_BUILT_IN
      const deleteBuiltInRes = await harness.app.request(
        `/api/v1/platform/subscription-plans/${starter?.id}`,
        {
          method: 'DELETE',
          headers: {
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: admin.jar.toHeader(),
          },
        },
      );
      expect(deleteBuiltInRes.status).toBe(409);
      expect(((await deleteBuiltInRes.json()) as { error: { code: string } }).error.code).toBe(
        SUBSCRIPTION_PLAN_ERROR_CODES.builtIn,
      );

      // In-use custom plan without reassignTo -> 409 PLAN_IN_USE; cross-currency reassignTo -> 422
      const bdtPlan = SubscriptionPlanDtoSchema.parse(
        await (
          await harness.app.request('/api/v1/platform/subscription-plans', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin: harness.env.WEB_PUBLIC_ORIGIN,
              cookie: admin.jar.toHeader(),
            },
            body: JSON.stringify({
              name: 'BDT In Use',
              currency: 'BDT',
              monthlyPriceMinor: 300000,
              annualPriceMinor: 250000,
            }),
          })
        ).json(),
      );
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
