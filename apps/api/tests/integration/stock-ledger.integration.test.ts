import {
  ApiErrorSchema,
  LowStockListDtoSchema,
  ProductDetailDtoSchema,
  StockMovementDtoSchema,
  StockMovementListDtoSchema,
} from '@qrew/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';

describe('Stock ledger', () => {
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
    await harness.container.officeModuleRepo.updateTenantAllowModuleToggle(
      asTenantId(tenant.id),
      true,
    );
    for (const { id } of [north, south]) {
      for (const moduleKey of ['products', 'office_config'] as const) {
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

  async function createProduct(cookie: string, shop: string, body: unknown) {
    const res = await request(cookie, 'POST', `${shop}/products`, body);
    expect(res.status).toBe(201);
    return ProductDetailDtoSchema.parse(await res.json());
  }

  async function readProduct(cookie: string, shop: string, id: string) {
    const res = await request(cookie, 'GET', `${shop}/products/${id}`);
    expect(res.status).toBe(200);
    return ProductDetailDtoSchema.parse(await res.json());
  }

  /** A one-variant product with `initialStock` in North. */
  async function seedVariant(
    cookie: string,
    shop: string,
    sku: string,
    initialStock = 0,
    lowStockThreshold = 0,
  ) {
    const product = await createProduct(cookie, shop, {
      name: `Product ${sku}`,
      variants: [{ sku, priceMinor: 100, initialStock, lowStockThreshold }],
    });
    const [variant] = product.variants;
    if (!variant) throw new Error('variant was not created');
    return { productId: product.id, variantId: variant.id };
  }

  function adjust(cookie: string, shop: string, variantId: string, body: unknown) {
    return request(cookie, 'POST', `${shop}/variants/${variantId}/stock/adjust`, body);
  }

  function receive(cookie: string, shop: string, variantId: string, body: unknown) {
    return request(cookie, 'POST', `${shop}/variants/${variantId}/stock/receive`, body);
  }

  async function movements(cookie: string, shop: string, query = '') {
    const res = await request(cookie, 'GET', `${shop}/stock/movements${query}`);
    expect(res.status).toBe(200);
    return StockMovementListDtoSchema.parse(await res.json());
  }

  async function lowStock(cookie: string, shop: string, query = '') {
    const res = await request(cookie, 'GET', `${shop}/stock/low${query}`);
    expect(res.status).toBe(200);
    return LowStockListDtoSchema.parse(await res.json());
  }

  async function stockOf(cookie: string, shop: string, productId: string) {
    return (await readProduct(cookie, shop, productId)).variants[0]?.stockOnHand;
  }

  async function stockAudit(tenantId: string): Promise<string[]> {
    const logs = await harness.container.authzRepo.listAuditLogs({
      tenantId: asTenantId(tenantId),
    });
    return logs
      .map((log) => log.action)
      .filter((action) => action.startsWith('office.commerce.stock.'))
      .sort();
  }

  describe('happy paths', () => {
    it('receives, adjusts and lists movements newest first', async () => {
      const { cookie, shop, tenant, membershipId } = await seedShop('happy');
      const { productId, variantId } = await seedVariant(cookie, shop, 'A-1');

      const received = await receive(cookie, shop, variantId, { quantity: 20 });
      expect(received.status).toBe(201);
      expect(StockMovementDtoSchema.parse(await received.json())).toMatchObject({
        productId,
        sku: 'A-1',
        delta: 20,
        reason: 'receive',
        note: null,
        performedBy: membershipId,
        stockAfter: 20,
      });
      const adjusted = await adjust(cookie, shop, variantId, { delta: -2, note: ' Damaged ' });
      expect(adjusted.status).toBe(201);

      const history = await movements(cookie, shop);
      expect(history.items.map((m) => [m.reason, m.delta, m.stockAfter, m.note])).toEqual([
        ['adjust', -2, 18, 'Damaged'],
        ['receive', 20, 20, null],
      ]);
      expect(history.meta.totalItems).toBe(2);
      expect(await stockOf(cookie, shop, productId)).toBe(18);
      expect(await stockAudit(tenant.id)).toEqual([
        'office.commerce.stock.adjusted',
        'office.commerce.stock.received',
      ]);
    });

    it('filters and paginates the history', async () => {
      const { cookie, shop } = await seedShop('filters');
      const first = await seedVariant(cookie, shop, 'F-1', 5);
      const second = await seedVariant(cookie, shop, 'F-2', 7);
      await receive(cookie, shop, first.variantId, { quantity: 1, note: 'Restock' });

      const skus = async (query: string) =>
        (await movements(cookie, shop, query)).items.map((m) => `${m.sku}:${m.reason}`);
      expect(await skus(`?variantId=${first.variantId}`)).toEqual(['F-1:receive', 'F-1:opening']);
      expect(await skus(`?productId=${second.productId}`)).toEqual(['F-2:opening']);
      expect(await skus('?reason=opening')).toEqual(['F-2:opening', 'F-1:opening']);
      expect(await skus('?page=2&pageSize=2')).toEqual(['F-1:opening']);
      expect((await movements(cookie, shop, '?pageSize=2')).meta).toMatchObject({
        totalItems: 3,
        totalPages: 2,
      });
    });

    it('lists active variants at or below their threshold, furthest below first', async () => {
      const { cookie, shop } = await seedShop('low');
      await seedVariant(cookie, shop, 'AT', 3, 3);
      await seedVariant(cookie, shop, 'ABOVE', 4, 3);
      await seedVariant(cookie, shop, 'BELOW', 1, 5);
      const gone = await seedVariant(cookie, shop, 'GONE', 0, 5);
      await request(cookie, 'POST', `${shop}/products/${gone.productId}/archive`);

      const low = await lowStock(cookie, shop);
      expect(low.items.map((v) => [v.sku, v.productName])).toEqual([
        ['BELOW', 'Product BELOW'],
        ['AT', 'Product AT'],
      ]);
      expect(low.meta.totalItems).toBe(2);
    });
  });

  describe('edge cases', () => {
    it('adjusts down to exactly 0', async () => {
      const { cookie, shop } = await seedShop('zero');
      const { productId, variantId } = await seedVariant(cookie, shop, 'Z-1', 3);

      expect((await adjust(cookie, shop, variantId, { delta: -3, note: 'Count' })).status).toBe(
        201,
      );
      expect(await stockOf(cookie, shop, productId)).toBe(0);
    });

    it('lets exactly five of ten parallel adjustments take stock 5 to 0', async () => {
      const { cookie, shop, tenant } = await seedShop('race');
      const { productId, variantId } = await seedVariant(cookie, shop, 'R-1', 5);

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          adjust(cookie, shop, variantId, { delta: -1, note: 'Sold' }),
        ),
      );

      expect(results.filter((res) => res.status === 201)).toHaveLength(5);
      const rejected = results.filter((res) => res.status !== 201);
      expect(rejected).toHaveLength(5);
      for (const res of rejected) {
        await expectError(res, 409, 'INSUFFICIENT_STOCK');
      }
      expect(await stockOf(cookie, shop, productId)).toBe(0);
      const history = await movements(cookie, shop, '?reason=adjust');
      expect(history.items.map((m) => m.stockAfter)).toEqual([0, 1, 2, 3, 4]);
      expect(await stockAudit(tenant.id)).toHaveLength(5);
    });

    it('keeps stock under the cap when two receives race', async () => {
      const { cookie, shop } = await seedShop('cap');
      const { productId, variantId } = await seedVariant(cookie, shop, 'C-1', 999_999_999);

      const results = await Promise.all(
        [1, 2].map(() => receive(cookie, shop, variantId, { quantity: 1 })),
      );

      expect(results.map((res) => res.status).sort()).toEqual([201, 422]);
      expect(await stockOf(cookie, shop, productId)).toBe(1_000_000_000);
    });

    it('rejects stock changes to an archived variant', async () => {
      const { cookie, shop } = await seedShop('archived');
      const { productId, variantId } = await seedVariant(cookie, shop, 'X-1', 2);
      await request(cookie, 'POST', `${shop}/products/${productId}/archive`);

      const received = await receive(cookie, shop, variantId, { quantity: 1 });
      await expectError(received, 409, 'RECORD_ARCHIVED');
      const adjusted = await adjust(cookie, shop, variantId, { delta: -1, note: 'Count' });
      await expectError(adjusted, 409, 'RECORD_ARCHIVED');
      expect((await movements(cookie, shop)).meta.totalItems).toBe(1);
    });
  });

  describe('error cases', () => {
    it('answers 422 for bad input and 409 below 0, writing no movement', async () => {
      const { cookie, shop, tenant } = await seedShop('invalid');
      const { variantId } = await seedVariant(cookie, shop, 'E-1', 2);

      for (const body of [{ delta: 0, note: 'x' }, { delta: -1 }, { delta: 1, note: '  ' }]) {
        await expectError(await adjust(cookie, shop, variantId, body), 422, 'VALIDATION_ERROR');
      }
      for (const body of [{ quantity: 0 }, { quantity: -1 }, { quantity: 1_000_000_000 }]) {
        await expectError(await receive(cookie, shop, variantId, body), 422, 'VALIDATION_ERROR');
      }
      const below = await adjust(cookie, shop, variantId, { delta: -3, note: 'Count' });
      await expectError(below, 409, 'INSUFFICIENT_STOCK');

      expect((await movements(cookie, shop)).meta.totalItems).toBe(1);
      expect(await stockAudit(tenant.id)).toEqual([]);
    });

    it('lets office members read stock but not change it', async () => {
      const seeded = await seedShop('perms');
      const { cookie, shop } = seeded;
      const { variantId } = await seedVariant(cookie, shop, 'P-1', 2);
      const readerRole = await harness.container.authzRepo.insertCustomRole({
        tenantId: asTenantId(seeded.tenant.id),
        officeId: asOfficeId(seeded.north.id),
        scopeType: 'office',
        key: 'stock-reader',
        name: 'Stock Reader',
        permissions: ['office.commerce.stock.read', 'office.commerce.stock.read_movements'],
      });
      const member = await seedMember(seeded, 'member', readerRole.id);

      expect((await movements(member, shop)).meta.totalItems).toBe(1);
      expect((await lowStock(member, shop)).meta.totalItems).toBe(0);
      const adjusted = await adjust(member, shop, variantId, { delta: -1, note: 'Count' });
      await expectError(adjusted, 403, 'FORBIDDEN');
      const received = await receive(member, shop, variantId, { quantity: 1 });
      await expectError(received, 403, 'FORBIDDEN');
    });

    it('never lets one office or tenant reach another one', async () => {
      const home = await seedShop('home');
      const away = await seedShop('away');
      // Threshold 5, so it is low stock in North.
      const { variantId, productId } = await seedVariant(home.cookie, home.shop, 'H-1', 2, 5);
      expect((await lowStock(home.cookie, home.shop)).meta.totalItems).toBe(1);
      expect((await lowStock(home.cookie, home.otherShop)).items).toEqual([]);
      expect((await movements(home.cookie, home.otherShop)).items).toEqual([]);

      const sibling = await receive(home.cookie, home.otherShop, variantId, { quantity: 1 });
      await expectError(sibling, 404, 'VARIANT_NOT_FOUND');
      const query = `?variantId=${variantId}&productId=${productId}`;
      expect((await movements(home.cookie, home.otherShop, query)).items).toEqual([]);

      const foreign = await receive(away.cookie, home.shop, variantId, { quantity: 1 });
      await expectError(foreign, 403, 'FORBIDDEN');
      const anonymous = await request('', 'GET', `${home.shop}/stock/low`);
      expect(anonymous.status).toBe(401);
    });

    it('requires the commerce module', async () => {
      const { cookie, shop, office, north } = await seedShop('off');
      const { variantId } = await seedVariant(cookie, shop, 'M-1', 2);
      const disabled = await harness.app.request(`${office(north.id)}/modules/products`, {
        method: 'DELETE',
        headers: { cookie, origin: harness.env.WEB_PUBLIC_ORIGIN },
      });
      expect(disabled.status).toBe(200);

      const received = await receive(cookie, shop, variantId, { quantity: 1 });
      await expectError(received, 403, 'MODULE_NOT_ENABLED');
      const low = await request(cookie, 'GET', `${shop}/stock/low`);
      await expectError(low, 403, 'MODULE_NOT_ENABLED');
    });
  });
});
