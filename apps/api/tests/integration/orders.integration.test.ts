import {
  ApiErrorSchema,
  CustomerDetailDtoSchema,
  OrderDetailDtoSchema,
  OrderListDtoSchema,
  ProductDetailDtoSchema,
  StockMovementListDtoSchema,
} from '@qrew/contracts';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { officeSettings, orders } from '../../src/modules/commerce/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { setOfficeModule } from '../helpers/office-modules.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

describe('Orders', () => {
  let harness: TestHarness;
  let keys = 0;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  beforeEach(async () => {
    await harness.resetDatabase();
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

  /** A tenant with offices North and South, commerce enabled in both, and a signed-in owner. */
  async function seedShop(slug: string) {
    const { authzRepo, tenancyRepo, userDirectory, passwordHasher } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: slug, slug });
    const [north, south] = await Promise.all(
      ['north', 'south'].map((office) =>
        tenancyRepo.insertOffice({ tenantId: tenant.id, name: office, slug: office }),
      ),
    );
    if (!north || !south) throw new Error('offices were not seeded');
    await harness.container.db.insert(officeSettings).values([
      { tenantId: tenant.id, officeId: north.id, currency: 'BDT' },
      { tenantId: tenant.id, officeId: south.id, currency: 'BDT' },
    ]);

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
    for (const officeItem of [north, south]) {
      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: officeItem.id,
        membershipId: membership.id,
        roleId: roles.office_owner,
      });
    }
    const signIn = await request('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    expect(signIn.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(signIn);
    const cookie = jar.toHeader();

    const office = (officeId: string) => `/api/v1/tenants/${tenant.id}/offices/${officeId}`;
    for (const { id } of [north, south]) {
      for (const moduleKey of [
        'products',
        'inventory',
        'orders',
        'clients',
        'office_config',
      ] as const) {
        await harness.container.officeModuleRepo.enableModule({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(id),
          moduleKey,
          enabledBy: null,
        });
      }
    }
    return {
      roles,
      tenant,
      north,
      south,
      cookie,
      membershipId: membership.id,
      office,
      shop: `${office(north.id)}/commerce`,
      otherShop: `${office(south.id)}/commerce`,
    };
  }

  /** A `/t/{slug}` member of North holding the given office role. */
  async function seedMember(
    seeded: Awaited<ReturnType<typeof seedShop>>,
    name: string,
    officeRoleId: string,
  ) {
    const { authzRepo, tenancyRepo } = harness.container;
    const tenantId = seeded.tenant.id;
    const emptyRole = await authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantId),
      officeId: null,
      scopeType: 'tenant',
      key: name,
      name,
      permissions: [],
    });
    const membership = await tenancyRepo.insertMembership({
      tenantId,
      userId: null,
      email: `${name}@qrew.test`,
      name,
      roleId: emptyRole.id,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId,
      officeId: seeded.north.id,
      membershipId: membership.id,
      roleId: officeRoleId,
    });
    const token = `token-${membership.id}`;
    await tenancyRepo.insertMemberSession({
      tenantId,
      membershipId: membership.id,
      tokenHash: hashMemberToken(token),
      expiresAt: new Date(Date.now() + 60_000),
    });
    return `qrew_member_session=${token}`;
  }

  type Shop = Awaited<ReturnType<typeof seedShop>>;

  async function createProduct(
    cookie: string,
    shop: string,
    sku: string,
    initialStock: number,
    priceMinor = 100,
  ) {
    const res = await request(cookie, 'POST', `${shop}/products`, {
      name: `Product ${sku}`,
      variants: [{ sku, priceMinor, initialStock }],
    });
    expect(res.status).toBe(201);
    const product = ProductDetailDtoSchema.parse(await res.json());
    const [variant] = product.variants;
    if (!variant) throw new Error('variant was not created');
    return { productId: product.id, variantId: variant.id };
  }

  async function createCustomer(cookie: string, shop: string, body: unknown = { name: 'Rahim' }) {
    const res = await request(cookie, 'POST', `${shop}/customers`, body);
    expect(res.status).toBe(201);
    return CustomerDetailDtoSchema.parse(await res.json()).id;
  }

  function postOrder(cookie: string, shop: string, body: unknown, key = `key-${++keys}`) {
    return request(cookie, 'POST', `${shop}/orders`, body, { 'idempotency-key': key });
  }

  async function createOrder(cookie: string, shop: string, body: unknown, key?: string) {
    const res = await postOrder(cookie, shop, body, key);
    expect(res.status).toBe(201);
    return OrderDetailDtoSchema.parse(await res.json());
  }

  function setStatus(cookie: string, shop: string, orderId: string, status: string) {
    return request(cookie, 'POST', `${shop}/orders/${orderId}/status`, { status });
  }

  function cancel(cookie: string, shop: string, orderId: string, reason = 'Changed mind') {
    return request(cookie, 'POST', `${shop}/orders/${orderId}/cancel`, { reason });
  }

  async function listOrders(cookie: string, shop: string, query = '') {
    const res = await request(cookie, 'GET', `${shop}/orders${query}`);
    expect(res.status).toBe(200);
    return OrderListDtoSchema.parse(await res.json());
  }

  async function movements(cookie: string, shop: string, query = '') {
    const res = await request(cookie, 'GET', `${shop}/stock/movements${query}`);
    expect(res.status).toBe(200);
    return StockMovementListDtoSchema.parse(await res.json()).items;
  }

  async function stockOf(cookie: string, shop: string, productId: string) {
    const res = await request(cookie, 'GET', `${shop}/products/${productId}`);
    return ProductDetailDtoSchema.parse(await res.json()).variants[0]?.stockOnHand;
  }

  async function customerTotals(cookie: string, shop: string, customerId: string) {
    const res = await request(cookie, 'GET', `${shop}/customers/${customerId}`);
    const { orderCount, totalSpentMinor } = CustomerDetailDtoSchema.parse(await res.json());
    return { orderCount, totalSpentMinor };
  }

  /** A shop with a customer, a shirt (10 in stock, 500) and a cap (5 in stock, 200). */
  async function seedCatalog(slug: string) {
    const seeded: Shop = await seedShop(slug);
    const { cookie, shop } = seeded;
    const shirt = await createProduct(cookie, shop, 'SHIRT', 10, 500);
    const cap = await createProduct(cookie, shop, 'CAP', 5, 200);
    const customerId = await createCustomer(cookie, shop, {
      name: 'Rahim',
      phone: '01711-000001',
    });
    const oneShirt = { customerId, items: [{ variantId: shirt.variantId, quantity: 1 }] };
    return { ...seeded, shirt, cap, customerId, oneShirt };
  }

  describe('happy paths', () => {
    it('creates a two item order and takes it through to delivery', async () => {
      const s = await seedCatalog('happy');

      const order = await createOrder(s.cookie, s.shop, {
        customerId: s.customerId,
        items: [
          { variantId: s.shirt.variantId, quantity: 2 },
          { variantId: s.cap.variantId, quantity: 1 },
        ],
        shippingAddress: 'Dhanmondi, Dhaka',
        discountMinor: 100,
        deliveryFeeMinor: 60,
      });

      expect(order).toMatchObject({
        number: 1001,
        status: 'pending',
        customerName: 'Rahim',
        customerPhone: '01711000001',
        subtotalMinor: 1200,
        discountMinor: 100,
        deliveryFeeMinor: 60,
        totalMinor: 1160,
        currency: 'BDT',
        createdBy: s.membershipId,
      });
      expect(
        order.items.map((i) => [i.sku, i.quantity, i.unitPriceMinor, i.lineTotalMinor]),
      ).toEqual([
        ['SHIRT', 2, 500, 1000],
        ['CAP', 1, 200, 200],
      ]);
      expect(await stockOf(s.cookie, s.shop, s.shirt.productId)).toBe(8);
      expect(await stockOf(s.cookie, s.shop, s.cap.productId)).toBe(4);
      const sold = await movements(s.cookie, s.shop, '?reason=order');
      expect(sold.map((m) => [m.delta, m.orderId])).toEqual(
        expect.arrayContaining([
          [-2, order.id],
          [-1, order.id],
        ]),
      );

      for (const status of ['confirmed', 'shipped', 'delivered']) {
        const res = await setStatus(s.cookie, s.shop, order.id, status);
        expect(res.status).toBe(200);
        expect(OrderDetailDtoSchema.parse(await res.json()).status).toBe(status);
      }
      expect(await customerTotals(s.cookie, s.shop, s.customerId)).toEqual({
        orderCount: 1,
        totalSpentMinor: 1160,
      });
    });

    it('cancels a confirmed order and returns its stock', async () => {
      const s = await seedCatalog('cancel');
      const order = await createOrder(s.cookie, s.shop, {
        customerId: s.customerId,
        items: [
          { variantId: s.shirt.variantId, quantity: 3 },
          { variantId: s.cap.variantId, quantity: 2 },
        ],
      });
      await setStatus(s.cookie, s.shop, order.id, 'confirmed');

      const res = await cancel(s.cookie, s.shop, order.id, 'Customer called');

      expect(res.status).toBe(200);
      const cancelled = OrderDetailDtoSchema.parse(await res.json());
      expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'Customer called' });
      expect(cancelled.cancelledAt).not.toBeNull();
      expect(await movements(s.cookie, s.shop, '?reason=order_cancel')).toHaveLength(2);
      expect(await stockOf(s.cookie, s.shop, s.shirt.productId)).toBe(10);
      expect(await stockOf(s.cookie, s.shop, s.cap.productId)).toBe(5);
      expect(await customerTotals(s.cookie, s.shop, s.customerId)).toEqual({
        orderCount: 0,
        totalSpentMinor: 0,
      });
      const logs = await harness.container.authzRepo.listAuditLogs({
        tenantId: asTenantId(s.tenant.id),
      });
      const actions = logs.map((log) => log.action);
      expect(actions.filter((a) => a.startsWith('office.commerce.order.')).sort()).toEqual([
        'office.commerce.order.cancelled',
        'office.commerce.order.created',
        'office.commerce.order.status_changed',
      ]);
      expect(JSON.stringify(logs.map((log) => log.metadata))).not.toContain('01711000001');
    });

    it('filters and searches the list, and reads one order', async () => {
      const s = await seedCatalog('list');
      const first = await createOrder(s.cookie, s.shop, s.oneShirt);
      const karim = await createCustomer(s.cookie, s.shop, { name: 'Karim' });
      const second = await createOrder(s.cookie, s.shop, { ...s.oneShirt, customerId: karim });
      await setStatus(s.cookie, s.shop, second.id, 'confirmed');

      const numbers = async (query: string) =>
        (await listOrders(s.cookie, s.shop, query)).items.map((o) => o.number);
      expect(await numbers('')).toEqual([1002, 1001]);
      expect(await numbers('?status=confirmed')).toEqual([1002]);
      expect(await numbers(`?customerId=${s.customerId}`)).toEqual([1001]);
      expect(await numbers('?source=admin')).toEqual([1002, 1001]);
      expect(await numbers('?source=web')).toEqual([]);
      await harness.container.db
        .update(orders)
        .set({ source: 'web' })
        .where(eq(orders.id, second.id));
      expect(await numbers('?source=web')).toEqual([1002]);
      expect(await numbers('?source=web&status=pending')).toEqual([]);
      expect(await numbers('?search=%231002')).toEqual([1002]);
      expect(await numbers('?search=1001')).toEqual([1001]);
      expect(await numbers('?search=kari')).toEqual([1002]);
      expect(await numbers('?search=01711-000001')).toEqual([1001]);
      expect(await numbers(`?from=${first.createdAt}&to=${second.createdAt}`)).toEqual([
        1002, 1001,
      ]);
      expect(await numbers('?to=2000-01-01T00:00:00Z')).toEqual([]);
      expect((await listOrders(s.cookie, s.shop, '?pageSize=1&page=2')).meta).toMatchObject({
        totalItems: 2,
        totalPages: 2,
      });
      const read = await request(s.cookie, 'GET', `${s.shop}/orders/${first.id}`);
      expect(OrderDetailDtoSchema.parse(await read.json())).toEqual(first);
    });

    it('works for a tenant member with an office role', async () => {
      const s = await seedCatalog('member');
      const role = await harness.container.authzRepo.insertCustomRole({
        tenantId: asTenantId(s.tenant.id),
        officeId: null,
        scopeType: 'office',
        key: 'order-staff',
        name: 'Order staff',
        permissions: ['office.commerce.order.create', 'office.commerce.order.read'],
      });
      const member = await seedMember(s, 'staff', role.id);

      const order = await createOrder(member, s.shop, s.oneShirt);

      expect((await listOrders(member, s.shop)).items.map((o) => o.id)).toEqual([order.id]);
    });
  });

  async function putOrdersConfig(s: Awaited<ReturnType<typeof seedCatalog>>, config: unknown) {
    await harness.container.officeModuleRepo.enableModule({
      tenantId: asTenantId(s.tenant.id),
      officeId: asOfficeId(s.north.id),
      moduleKey: 'orders',
      enabledBy: null,
    });
    return request(s.cookie, 'PUT', `${s.office(s.north.id)}/modules/orders/config`, {
      expectedVersion: 0,
      config,
    });
  }

  describe('numbering', () => {
    it('numbers new orders from the configured format and leaves old orders alone', async () => {
      const s = await seedCatalog('numbering');
      const before = await createOrder(s.cookie, s.shop, s.oneShirt);
      const put = await putOrdersConfig(s, {
        numbering: { prefix: 'ORD', format: '{PREFIX}-{YYYY}-{SEQ:4}', resetPeriod: 'yearly' },
      });
      expect(put.status).toBe(200);

      const first = await createOrder(s.cookie, s.shop, s.oneShirt);
      const second = await createOrder(s.cookie, s.shop, s.oneShirt);

      const year = new Date().getUTCFullYear();
      expect(before.displayNumber).toBe('#1001');
      expect([first.displayNumber, second.displayNumber]).toEqual([
        `ORD-${year}-0001`,
        `ORD-${year}-0002`,
      ]);
      expect([first.number, second.number]).toEqual([1002, 1003]);
    });

    it('never repeats an order number when the reset period changes', async () => {
      const s = await seedCatalog('numbering-reset');
      const numbers: string[] = [];
      for (const resetPeriod of ['never', 'yearly']) {
        await harness.container.db.execute(
          sql`delete from office_module_configs where module_key = 'orders'`,
        );
        const put = await putOrdersConfig(s, {
          numbering: { format: 'O-{YYYY}-{SEQ:3}', resetPeriod },
        });
        expect(put.status).toBe(200);
        for (let i = 0; i < 2; i += 1) {
          numbers.push((await createOrder(s.cookie, s.shop, s.oneShirt)).displayNumber);
        }
      }
      expect(numbers.map((number) => number.slice(-3))).toEqual(['001', '002', '003', '004']);
    });

    it('rejects a config format with two {SEQ} tokens', async () => {
      const s = await seedCatalog('numbering-bad');
      const put = await putOrdersConfig(s, { numbering: { format: '{SEQ}-{SEQ}' } });
      expect(put.status).toBe(422);
    });
  });

  describe('edge cases', () => {
    it('merges the same variant named twice into one line', async () => {
      const s = await seedCatalog('merge');

      const order = await createOrder(s.cookie, s.shop, {
        customerId: s.customerId,
        items: [
          { variantId: s.shirt.variantId, quantity: 1 },
          { variantId: s.shirt.variantId, quantity: 2 },
        ],
      });

      expect(order.items.map((i) => [i.quantity, i.lineTotalMinor])).toEqual([[3, 1500]]);
      expect(await movements(s.cookie, s.shop, '?reason=order')).toHaveLength(1);
    });

    it('replays a retried create without taking stock again', async () => {
      const s = await seedCatalog('replay');
      const first = await createOrder(s.cookie, s.shop, s.oneShirt, 'retry-1');
      await setStatus(s.cookie, s.shop, first.id, 'confirmed');

      const replayed = await createOrder(s.cookie, s.shop, s.oneShirt, 'retry-1');

      expect(replayed).toEqual(first);
      expect((await listOrders(s.cookie, s.shop)).meta.totalItems).toBe(1);
      expect(await movements(s.cookie, s.shop, '?reason=order')).toHaveLength(1);
      expect(await stockOf(s.cookie, s.shop, s.shirt.productId)).toBe(9);
    });

    it('creates one order when the same key is sent twice at once', async () => {
      const s = await seedCatalog('twice');

      const [a, b] = await Promise.all(
        [1, 2].map(() => createOrder(s.cookie, s.shop, s.oneShirt, 'same')),
      );

      expect(a).toEqual(b);
      expect(await stockOf(s.cookie, s.shop, s.shirt.productId)).toBe(9);
    });

    it('lets exactly one of two orders take the last unit', async () => {
      const s = await seedCatalog('race');
      const last = await createProduct(s.cookie, s.shop, 'LAST', 1);
      const body = { ...s.oneShirt, items: [{ variantId: last.variantId, quantity: 1 }] };

      // Two customers, so only the variant lock makes the orders wait for each other.
      const karim = await createCustomer(s.cookie, s.shop, { name: 'Karim' });

      const results = await Promise.all(
        [s.customerId, karim].map((customerId) =>
          postOrder(s.cookie, s.shop, { ...body, customerId }),
        ),
      );

      expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
      const rejected = results.find((res) => res.status === 409);
      if (!rejected) throw new Error('no request was rejected');
      await expectError(rejected, 409, 'INSUFFICIENT_STOCK');
      expect(await stockOf(s.cookie, s.shop, last.productId)).toBe(0);
    });

    it('does not deadlock when two orders name the same variants in opposite order', async () => {
      const s = await seedCatalog('opposite');
      const karim = await createCustomer(s.cookie, s.shop, { name: 'Karim' });
      const items = [s.shirt, s.cap].map(({ variantId }) => ({ variantId, quantity: 1 }));

      const [a, b] = await Promise.all([
        createOrder(s.cookie, s.shop, { customerId: s.customerId, items }),
        createOrder(s.cookie, s.shop, { customerId: karim, items: [...items].reverse() }),
      ]);

      expect([a.number, b.number].sort()).toEqual([1001, 1002]);
      expect(await stockOf(s.cookie, s.shop, s.cap.productId)).toBe(3);
    });

    it('uses the office currency when the office has one', async () => {
      const s = await seedCatalog('currency');
      await harness.container.db
        .insert(officeSettings)
        .values({ tenantId: s.tenant.id, officeId: s.north.id, currency: 'USD' })
        .onConflictDoUpdate({ target: officeSettings.officeId, set: { currency: 'USD' } });

      expect((await createOrder(s.cookie, s.shop, s.oneShirt)).currency).toBe('USD');
    });

    it('takes a variant id in either case', async () => {
      const s = await seedCatalog('casing');
      const { variantId } = s.shirt;

      const order = await createOrder(s.cookie, s.shop, {
        customerId: s.customerId,
        items: [
          { variantId: variantId.toUpperCase(), quantity: 1 },
          { variantId, quantity: 1 },
        ],
      });

      expect(order.items.map((i) => [i.variantId, i.quantity])).toEqual([[variantId, 2]]);
    });

    it('keeps the sold snapshot when the product changes', async () => {
      const s = await seedCatalog('snapshot');
      const order = await createOrder(s.cookie, s.shop, s.oneShirt);
      const { productId, variantId } = s.shirt;

      await request(s.cookie, 'PATCH', `${s.shop}/products/${productId}`, { name: 'Renamed' });
      await request(s.cookie, 'PATCH', `${s.shop}/variants/${variantId}`, {
        sku: 'NEW',
        priceMinor: 999,
      });
      await request(s.cookie, 'POST', `${s.shop}/products/${productId}/archive`);

      const read = await request(s.cookie, 'GET', `${s.shop}/orders/${order.id}`);
      expect(OrderDetailDtoSchema.parse(await read.json()).items).toEqual(order.items);
      // Cancelling still returns the stock of an archived variant.
      expect((await cancel(s.cookie, s.shop, order.id)).status).toBe(200);
      expect(await stockOf(s.cookie, s.shop, productId)).toBe(10);
    });

    it('numbers each office separately and frees the key of a failed create', async () => {
      const s = await seedCatalog('numbers');
      const tooMany = { ...s.oneShirt, items: [{ variantId: s.shirt.variantId, quantity: 11 }] };
      expect((await postOrder(s.cookie, s.shop, tooMany, 'k')).status).toBe(409);

      expect((await createOrder(s.cookie, s.shop, s.oneShirt, 'k')).number).toBe(1001);

      const hat = await createProduct(s.cookie, s.otherShop, 'HAT', 1);
      const customerId = await createCustomer(s.cookie, s.otherShop);
      const items = [{ variantId: hat.variantId, quantity: 1 }];
      const south = await createOrder(s.cookie, s.otherShop, { customerId, items }, 'k');
      expect(south.number).toBe(1001);
    });
  });

  describe('error cases', () => {
    it('rejects a missing key, a reused key and a discount above the subtotal', async () => {
      const s = await seedCatalog('input');

      const noKey = await request(s.cookie, 'POST', `${s.shop}/orders`, s.oneShirt);
      await expectError(noKey, 422, 'VALIDATION_ERROR');

      const discount = await postOrder(s.cookie, s.shop, { ...s.oneShirt, discountMinor: 501 });
      const error = await expectError(discount, 422, 'VALIDATION_ERROR');
      expect(error.details?.[0]?.field).toBe('discountMinor');

      const priced = await postOrder(s.cookie, s.shop, { ...s.oneShirt, totalMinor: 1 });
      await expectError(priced, 422, 'VALIDATION_ERROR');

      await createOrder(s.cookie, s.shop, s.oneShirt, 'used');
      const reused = await postOrder(s.cookie, s.shop, { ...s.oneShirt, note: 'x' }, 'used');
      await expectError(reused, 409, 'IDEMPOTENCY_KEY_REUSED');
      expect(await stockOf(s.cookie, s.shop, s.shirt.productId)).toBe(9);
    });

    it('rolls everything back on a shortage and names each short line', async () => {
      const s = await seedCatalog('short');

      const res = await postOrder(s.cookie, s.shop, {
        customerId: s.customerId,
        items: [
          { variantId: s.shirt.variantId, quantity: 11 },
          { variantId: s.cap.variantId, quantity: 6 },
        ],
      });

      const error = await expectError(res, 409, 'INSUFFICIENT_STOCK');
      expect(error.details?.map((d) => d.field)).toEqual(['items.0.quantity', 'items.1.quantity']);
      expect((await listOrders(s.cookie, s.shop)).meta.totalItems).toBe(0);
      expect(await movements(s.cookie, s.shop, '?reason=order')).toEqual([]);
      expect((await createOrder(s.cookie, s.shop, s.oneShirt)).number).toBe(1001);
    });

    it('refuses archived records and records of another office', async () => {
      const s = await seedCatalog('records');
      const elsewhere = await createProduct(s.cookie, s.otherShop, 'SOUTH', 5);
      const stranger = await createCustomer(s.cookie, s.otherShop);

      const wrongVariant = await postOrder(s.cookie, s.shop, {
        ...s.oneShirt,
        items: [{ variantId: elsewhere.variantId, quantity: 1 }],
      });
      await expectError(wrongVariant, 404, 'VARIANT_NOT_FOUND');
      const wrongCustomer = await postOrder(s.cookie, s.shop, {
        ...s.oneShirt,
        customerId: stranger,
      });
      await expectError(wrongCustomer, 404, 'CUSTOMER_NOT_FOUND');

      await request(s.cookie, 'POST', `${s.shop}/products/${s.shirt.productId}/archive`);
      await expectError(await postOrder(s.cookie, s.shop, s.oneShirt), 409, 'RECORD_ARCHIVED');
      await request(s.cookie, 'POST', `${s.shop}/customers/${s.customerId}/archive`);
      const archived = await postOrder(s.cookie, s.shop, {
        customerId: s.customerId,
        items: [{ variantId: s.cap.variantId, quantity: 1 }],
      });
      await expectError(archived, 409, 'RECORD_ARCHIVED');
    });

    it('refuses invalid transitions', async () => {
      const s = await seedCatalog('transitions');
      const order = await createOrder(s.cookie, s.shop, s.oneShirt);
      const refused = async (res: Response) => {
        await expectError(res, 409, 'ORDER_INVALID_TRANSITION');
      };

      await refused(await setStatus(s.cookie, s.shop, order.id, 'shipped'));
      await refused(await setStatus(s.cookie, s.shop, order.id, 'cancelled'));
      await setStatus(s.cookie, s.shop, order.id, 'confirmed');
      await setStatus(s.cookie, s.shop, order.id, 'shipped');
      await refused(await cancel(s.cookie, s.shop, order.id));
      await setStatus(s.cookie, s.shop, order.id, 'delivered');
      await refused(await setStatus(s.cookie, s.shop, order.id, 'pending'));
      expect(await stockOf(s.cookie, s.shop, s.shirt.productId)).toBe(9);
    });

    it('refuses a cancel that would take stock above the cap', async () => {
      const s = await seedCatalog('limit');
      const order = await createOrder(s.cookie, s.shop, s.oneShirt);
      const { productId, variantId } = s.shirt;
      const filled = await request(
        s.cookie,
        'POST',
        `${s.shop}/variants/${variantId}/stock/receive`,
        { quantity: 1_000_000_000 - 9 },
      );
      expect(filled.status).toBe(201);

      await expectError(await cancel(s.cookie, s.shop, order.id), 409, 'STOCK_LIMIT_EXCEEDED');

      expect(await stockOf(s.cookie, s.shop, productId)).toBe(1_000_000_000);
      expect((await listOrders(s.cookie, s.shop)).items[0]?.status).toBe('pending');
    });

    it('returns stock only once when two cancels race', async () => {
      const s = await seedCatalog('cancel-race');
      const order = await createOrder(s.cookie, s.shop, s.oneShirt);

      const results = await Promise.all([1, 2].map(() => cancel(s.cookie, s.shop, order.id)));

      expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
      expect(await stockOf(s.cookie, s.shop, s.shirt.productId)).toBe(10);
    });

    it('enforces permissions, office isolation and the module gate', async () => {
      const acme = await seedCatalog('acme');
      const globex = await seedShop('globex');
      const order = await createOrder(acme.cookie, acme.shop, acme.oneShirt);

      const readerRole = await harness.container.authzRepo.insertCustomRole({
        tenantId: asTenantId(acme.tenant.id),
        officeId: asOfficeId(acme.north.id),
        scopeType: 'office',
        key: 'order-reader',
        name: 'Order Reader',
        permissions: ['office.commerce.order.read'],
      });
      const reader = await seedMember(acme, 'reader', readerRole.id);
      expect((await listOrders(reader, acme.shop)).meta.totalItems).toBe(1);
      expect((await postOrder(reader, acme.shop, acme.oneShirt)).status).toBe(403);
      expect((await setStatus(reader, acme.shop, order.id, 'confirmed')).status).toBe(403);
      expect((await cancel(reader, acme.shop, order.id)).status).toBe(403);
      expect((await request(reader, 'GET', `${acme.otherShop}/orders`)).status).toBe(403);
      expect((await request(globex.cookie, 'GET', `${acme.shop}/orders`)).status).toBe(403);

      for (const [cookie, shop] of [
        [acme.cookie, acme.otherShop],
        [globex.cookie, globex.shop],
      ] as const) {
        const read = await request(cookie, 'GET', `${shop}/orders/${order.id}`);
        await expectError(read, 404, 'ORDER_NOT_FOUND');
        await expectError(await cancel(cookie, shop, order.id), 404, 'ORDER_NOT_FOUND');
        const moved = await setStatus(cookie, shop, order.id, 'confirmed');
        await expectError(moved, 404, 'ORDER_NOT_FOUND');
      }

      await setOfficeModule(harness, acme.office(acme.north.id), 'orders', false);
      const off = await request(acme.cookie, 'GET', `${acme.shop}/orders`);
      await expectError(off, 403, 'MODULE_DISABLED');
    });
  });
});
