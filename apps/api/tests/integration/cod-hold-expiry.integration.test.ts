import {
  MAX_STOCK,
  OrderDetailDtoSchema,
  ProductDetailDtoSchema,
  StorefrontCheckoutDtoSchema,
} from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runStorefrontChannel } from '../../src/cli/storefront/run-storefront-channel.js';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
import {
  officeSettings,
  orders,
  productVariants,
  stockMovements,
} from '../../src/modules/commerce/infrastructure/schema.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';
const ORIGIN = 'https://shop.example.com';

describe('Unconfirmed storefront COD stock hold expiry (#119)', () => {
  let harness: TestHarness;
  let seq = 0;

  beforeAll(async () => {
    harness = await createTestHarness({
      turnstile: { verify: async (token) => token === 'human' },
    });
  });

  beforeEach(async () => {
    await harness.resetDatabase();
    seq += 1;
  });

  afterAll(async () => {
    await harness?.close();
  });

  function staffReq(cookie: string, method: string, path: string, body?: unknown, key?: string) {
    return harness.app.request(path, {
      method,
      headers: {
        cookie,
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  function checkout(
    publishableKey: string,
    body: unknown,
    idempotencyKey: string,
    ip = `203.0.113.${seq}`,
  ) {
    return harness.app.request('/api/storefront/v1/checkout', {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'x-forwarded-for': ip,
        'x-qrew-storefront-key': publishableKey,
        'idempotency-key': idempotencyKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  }

  async function seedShopWithProduct(initialStock = 10) {
    const { authzRepo, tenancyRepo, userDirectory, passwordHasher, officeModuleRepo, db } =
      harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: 'Test Shop', slug: 'test-shop' });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'Main Office',
      slug: 'main',
    });
    const email = `owner-${seq}@shop.test`;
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
    const signIn = await staffReq('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    expect(signIn.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(signIn);
    const cookie = jar.toHeader();

    for (const moduleKey of ['products', 'inventory', 'clients', 'orders', 'channels'] as const) {
      await officeModuleRepo.enableModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(office.id),
        moduleKey,
        enabledBy: null,
      });
    }
    await db
      .insert(officeSettings)
      .values({ tenantId: tenant.id, officeId: office.id, currency: 'BDT' })
      .onConflictDoNothing();

    const { channels } = await runStorefrontChannel(
      [
        'create',
        '--tenant-slug',
        'test-shop',
        '--office-slug',
        'main',
        '--name',
        'Main Website',
        '--origin',
        ORIGIN,
      ],
      { container: harness.container },
    );
    const channel = channels[0];
    if (!channel) throw new Error('storefront channel not created');

    const base = `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce`;
    const prodRes = await staffReq(cookie, 'POST', `${base}/products`, {
      name: 'Cotton Shirt',
      optionNames: ['Size'],
      fields: {},
      variants: [
        {
          sku: 'SHIRT-M',
          options: { Size: 'M' },
          priceMinor: 150000,
          initialStock,
          lowStockThreshold: 2,
          fields: {},
        },
      ],
    });
    expect(prodRes.status).toBe(201);
    const product = ProductDetailDtoSchema.parse(await prodRes.json());
    const variant = product.variants[0];
    if (!variant) throw new Error('variant not created');

    return { tenant, office, cookie, base, channel, variant };
  }

  async function placeWebOrder(
    publishableKey: string,
    variantId: string,
    quantity: number,
    idempotencyKey: string,
    phone = '+8801711000001',
  ) {
    const res = await checkout(
      publishableKey,
      {
        customer: { name: 'Shopper', phone },
        address: 'House 1',
        district: 'Dhaka',
        lines: [{ variantId, quantity }],
        turnstileToken: 'human',
      },
      idempotencyKey,
    );
    expect(res.status).toBe(201);
    const dto = StorefrontCheckoutDtoSchema.parse(await res.json());
    const [row] = await harness.container.db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.number, dto.orderNumber));
    if (!row) throw new Error(`order #${dto.orderNumber} not found`);
    return { ...dto, orderId: row.id };
  }

  async function backdateOrder(orderId: string, hoursAgo: number) {
    const createdAt = new Date(Date.now() - hoursAgo * 60 * 60 * 1000);
    await harness.container.db.update(orders).set({ createdAt }).where(eq(orders.id, orderId));
  }

  async function variantStock(variantId: string): Promise<number> {
    const [row] = await harness.container.db
      .select({ stockOnHand: productVariants.stockOnHand })
      .from(productVariants)
      .where(eq(productVariants.id, variantId));
    if (!row) throw new Error('variant not found');
    return row.stockOnHand;
  }

  describe('happy paths', () => {
    it('cancels an unconfirmed storefront COD order after the window, restores stock, and writes movement + audit rows', async () => {
      const { channel, variant } = await seedShopWithProduct(10);
      const placed = await placeWebOrder(channel.publishableKey, variant.id, 3, 'web-order-1');
      expect(await variantStock(variant.id)).toBe(7);

      await backdateOrder(placed.orderId, 49);

      const result = await harness.container.releaseExpiredCodHolds.execute();
      expect(result).toEqual({ releasedCount: 1, skippedCount: 0, failedCount: 0 });
      expect(await variantStock(variant.id)).toBe(10);

      const [orderRow] = await harness.container.db
        .select()
        .from(orders)
        .where(eq(orders.id, placed.orderId));
      expect(orderRow?.status).toBe('cancelled');
      expect(orderRow?.cancelledAt).not.toBeNull();
      expect(orderRow?.cancelReason).toBe('Unconfirmed storefront order expired');

      const movements = await harness.container.db
        .select()
        .from(stockMovements)
        .where(eq(stockMovements.orderId, placed.orderId));
      const cancelMovement = movements.find((m) => m.reason === 'order_cancel');
      expect(cancelMovement).toBeDefined();
      expect(cancelMovement?.delta).toBe(3);
      expect(cancelMovement?.stockAfter).toBe(10);
      expect(cancelMovement?.performedBy).toBeNull();

      const logs = await harness.container.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.targetId, placed.orderId));
      const cancelLog = logs.find((l) => l.action === 'office.commerce.order.cancelled');
      expect(cancelLog).toBeDefined();
      expect(cancelLog?.actorUserId).toBeNull();
      expect(cancelLog?.metadata).toMatchObject({
        actorKind: 'system',
        reason: 'cod_hold_expired',
        from: 'pending',
      });
    });
  });

  describe('edge cases', () => {
    it('never releases confirmed storefront orders, fresh pending storefront orders, or old pending staff orders', async () => {
      const { cookie, base, channel, variant } = await seedShopWithProduct(20);

      // 1. Confirmed old storefront order
      const confirmedWeb = await placeWebOrder(
        channel.publishableKey,
        variant.id,
        2,
        'confirmed-web',
        '+8801711000010',
      );
      const confirmRes = await staffReq(
        cookie,
        'POST',
        `${base}/orders/${confirmedWeb.orderId}/status`,
        { status: 'confirmed' },
      );
      expect(confirmRes.status).toBe(200);
      await backdateOrder(confirmedWeb.orderId, 72);

      // 2. Fresh pending storefront order (10h old < 48h)
      const freshWeb = await placeWebOrder(
        channel.publishableKey,
        variant.id,
        3,
        'fresh-web',
        '+8801711000011',
      );
      await backdateOrder(freshWeb.orderId, 10);

      // 3. Old pending staff (admin) order
      const custRes = await staffReq(cookie, 'POST', `${base}/customers`, {
        name: 'Walk-in',
        phone: '+8801711000012',
        fields: {},
      });
      expect(custRes.status).toBe(201);
      const { id: customerId } = (await custRes.json()) as { id: string };
      const staffOrderRes = await staffReq(
        cookie,
        'POST',
        `${base}/orders`,
        { customerId, items: [{ variantId: variant.id, quantity: 4 }] },
        'staff-order-1',
      );
      expect(staffOrderRes.status).toBe(201);
      const staffOrder = OrderDetailDtoSchema.parse(await staffOrderRes.json());
      await backdateOrder(staffOrder.id, 72);

      expect(await variantStock(variant.id)).toBe(11);

      const result = await harness.container.releaseExpiredCodHolds.execute();
      expect(result).toEqual({ releasedCount: 0, skippedCount: 0, failedCount: 0 });
      expect(await variantStock(variant.id)).toBe(11);
    });

    it('releases an expired order exactly once even when two sweep runs overlap concurrently', async () => {
      const { channel, variant } = await seedShopWithProduct(10);
      const placed = await placeWebOrder(channel.publishableKey, variant.id, 4, 'overlap-order');
      await backdateOrder(placed.orderId, 50);

      const [r1, r2] = await Promise.all([
        harness.container.releaseExpiredCodHolds.execute(),
        harness.container.releaseExpiredCodHolds.execute(),
      ]);

      expect(r1.releasedCount + r2.releasedCount).toBe(1);
      expect(r1.failedCount + r2.failedCount).toBe(0);
      expect(await variantStock(variant.id)).toBe(10);

      const cancelMovements = (
        await harness.container.db
          .select()
          .from(stockMovements)
          .where(eq(stockMovements.orderId, placed.orderId))
      ).filter((m) => m.reason === 'order_cancel');
      expect(cancelMovements).toHaveLength(1);

      const cancelLogs = (
        await harness.container.db
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.targetId, placed.orderId))
      ).filter((l) => l.action === 'office.commerce.order.cancelled');
      expect(cancelLogs).toHaveLength(1);
    });
  });

  describe('error cases', () => {
    it('isolates a STOCK_LIMIT_EXCEEDED failure on one expired order so remaining expired orders still release', async () => {
      const { channel, variant } = await seedShopWithProduct(10);
      const blocked = await placeWebOrder(
        channel.publishableKey,
        variant.id,
        5,
        'blocked-order',
        '+8801711000020',
      );
      const ok = await placeWebOrder(
        channel.publishableKey,
        variant.id,
        2,
        'ok-order',
        '+8801711000021',
      );

      // Backdate `blocked` earlier than `ok` so `blocked` runs first; bump stock so returning 5 exceeds MAX_STOCK
      // while returning 2 fits within MAX_STOCK.
      await backdateOrder(blocked.orderId, 60);
      await backdateOrder(ok.orderId, 55);
      await harness.container.db
        .update(productVariants)
        .set({ stockOnHand: MAX_STOCK - 3 })
        .where(eq(productVariants.id, variant.id));

      const result = await harness.container.releaseExpiredCodHolds.execute();
      expect(result).toEqual({ releasedCount: 1, skippedCount: 0, failedCount: 1 });
      expect(await variantStock(variant.id)).toBe(MAX_STOCK - 1);

      const [blockedRow] = await harness.container.db
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, blocked.orderId));
      const [okRow] = await harness.container.db
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, ok.orderId));
      expect(blockedRow?.status).toBe('pending');
      expect(okRow?.status).toBe('cancelled');
    });
  });
});
