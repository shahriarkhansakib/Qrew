import {
  ApiErrorSchema,
  CommerceAnalyticsDtoSchema,
  CustomerDetailDtoSchema,
  OrderDetailDtoSchema,
  ProductDetailDtoSchema,
} from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId, PERMISSIONS } from '../../src/modules/authz/index.js';
import {
  customers,
  officeSettings,
  orders,
} from '../../src/modules/commerce/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

describe('Commerce analytics endpoint', () => {
  let harness: TestHarness;
  let keys = 0;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  beforeEach(async () => {
    await harness.resetDatabase();
    keys = 0;
  });

  afterAll(async () => {
    await harness.close();
  });

  async function request(
    cookie: string,
    method: Method,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    return harness.app.request(path, {
      method,
      headers: {
        cookie,
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function expectError(res: Response, status: number, code: string) {
    const { error } = ApiErrorSchema.parse(await res.json());
    expect({ status: res.status, code: error.code }).toEqual({ status, code });
    return error;
  }

  async function createVerifiedSignedInUser(email: string, name = email) {
    const { userDirectory, passwordHasher } = harness.container;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name,
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    const signIn = await request('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    expect(signIn.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(signIn);
    return { userId: user.id, jar, cookie: jar.toHeader() };
  }

  async function seedShop(slug: string) {
    const { authzRepo, tenancyRepo } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: slug, slug });
    const [north, south] = await Promise.all(
      ['north', 'south'].map((office) =>
        tenancyRepo.insertOffice({ tenantId: tenant.id, name: office, slug: office }),
      ),
    );
    if (!north || !south) throw new Error('Offices were not seeded');
    await harness.container.db.insert(officeSettings).values([
      { tenantId: tenant.id, officeId: north.id, currency: 'BDT' },
      { tenantId: tenant.id, officeId: south.id, currency: 'BDT' },
    ]);

    const owner = await createVerifiedSignedInUser(`owner@${slug}.test`, 'Owner');
    const membership = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: asUserId(owner.userId),
      email: `owner@${slug}.test`,
      name: 'Owner',
      roleId: roles.tenant_owner,
    });
    for (const office of [north, south]) {
      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: office.id,
        membershipId: membership.id,
        roleId: roles.office_owner,
      });
    }

    await harness.container.officeModuleRepo.updateTenantAllowModuleToggle(
      asTenantId(tenant.id),
      true,
    );
    for (const office of [north, south]) {
      for (const moduleKey of ['products', 'clients', 'office_config'] as const) {
        await harness.container.officeModuleRepo.enableModule({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(office.id),
          moduleKey,
          enabledBy: null,
        });
      }
    }

    return { roles, tenant, north, south, ownerCookie: owner.cookie };
  }

  async function createProduct(
    cookie: string,
    tenantId: string,
    officeId: string,
    input: {
      name: string;
      optionNames?: string[];
      variants: Array<{
        sku: string;
        options?: Record<string, string>;
        priceMinor: number;
        openingStock: number;
        lowStockThreshold?: number;
      }>;
    },
  ) {
    const res = await request(
      cookie,
      'POST',
      `/api/v1/tenants/${tenantId}/offices/${officeId}/commerce/products`,
      {
        name: input.name,
        optionNames: input.optionNames ?? [],
        variants: input.variants.map((v) => ({
          sku: v.sku,
          options: v.options ?? {},
          priceMinor: v.priceMinor,
          initialStock: v.openingStock,
          lowStockThreshold: v.lowStockThreshold ?? 0,
        })),
      },
    );
    expect(res.status).toBe(201);
    return ProductDetailDtoSchema.parse(await res.json());
  }

  async function createCustomer(
    cookie: string,
    tenantId: string,
    officeId: string,
    name: string,
    phone: string,
  ) {
    const res = await request(
      cookie,
      'POST',
      `/api/v1/tenants/${tenantId}/offices/${officeId}/commerce/customers`,
      { name, phone },
    );
    expect(res.status).toBe(201);
    return CustomerDetailDtoSchema.parse(await res.json());
  }

  async function createOrder(
    cookie: string,
    tenantId: string,
    officeId: string,
    customerId: string,
    items: Array<{ variantId: string; quantity: number }>,
    opts: { discountMinor?: number; deliveryFeeMinor?: number } = {},
  ) {
    const res = await request(
      cookie,
      'POST',
      `/api/v1/tenants/${tenantId}/offices/${officeId}/commerce/orders`,
      {
        customerId,
        items,
        discountMinor: opts.discountMinor ?? 0,
        deliveryFeeMinor: opts.deliveryFeeMinor ?? 0,
      },
      { 'idempotency-key': `key-${++keys}` },
    );
    expect(res.status).toBe(201);
    return OrderDetailDtoSchema.parse(await res.json());
  }

  async function createTenantMemberCookie(input: {
    tenantId: string;
    officeId: string;
    email: string;
    permissions: readonly string[];
    roleKey: string;
  }) {
    const { authzRepo, tenancyRepo, passwordHasher } = harness.container;
    await authzRepo.ensureSystemRolesSeeded();
    const tenantBaseRole = await authzRepo.insertCustomRole({
      tenantId: asTenantId(input.tenantId),
      officeId: null,
      scopeType: 'tenant',
      key: `${input.roleKey}_tenant`,
      name: `${input.roleKey}_tenant`,
      permissions: [],
    });
    const customRole = await authzRepo.insertCustomRole({
      tenantId: asTenantId(input.tenantId),
      officeId: asOfficeId(input.officeId),
      scopeType: 'office',
      key: input.roleKey,
      name: input.roleKey,
      permissions: [...input.permissions],
    });
    const member = await tenancyRepo.insertMembership({
      tenantId: asTenantId(input.tenantId),
      userId: null,
      email: input.email,
      name: input.roleKey,
      passwordHash: await passwordHasher.hash(PASSWORD),
      roleId: tenantBaseRole.id,
      status: 'active',
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: asTenantId(input.tenantId),
      officeId: asOfficeId(input.officeId),
      membershipId: member.id,
      roleId: customRole.id,
    });
    const token = `member-token-${++keys}`;
    await tenancyRepo.insertMemberSession({
      tenantId: asTenantId(input.tenantId),
      membershipId: member.id,
      tokenHash: hashMemberToken(token),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    return `qrew_member_session=${token}`;
  }

  describe('happy paths', () => {
    it('computes 3-day series, statuses, totals, top-10 variants, latest snapshots, and low-stock count', async () => {
      const { tenant, north, ownerCookie } = await seedShop('analytics-happy');

      // Create 11 active variants across products; 2 of them are low stock (<= threshold)
      const variantIds: string[] = [];
      for (let i = 1; i <= 11; i++) {
        const prod = await createProduct(ownerCookie, tenant.id, north.id, {
          name: `Item ${i}`,
          optionNames: ['Size'],
          variants: [
            {
              sku: `SKU-${i}`,
              options: { Size: 'L' },
              priceMinor: i * 100,
              openingStock: i <= 2 ? 4 : 50,
              lowStockThreshold: i <= 2 ? 5 : 1,
            },
          ],
        });
        variantIds.push(prod.variants[0]!.id);
      }

      // Create 2 customers inside window and 1 outside window
      const cust1 = await createCustomer(
        ownerCookie,
        tenant.id,
        north.id,
        'Alice',
        '+8801711000001',
      );
      const cust2 = await createCustomer(ownerCookie, tenant.id, north.id, 'Bob', '+8801711000002');
      const custOld = await createCustomer(
        ownerCookie,
        tenant.id,
        north.id,
        'Old',
        '+8801711000003',
      );

      await harness.container.db
        .update(customers)
        .set({ createdAt: new Date('2026-12-10T10:00:00.000Z') })
        .where(eq(customers.id, cust1.id));
      await harness.container.db
        .update(customers)
        .set({ createdAt: new Date('2026-12-12T10:00:00.000Z') })
        .where(eq(customers.id, cust2.id));
      await harness.container.db
        .update(customers)
        .set({ createdAt: new Date('2026-12-01T10:00:00.000Z') })
        .where(eq(customers.id, custOld.id));

      // Day 1 (2026-12-10): Order 1 (delivered) buying variant 11 (1100) and variant 1 (100) -> 1200
      const o1 = await createOrder(ownerCookie, tenant.id, north.id, cust1.id, [
        { variantId: variantIds[10]!, quantity: 1 },
        { variantId: variantIds[0]!, quantity: 1 },
      ]);
      await request(
        ownerCookie,
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/orders/${o1.id}/status`,
        { status: 'confirmed' },
      );
      await request(
        ownerCookie,
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/orders/${o1.id}/status`,
        { status: 'shipped' },
      );
      await request(
        ownerCookie,
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/orders/${o1.id}/status`,
        { status: 'delivered' },
      );

      // Update variant 1 SKU/product name after o1, then place o2 on Day 3 so we verify latest snapshot is picked
      await request(
        ownerCookie,
        'PATCH',
        `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/variants/${variantIds[0]!}`,
        { sku: 'SKU-1-UPDATED' },
      );

      // Day 2 (2026-12-11): no orders (will be zero-filled)

      // Day 3 (2026-12-12): Order 2 (pending) buying variants 2..10 and variant 1 again
      const o2 = await createOrder(ownerCookie, tenant.id, north.id, cust2.id, [
        { variantId: variantIds[0]!, quantity: 2 },
        { variantId: variantIds[1]!, quantity: 1 },
        { variantId: variantIds[2]!, quantity: 1 },
        { variantId: variantIds[3]!, quantity: 1 },
        { variantId: variantIds[4]!, quantity: 1 },
        { variantId: variantIds[5]!, quantity: 1 },
        { variantId: variantIds[6]!, quantity: 1 },
        { variantId: variantIds[7]!, quantity: 1 },
        { variantId: variantIds[8]!, quantity: 1 },
        { variantId: variantIds[9]!, quantity: 1 },
      ]);

      // Day 3: Order 3 (cancelled) — must not count toward revenue or topVariants
      const o3 = await createOrder(ownerCookie, tenant.id, north.id, cust2.id, [
        { variantId: variantIds[10]!, quantity: 5 },
      ]);
      await request(
        ownerCookie,
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/orders/${o3.id}/cancel`,
        { reason: 'Test cancel' },
      );

      await harness.container.db
        .update(orders)
        .set({ createdAt: new Date('2026-12-10T06:00:00.000Z') }) // 12:00 Asia/Dhaka on 2026-12-10
        .where(eq(orders.id, o1.id));
      await harness.container.db
        .update(orders)
        .set({ createdAt: new Date('2026-12-12T06:00:00.000Z') }) // 12:00 Asia/Dhaka on 2026-12-12
        .where(eq(orders.id, o2.id));
      await harness.container.db
        .update(orders)
        .set({ createdAt: new Date('2026-12-12T08:00:00.000Z') }) // 14:00 Asia/Dhaka on 2026-12-12
        .where(eq(orders.id, o3.id));

      const res = await request(
        ownerCookie,
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/analytics?from=2026-12-10&to=2026-12-12`,
      );
      expect(res.status).toBe(200);
      const body = CommerceAnalyticsDtoSchema.parse(await res.json());

      // o1 = 1200, o2 = 200 + 200 + 300 + 400 + 500 + 600 + 700 + 800 + 900 + 1000 = 5600
      expect(body.revenueByDay).toEqual([
        { date: '2026-12-10', revenueMinor: 1200, orderCount: 1 },
        { date: '2026-12-11', revenueMinor: 0, orderCount: 0 },
        { date: '2026-12-12', revenueMinor: 5600, orderCount: 1 },
      ]);
      expect(body.ordersByStatus).toEqual({
        pending: 1,
        confirmed: 0,
        shipped: 0,
        delivered: 1,
        cancelled: 1,
      });
      expect(body.totals).toEqual({
        revenueMinor: 6800,
        orderCount: 2,
        averageOrderMinor: 3400,
        newCustomers: 2,
      });
      expect(body.topVariants).toHaveLength(10);
      // Variant 11 has 1100, Variant 10 has 1000 ... Variant 2 has 200 (lowest of top 10).
      // Variant 1 has total 300 (100 from o1 + 200 from o2) with updated SKU-1-UPDATED!
      expect(body.topVariants[0]).toMatchObject({
        variantId: variantIds[10],
        sku: 'SKU-11',
        quantity: 1,
        revenueMinor: 1100,
      });
      const v1Entry = body.topVariants.find((v) => v.variantId === variantIds[0]);
      expect(v1Entry).toMatchObject({
        sku: 'SKU-1-UPDATED',
        quantity: 3,
        revenueMinor: 300,
      });
      // Variant 2 (revenue 200) is 11th and excluded
      expect(body.topVariants.find((v) => v.variantId === variantIds[1])).toBeUndefined();
      expect(body.lowStockCount).toBe(2);
    });

    it('computes goods-only revenue (net of discount, excluding delivery fee) and excludes cancelled orders', async () => {
      const { tenant, north, ownerCookie } = await seedShop('analytics-goods-revenue');
      const prod = await createProduct(ownerCookie, tenant.id, north.id, {
        name: 'Canvas Bag',
        variants: [{ sku: 'BAG-1', priceMinor: 1000, openingStock: 20 }],
      });
      const cust = await createCustomer(
        ownerCookie,
        tenant.id,
        north.id,
        'Tariq',
        '+8801711000020',
      );
      const variantId = prod.variants[0]!.id;

      // Non-cancelled (pending) order: subtotal 2000, discount 200, delivery fee 150 => total 1950, goods revenue 1800
      const activeOrder = await createOrder(
        ownerCookie,
        tenant.id,
        north.id,
        cust.id,
        [{ variantId, quantity: 2 }],
        { discountMinor: 200, deliveryFeeMinor: 150 },
      );
      expect(activeOrder.totalMinor).toBe(1950);

      // Cancelled order on the same day: must add nothing to revenue, orderCount, or topVariants
      const cancelledOrder = await createOrder(
        ownerCookie,
        tenant.id,
        north.id,
        cust.id,
        [{ variantId, quantity: 1 }],
        { discountMinor: 100, deliveryFeeMinor: 150 },
      );
      const cancelRes = await request(
        ownerCookie,
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/orders/${cancelledOrder.id}/cancel`,
        { reason: 'Customer cancelled' },
      );
      expect(cancelRes.status).toBe(200);

      await harness.container.db
        .update(orders)
        .set({ createdAt: new Date('2026-12-12T06:00:00.000Z') })
        .where(eq(orders.id, activeOrder.id));
      await harness.container.db
        .update(orders)
        .set({ createdAt: new Date('2026-12-12T08:00:00.000Z') })
        .where(eq(orders.id, cancelledOrder.id));

      const res = await request(
        ownerCookie,
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/analytics?from=2026-12-12&to=2026-12-12`,
      );
      expect(res.status).toBe(200);
      const body = CommerceAnalyticsDtoSchema.parse(await res.json());

      expect(body.revenueByDay).toEqual([
        { date: '2026-12-12', revenueMinor: 1800, orderCount: 1 },
      ]);
      expect(body.totals).toMatchObject({
        revenueMinor: 1800,
        orderCount: 1,
        averageOrderMinor: 1800,
      });
      expect(body.ordersByStatus).toEqual({
        pending: 1,
        confirmed: 0,
        shipped: 0,
        delivered: 0,
        cancelled: 1,
      });
      expect(body.topVariants).toHaveLength(1);
      expect(body.topVariants[0]).toMatchObject({
        variantId,
        quantity: 2,
        revenueMinor: 2000,
      });
    });

    it('allows a /t/{slug} tenant member holding both order.read and stock.read', async () => {
      const { tenant, north } = await seedShop('analytics-member');
      const memberCookie = await createTenantMemberCookie({
        tenantId: tenant.id,
        officeId: north.id,
        email: 'analyst@analytics-member.test',
        roleKey: 'analyst',
        permissions: [
          PERMISSIONS.OFFICE_COMMERCE_ORDER_READ,
          PERMISSIONS.OFFICE_COMMERCE_STOCK_READ,
        ],
      });

      const res = await request(
        memberCookie,
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/analytics?from=2026-12-15&to=2026-12-16`,
      );
      expect(res.status).toBe(200);
      const body = CommerceAnalyticsDtoSchema.parse(await res.json());
      expect(body.totals).toEqual({
        revenueMinor: 0,
        orderCount: 0,
        averageOrderMinor: 0,
        newCustomers: 0,
      });
    });
  });

  describe('edge cases', () => {
    it('returns zeros, zero-filled days, and empty topVariants for an empty office', async () => {
      const { tenant, north, ownerCookie } = await seedShop('analytics-empty');
      const res = await request(
        ownerCookie,
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/analytics?from=2026-12-14&to=2026-12-16`,
      );
      expect(res.status).toBe(200);
      const body = CommerceAnalyticsDtoSchema.parse(await res.json());
      expect(body).toEqual({
        revenueByDay: [
          { date: '2026-12-14', revenueMinor: 0, orderCount: 0 },
          { date: '2026-12-15', revenueMinor: 0, orderCount: 0 },
          { date: '2026-12-16', revenueMinor: 0, orderCount: 0 },
        ],
        ordersByStatus: {
          pending: 0,
          confirmed: 0,
          shipped: 0,
          delivered: 0,
          cancelled: 0,
        },
        totals: {
          revenueMinor: 0,
          orderCount: 0,
          averageOrderMinor: 0,
          newCustomers: 0,
        },
        topVariants: [],
        lowStockCount: 0,
      });
    });

    it('buckets orders around Asia/Dhaka midnight (17:59:59Z vs 18:00:00Z) and respects inclusive/exclusive bounds', async () => {
      const { tenant, north, ownerCookie } = await seedShop('analytics-midnight');
      const prod = await createProduct(ownerCookie, tenant.id, north.id, {
        name: 'Midnight Tea',
        variants: [{ sku: 'TEA-1', priceMinor: 500, openingStock: 20, lowStockThreshold: 25 }],
      });
      const cust = await createCustomer(
        ownerCookie,
        tenant.id,
        north.id,
        'Nadia',
        '+8801711000010',
      );

      const beforeStart = await createOrder(ownerCookie, tenant.id, north.id, cust.id, [
        { variantId: prod.variants[0]!.id, quantity: 1 },
      ]);
      const atStart = await createOrder(ownerCookie, tenant.id, north.id, cust.id, [
        { variantId: prod.variants[0]!.id, quantity: 1 },
      ]);
      const beforeMidnight = await createOrder(ownerCookie, tenant.id, north.id, cust.id, [
        { variantId: prod.variants[0]!.id, quantity: 1 },
      ]);
      const afterMidnight = await createOrder(ownerCookie, tenant.id, north.id, cust.id, [
        { variantId: prod.variants[0]!.id, quantity: 2 },
      ]);
      const atExclusiveEnd = await createOrder(ownerCookie, tenant.id, north.id, cust.id, [
        { variantId: prod.variants[0]!.id, quantity: 3 },
      ]);

      // Range: 2026-12-15 to 2026-12-16 in Asia/Dhaka => [2026-12-14T18:00:00Z, 2026-12-16T18:00:00Z)
      await harness.container.db
        .update(orders)
        .set({ createdAt: new Date('2026-12-14T17:59:59.999Z') }) // 2026-12-14 23:59:59 Dhaka (outside)
        .where(eq(orders.id, beforeStart.id));
      await harness.container.db
        .update(orders)
        .set({ createdAt: new Date('2026-12-14T18:00:00.000Z') }) // 2026-12-15 00:00:00 Dhaka (inclusive start)
        .where(eq(orders.id, atStart.id));
      await harness.container.db
        .update(orders)
        .set({ createdAt: new Date('2026-12-15T17:59:59.000Z') }) // 2026-12-15 23:59:59 Dhaka
        .where(eq(orders.id, beforeMidnight.id));
      await harness.container.db
        .update(orders)
        .set({ createdAt: new Date('2026-12-15T18:00:00.000Z') }) // 2026-12-16 00:00:00 Dhaka
        .where(eq(orders.id, afterMidnight.id));
      await harness.container.db
        .update(orders)
        .set({ createdAt: new Date('2026-12-16T18:00:00.000Z') }) // 2026-12-17 00:00:00 Dhaka (exclusive end)
        .where(eq(orders.id, atExclusiveEnd.id));

      const res = await request(
        ownerCookie,
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/analytics?from=2026-12-15&to=2026-12-16`,
      );
      expect(res.status).toBe(200);
      const body = CommerceAnalyticsDtoSchema.parse(await res.json());
      expect(body.revenueByDay).toEqual([
        { date: '2026-12-15', revenueMinor: 1000, orderCount: 2 },
        { date: '2026-12-16', revenueMinor: 1000, orderCount: 1 },
      ]);
      // lowStockCount is current inventory regardless of historical date range
      expect(body.lowStockCount).toBe(1);

      const oldRangeRes = await request(
        ownerCookie,
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/analytics?from=2025-01-01&to=2025-01-02`,
      );
      expect(oldRangeRes.status).toBe(200);
      const oldBody = CommerceAnalyticsDtoSchema.parse(await oldRangeRes.json());
      expect(oldBody.lowStockCount).toBe(1);
    });

    it('defaults to 30 days ending today in Asia/Dhaka when from and to are omitted', async () => {
      const { tenant, north, ownerCookie } = await seedShop('analytics-default');
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2026-12-16T18:30:00.000Z')); // 2026-12-17 00:30 Asia/Dhaka
        const res = await request(
          ownerCookie,
          'GET',
          `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/analytics`,
        );
        expect(res.status).toBe(200);
        const body = CommerceAnalyticsDtoSchema.parse(await res.json());
        expect(body.revenueByDay).toHaveLength(30);
        expect(body.revenueByDay[0]?.date).toBe('2026-11-18');
        expect(body.revenueByDay[29]?.date).toBe('2026-12-17');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('error cases', () => {
    it('returns 422 for reversed range, >366 days, or invalid date format', async () => {
      const { tenant, north, ownerCookie } = await seedShop('analytics-errors');
      const base = `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/analytics`;

      const reversed = await request(ownerCookie, 'GET', `${base}?from=2026-12-17&to=2026-12-16`);
      await expectError(reversed, 422, 'VALIDATION_ERROR');

      const tooLong = await request(ownerCookie, 'GET', `${base}?from=2025-01-01&to=2026-01-02`);
      await expectError(tooLong, 422, 'VALIDATION_ERROR');

      const isoDatetime = await request(
        ownerCookie,
        'GET',
        `${base}?from=2026-12-10T00:00:00Z&to=2026-12-16`,
      );
      await expectError(isoDatetime, 422, 'VALIDATION_ERROR');
    });

    it('enforces 401 unauthenticated, 403 missing permissions, and 403 MODULE_NOT_ENABLED', async () => {
      const { tenant, north, ownerCookie } = await seedShop('analytics-authz');
      const base = `/api/v1/tenants/${tenant.id}/offices/${north.id}/commerce/analytics`;

      const unauth = await request('', 'GET', base);
      await expectError(unauth, 401, 'UNAUTHORIZED');

      const onlyOrderRead = await createTenantMemberCookie({
        tenantId: tenant.id,
        officeId: north.id,
        email: 'order-only@analytics-authz.test',
        roleKey: 'order_only',
        permissions: [PERMISSIONS.OFFICE_COMMERCE_ORDER_READ],
      });
      await expectError(await request(onlyOrderRead, 'GET', base), 403, 'FORBIDDEN');

      const onlyStockRead = await createTenantMemberCookie({
        tenantId: tenant.id,
        officeId: north.id,
        email: 'stock-only@analytics-authz.test',
        roleKey: 'stock_only',
        permissions: [PERMISSIONS.OFFICE_COMMERCE_STOCK_READ],
      });
      await expectError(await request(onlyStockRead, 'GET', base), 403, 'FORBIDDEN');

      const disableRes = await request(
        ownerCookie,
        'DELETE',
        `/api/v1/tenants/${tenant.id}/offices/${north.id}/modules/products`,
      );
      expect(disableRes.status).toBe(200);
      await expectError(await request(ownerCookie, 'GET', base), 403, 'MODULE_NOT_ENABLED');
    });
  });

  describe('data isolation', () => {
    it('never leaks orders, items, customers, or low-stock variants across offices or tenants', async () => {
      const shopA = await seedShop('analytics-iso-a');
      const shopB = await seedShop('analytics-iso-b');

      // Seed data in shopA.south and shopB.north, keep shopA.north empty
      for (const target of [
        { cookie: shopA.ownerCookie, tenantId: shopA.tenant.id, officeId: shopA.south.id },
        { cookie: shopB.ownerCookie, tenantId: shopB.tenant.id, officeId: shopB.north.id },
      ]) {
        const prod = await createProduct(target.cookie, target.tenantId, target.officeId, {
          name: 'Other Item',
          variants: [{ sku: 'OTH-1', priceMinor: 900, openingStock: 1, lowStockThreshold: 10 }],
        });
        const cust = await createCustomer(
          target.cookie,
          target.tenantId,
          target.officeId,
          'Other Cust',
          '+8801711999999',
        );
        await createOrder(target.cookie, target.tenantId, target.officeId, cust.id, [
          { variantId: prod.variants[0]!.id, quantity: 1 },
        ]);
      }

      const res = await request(
        shopA.ownerCookie,
        'GET',
        `/api/v1/tenants/${shopA.tenant.id}/offices/${shopA.north.id}/commerce/analytics`,
      );
      expect(res.status).toBe(200);
      const body = CommerceAnalyticsDtoSchema.parse(await res.json());
      expect(body.totals).toEqual({
        revenueMinor: 0,
        orderCount: 0,
        averageOrderMinor: 0,
        newCustomers: 0,
      });
      expect(body.topVariants).toEqual([]);
      expect(body.lowStockCount).toBe(0);

      // Verify shopA owner cannot query shopB office
      const crossTenantRes = await request(
        shopA.ownerCookie,
        'GET',
        `/api/v1/tenants/${shopB.tenant.id}/offices/${shopB.north.id}/commerce/analytics`,
      );
      await expectError(crossTenantRes, 403, 'FORBIDDEN');
    });
  });
});
