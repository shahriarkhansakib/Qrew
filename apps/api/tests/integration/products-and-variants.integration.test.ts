import {
  ApiErrorSchema,
  ProductDetailDtoSchema,
  ProductListDtoSchema,
  ProductVariantDtoSchema,
} from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';

/** Size x Color, four variants. */
const TSHIRT = {
  name: 'Cotton T-shirt',
  optionNames: ['Size', 'Color'],
  variants: ['M', 'L'].flatMap((size) =>
    ['Red', 'Blue'].map((color) => ({
      sku: `TS-${size}-${color}`.toUpperCase(),
      options: { Size: size, Color: color },
      priceMinor: 45000,
      initialStock: 10,
    })),
  ),
};

const single = (name: string, sku: string) => ({ name, variants: [{ sku, priceMinor: 100 }] });

describe('Products and variants', () => {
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

  async function createProduct(cookie: string, shop: string, body: unknown = TSHIRT) {
    const res = await request(cookie, 'POST', `${shop}/products`, body);
    expect(res.status).toBe(201);
    return ProductDetailDtoSchema.parse(await res.json());
  }

  async function readProduct(cookie: string, shop: string, id: string) {
    const res = await request(cookie, 'GET', `${shop}/products/${id}`);
    expect(res.status).toBe(200);
    return ProductDetailDtoSchema.parse(await res.json());
  }

  async function listNames(cookie: string, shop: string, query = '') {
    const res = await request(cookie, 'GET', `${shop}/products${query}`);
    expect(res.status).toBe(200);
    return ProductListDtoSchema.parse(await res.json()).items.map((product) => product.name);
  }

  async function movements() {
    const { rows } = await harness.container.db.execute(
      sql`SELECT variant_id, delta, reason, stock_after, performed_by
          FROM stock_movements ORDER BY id`,
    );
    return rows;
  }

  async function commerceAudit(tenantId: string): Promise<string[]> {
    const logs = await harness.container.authzRepo.listAuditLogs({
      tenantId: asTenantId(tenantId),
    });
    return logs
      .map((log) => log.action)
      .filter((action) => action.startsWith('office.commerce.'))
      .sort();
  }

  describe('happy paths', () => {
    it('creates a T-shirt with four variants, lists, reads and reprices it', async () => {
      const { cookie, shop, tenant, membershipId } = await seedShop('acme');
      const created = await createProduct(cookie, shop);
      expect(created.variants).toHaveLength(4);
      expect(created.variants.map((variant) => variant.stockOnHand)).toEqual([10, 10, 10, 10]);
      expect(await movements()).toEqual(
        created.variants.map((variant) => ({
          variant_id: variant.id,
          delta: 10,
          reason: 'opening',
          stock_after: 10,
          performed_by: membershipId,
        })),
      );

      expect(await listNames(cookie, shop)).toEqual(['Cotton T-shirt']);
      expect(await readProduct(cookie, shop, created.id)).toEqual(created);

      const [first] = created.variants;
      const res = await request(cookie, 'PATCH', `${shop}/variants/${first?.id}`, {
        priceMinor: 50000,
        lowStockThreshold: 2,
      });
      expect(res.status).toBe(200);
      expect(ProductVariantDtoSchema.parse(await res.json())).toMatchObject({
        priceMinor: 50000,
        lowStockThreshold: 2,
        stockOnHand: 10,
      });
      expect(await commerceAudit(tenant.id)).toEqual([
        'office.commerce.product.created',
        'office.commerce.variant.updated',
      ]);
    });

    it('stores, validates and clears custom fields on products and variants', async () => {
      const { cookie, shop, office, north } = await seedShop('acme');
      for (const [entity, key, required] of [
        ['product', 'brand', true],
        ['product', 'note', false],
        ['variant', 'barcode', false],
      ] as const) {
        const res = await request(cookie, 'POST', `${office(north.id)}/field-definitions`, {
          entity,
          key,
          label: key,
          type: 'text',
          required,
        });
        expect(res.status).toBe(201);
      }

      const missing = await expectError(
        await request(cookie, 'POST', `${shop}/products`, {
          name: 'Cap',
          variants: [{ sku: 'CAP', priceMinor: 100, fields: { unknown: 'x' } }],
        }),
        422,
        'VALIDATION_ERROR',
      );
      expect(missing.details?.map((detail) => detail.field)).toEqual([
        'fields.brand',
        'variants.0.fields.unknown',
      ]);

      const created = await createProduct(cookie, shop, {
        name: 'Cap',
        fields: { brand: 'Acme', note: 'New' },
        variants: [{ sku: 'CAP', priceMinor: 100, fields: { barcode: '123' } }],
      });
      const res = await request(cookie, 'PATCH', `${shop}/products/${created.id}`, {
        fields: { note: null },
      });
      expect(res.status).toBe(200);
      const updated = ProductDetailDtoSchema.parse(await res.json());
      expect(updated.fields).toEqual({ brand: 'Acme' });
      expect(updated.variants[0]?.fields).toEqual({ barcode: '123' });
    });
  });

  describe('edge cases', () => {
    it('creates a product without options as one default variant with no movement', async () => {
      const { cookie, shop } = await seedShop('acme');
      const created = await createProduct(cookie, shop, single('Mug', 'MUG'));

      expect(created.optionNames).toEqual([]);
      expect(created.variants).toMatchObject([{ options: {}, stockOnHand: 0 }]);
      expect(await movements()).toEqual([]);
    });

    it('searches names and SKUs literally and paginates', async () => {
      const { cookie, shop } = await seedShop('acme');
      await createProduct(cookie, shop);
      await createProduct(cookie, shop, single('100% Mug', 'MUG'));

      expect(await listNames(cookie, shop, '?search=ts-m-red')).toEqual(['Cotton T-shirt']);
      expect(await listNames(cookie, shop, '?search=cotton')).toEqual(['Cotton T-shirt']);
      expect(await listNames(cookie, shop, '?search=%25')).toEqual(['100% Mug']);
      expect(await listNames(cookie, shop, '?search=_')).toEqual([]);
      expect(await listNames(cookie, shop, '?pageSize=1&page=2')).toEqual(['Cotton T-shirt']);
    });

    it('archives a product with its variants, once, and frees the SKUs', async () => {
      const { cookie, shop, tenant } = await seedShop('acme');
      const created = await createProduct(cookie, shop, single('Mug', 'MUG'));

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const res = await request(cookie, 'POST', `${shop}/products/${created.id}/archive`);
        expect(res.status).toBe(200);
        const archived = ProductDetailDtoSchema.parse(await res.json());
        expect(archived.status).toBe('archived');
        expect(archived.variants.map((variant) => variant.status)).toEqual(['archived']);
      }

      expect(await listNames(cookie, shop)).toEqual([]);
      expect(await listNames(cookie, shop, '?status=archived&search=mug')).toEqual(['Mug']);
      await createProduct(cookie, shop, single('New mug', 'MUG'));
      expect(await commerceAudit(tenant.id)).toEqual([
        'office.commerce.product.archived',
        'office.commerce.product.created',
        'office.commerce.product.created',
      ]);
    });

    it('adds and archives variants but keeps at least one active', async () => {
      const { cookie, shop } = await seedShop('acme');
      const created = await createProduct(cookie, shop, {
        name: 'Belt',
        optionNames: ['Size'],
        variants: [{ sku: 'BELT-M', options: { Size: 'M' }, priceMinor: 100 }],
      });
      const added = await request(cookie, 'POST', `${shop}/products/${created.id}/variants`, {
        sku: 'BELT-L',
        options: { Size: 'L' },
        priceMinor: 120,
        initialStock: 3,
      });
      expect(added.status).toBe(201);
      expect(ProductVariantDtoSchema.parse(await added.json()).stockOnHand).toBe(3);

      const [first] = created.variants;
      const archivePath = `${shop}/variants/${first?.id}/archive`;
      expect((await request(cookie, 'POST', archivePath)).status).toBe(200);
      expect((await request(cookie, 'POST', archivePath)).status).toBe(200);
      await expectError(
        await request(cookie, 'PATCH', `${shop}/variants/${first?.id}`, { sku: 'X' }),
        409,
        'RECORD_ARCHIVED',
      );

      const last = (await readProduct(cookie, shop, created.id)).variants[1];
      await expectError(
        await request(cookie, 'POST', `${shop}/variants/${last?.id}/archive`),
        409,
        'LAST_ACTIVE_VARIANT',
      );
    });

    it('never archives every variant when two archives race', async () => {
      const { cookie, shop } = await seedShop('acme');
      const created = await createProduct(cookie, shop);
      const keep = created.variants.slice(0, 2);
      for (const variant of created.variants.slice(2)) {
        const res = await request(cookie, 'POST', `${shop}/variants/${variant.id}/archive`);
        expect(res.status).toBe(200);
      }

      const results = await Promise.all(
        keep.map((variant) => request(cookie, 'POST', `${shop}/variants/${variant.id}/archive`)),
      );

      expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    });

    it('handles more parallel variant writes than the pool has connections', async () => {
      const { cookie, shop } = await seedShop('acme');
      const created = await createProduct(cookie, shop);
      const path = `${shop}/variants/${created.variants[0]?.id}`;

      const results = await Promise.all(
        Array.from({ length: 25 }, (_, index) =>
          request(cookie, 'PATCH', path, { lowStockThreshold: index }),
        ),
      );

      expect(results.map((res) => res.status)).toEqual(Array(25).fill(200));
    });
  });

  describe('error cases', () => {
    it('answers 409 SKU_TAKEN per office, ignoring case, and writes nothing', async () => {
      const { cookie, shop, otherShop } = await seedShop('acme');
      const created = await createProduct(cookie, shop, single('Mug', 'MUG'));
      await createProduct(cookie, otherShop, single('Mug', 'MUG'));

      const error = await expectError(
        await request(cookie, 'POST', `${shop}/products`, {
          name: 'Cup',
          variants: [{ sku: 'mug', priceMinor: 100, initialStock: 5 }],
        }),
        409,
        'SKU_TAKEN',
      );
      expect(error.details?.[0]?.field).toBe('variants.0.sku');
      expect(await listNames(cookie, shop)).toEqual(['Mug']);
      expect(await movements()).toEqual([]);

      await expectError(
        await request(cookie, 'POST', `${shop}/products/${created.id}/variants`, {
          sku: 'MUG-2',
          priceMinor: 100,
        }),
        409,
        'VARIANT_OPTIONS_TAKEN',
      );
    });

    it('names the clashing variant of a create request, first or later', async () => {
      const { cookie, shop } = await seedShop('acme');
      await createProduct(cookie, shop, single('Mug', 'MUG'));
      const attempt = async (code: string, variants: { sku: string; size: string }[]) =>
        expectError(
          await request(cookie, 'POST', `${shop}/products`, {
            name: 'Cup',
            optionNames: ['Size'],
            variants: variants.map(({ sku, size }) => ({
              sku,
              options: { Size: size },
              priceMinor: 100,
            })),
          }),
          409,
          code,
        );

      const first = await attempt('SKU_TAKEN', [{ sku: 'MUG', size: 'S' }]);
      expect(first.details?.[0]?.field).toBe('variants.0.sku');

      const third = await attempt('SKU_TAKEN', [
        { sku: 'CUP-S', size: 'S' },
        { sku: 'CUP-M', size: 'M' },
        { sku: 'MUG', size: 'L' },
      ]);
      expect(third.details?.[0]?.field).toBe('variants.2.sku');
      expect(third.message).toContain('MUG');

      const options = await attempt('VARIANT_OPTIONS_TAKEN', [
        { sku: 'CUP-S', size: 'S' },
        { sku: 'CUP-T', size: 'S' },
      ]);
      expect(options.details?.[0]?.field).toBe('variants.1.options');
      expect(await listNames(cookie, shop)).toEqual(['Mug']);
    });

    it('answers 422 for bad options, prices, stock writes and missing variants', async () => {
      const { cookie, shop } = await seedShop('acme');
      const created = await createProduct(cookie, shop);
      const variant = { sku: 'NEW', options: { Size: 'S', Color: 'Red' }, priceMinor: 100 };

      for (const body of [
        { options: { Size: 'S', Fit: 'Slim' } },
        { options: { Size: 'S' } },
        { priceMinor: -1 },
        { priceMinor: 10.5 },
        { initialStock: -1 },
        { stockOnHand: 5 },
      ]) {
        await expectError(
          await request(cookie, 'POST', `${shop}/products/${created.id}/variants`, {
            ...variant,
            ...body,
          }),
          422,
          'VALIDATION_ERROR',
        );
      }
      for (const body of [{ stockOnHand: 99 }, { options: { Size: 'S' } }, {}]) {
        await expectError(
          await request(cookie, 'PATCH', `${shop}/variants/${created.variants[0]?.id}`, body),
          422,
          'VALIDATION_ERROR',
        );
      }
      await expectError(
        await request(cookie, 'POST', `${shop}/products`, { name: 'Empty', variants: [] }),
        422,
        'VALIDATION_ERROR',
      );
    });

    it('answers 409 RECORD_ARCHIVED for writes to an archived product', async () => {
      const { cookie, shop } = await seedShop('acme');
      const created = await createProduct(cookie, shop, single('Mug', 'MUG'));
      const path = `${shop}/products/${created.id}`;
      expect((await request(cookie, 'POST', `${path}/archive`)).status).toBe(200);

      for (const [method, target, body] of [
        ['PATCH', path, { name: 'Renamed' }],
        ['POST', `${path}/variants`, { sku: 'MUG-2', priceMinor: 1 }],
        ['PATCH', `${shop}/variants/${created.variants[0]?.id}`, { sku: 'MUG-3' }],
      ] as const) {
        await expectError(await request(cookie, method, target, body), 409, 'RECORD_ARCHIVED');
      }
    });

    it('needs set_price to change a price, and only read keys to read', async () => {
      const seeded = await seedShop('acme');
      const { shop, tenant, north } = seeded;
      const created = await createProduct(seeded.cookie, shop);
      const variantPath = `${shop}/variants/${created.variants[0]?.id}`;

      const stockRole = await harness.container.authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(north.id),
        scopeType: 'office',
        key: 'editor',
        name: 'Editor',
        permissions: ['office.commerce.product.read', 'office.commerce.variant.update'],
      });
      const editor = await seedMember(seeded, 'editor', stockRole.id);
      await expectError(
        await request(editor, 'PATCH', variantPath, { priceMinor: 1 }),
        403,
        'FORBIDDEN',
      );
      const samePrice = await request(editor, 'PATCH', variantPath, {
        priceMinor: 45000,
        sku: 'RENAMED',
      });
      expect(samePrice.status).toBe(200);

      // Creating a product creates variants, so `product.create` alone is not enough.
      const productOnlyRole = await harness.container.authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(north.id),
        scopeType: 'office',
        key: 'lister',
        name: 'Lister',
        permissions: ['office.commerce.product.create'],
      });
      const lister = await seedMember(seeded, 'lister', productOnlyRole.id);
      await expectError(
        await request(lister, 'POST', `${shop}/products`, single('Mug', 'MUG')),
        403,
        'FORBIDDEN',
      );

      const viewerRole = await harness.container.authzRepo.insertCustomRole({
        tenantId: asTenantId(seeded.tenant.id),
        officeId: asOfficeId(seeded.north.id),
        scopeType: 'office',
        key: 'product-viewer',
        name: 'Product Viewer',
        permissions: ['office.commerce.product.read', 'office.commerce.variant.read'],
      });
      const viewer = await seedMember(seeded, 'viewer', viewerRole.id);
      expect(await listNames(viewer, shop)).toEqual(['Cotton T-shirt']);
      for (const [method, path, body] of [
        ['POST', `${shop}/products`, single('Mug', 'MUG')],
        ['PATCH', `${shop}/products/${created.id}`, { name: 'x' }],
        ['POST', `${shop}/products/${created.id}/archive`, undefined],
        ['PATCH', variantPath, { sku: 'x' }],
        ['POST', `${shop}/products/${created.id}/variants`, { sku: 'x', priceMinor: 1 }],
        ['POST', `${variantPath}/archive`, undefined],
        ['GET', `${seeded.otherShop}/products`, undefined],
      ] as const) {
        await expectError(await request(viewer, method, path, body), 403, 'FORBIDDEN');
      }
    });

    it('never lets one office or tenant reach another one', async () => {
      const acme = await seedShop('acme');
      const rival = await seedShop('rival');
      const created = await createProduct(acme.cookie, acme.shop);
      const variantId = created.variants[0]?.id;

      expect(await listNames(acme.cookie, acme.otherShop)).toEqual([]);
      expect(await listNames(rival.cookie, rival.shop)).toEqual([]);

      for (const [method, suffix, body, code] of [
        ['GET', `/products/${created.id}`, undefined, 'PRODUCT_NOT_FOUND'],
        ['PATCH', `/products/${created.id}`, { name: 'Stolen' }, 'PRODUCT_NOT_FOUND'],
        ['POST', `/products/${created.id}/archive`, undefined, 'PRODUCT_NOT_FOUND'],
        [
          'POST',
          `/products/${created.id}/variants`,
          { sku: 'S', priceMinor: 1 },
          'PRODUCT_NOT_FOUND',
        ],
        ['PATCH', `/variants/${variantId}`, { sku: 'S' }, 'VARIANT_NOT_FOUND'],
        ['POST', `/variants/${variantId}/archive`, undefined, 'VARIANT_NOT_FOUND'],
      ] as const) {
        for (const [cookie, shop] of [
          [acme.cookie, acme.otherShop],
          [rival.cookie, rival.shop],
        ] as const) {
          await expectError(await request(cookie, method, `${shop}${suffix}`, body), 404, code);
        }
        await expectError(
          await request(rival.cookie, method, `${acme.shop}${suffix}`, body),
          403,
          'FORBIDDEN',
        );
      }
      expect(await readProduct(acme.cookie, acme.shop, created.id)).toEqual(created);
    });

    it('requires a session and the commerce module', async () => {
      const { cookie, shop, office, north } = await seedShop('acme');
      await expectError(await request('', 'GET', `${shop}/products`), 401, 'UNAUTHORIZED');

      await harness.app.request(`${office(north.id)}/modules/products`, {
        method: 'DELETE',
        headers: { cookie, origin: harness.env.WEB_PUBLIC_ORIGIN },
      });
      await expectError(
        await request(cookie, 'GET', `${shop}/products`),
        403,
        'MODULE_NOT_ENABLED',
      );
    });
  });
});
