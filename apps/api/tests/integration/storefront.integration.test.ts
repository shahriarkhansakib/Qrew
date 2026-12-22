import {
  ApiErrorSchema,
  ImageUploadDtoSchema,
  OrderDetailDtoSchema,
  OrderListDtoSchema,
  ProductDetailDtoSchema,
  ProductImageDtoSchema,
  StorefrontCatalogDtoSchema,
  StorefrontCheckoutDtoSchema,
  StorefrontProductDtoSchema,
  StorefrontProductListDtoSchema,
} from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runStorefrontChannel } from '../../src/cli/storefront/run-storefront-channel.js';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';
const ORIGIN = 'https://shop.example.com';
const OTHER_ORIGIN = 'https://branch.example.com';
const BASE = '/api/storefront/v1';

describe('Storefront API', () => {
  let harness: TestHarness;
  let sequence = 0;
  /** A new address per test, so one test's requests never count against another's rate limit. */
  let ip = '';

  beforeAll(async () => {
    harness = await createTestHarness({
      turnstile: { verify: async (token) => token === 'human' },
    });
  });

  beforeEach(async () => {
    await harness.resetDatabase();
    ip = `203.0.113.${++sequence}`;
  });

  afterAll(async () => {
    await harness.close();
  });

  async function admin(cookie: string, method: string, path: string, body?: unknown, key?: string) {
    return harness.app.request(path, {
      method,
      headers: {
        cookie,
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(key ? { 'idempotency-key': key } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  function store(
    key: string | undefined,
    path: string,
    options: {
      origin?: string | null;
      method?: string;
      body?: unknown;
      idempotencyKey?: string;
    } = {},
  ) {
    const { origin = ORIGIN, method = 'GET', body, idempotencyKey } = options;
    return harness.app.request(`${BASE}${path}`, {
      method,
      headers: {
        'x-forwarded-for': ip,
        ...(origin ? { origin } : {}),
        ...(key ? { 'x-qrew-storefront-key': key } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function expectError(res: Response, status: number, code: string) {
    const { error } = ApiErrorSchema.parse(await res.json());
    expect({ status: res.status, code: error.code }).toEqual({ status, code });
    return error;
  }

  const cli = (...argv: string[]) => runStorefrontChannel(argv, { container: harness.container });

  async function createChannel(officeSlug: string, origin: string) {
    const { channels } = await cli(
      'create',
      '--tenant-slug',
      'test-shop',
      '--office-slug',
      officeSlug,
      '--name',
      `${officeSlug} website`,
      '--origin',
      origin,
    );
    const [channel] = channels;
    if (!channel) throw new Error('channel was not created');
    return channel;
  }

  /** A shop with offices `main` and `branch`, each with commerce, a website and public fields. */
  async function seedShop() {
    const { authzRepo, tenancyRepo, userDirectory, passwordHasher } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: 'Test Shop', slug: 'test-shop' });
    const tenantId = asTenantId(tenant.id);
    const [main, branch] = await Promise.all(
      ['main', 'branch'].map((slug) => tenancyRepo.insertOffice({ tenantId, name: slug, slug })),
    );
    if (!main || !branch) throw new Error('offices were not seeded');
    await harness.container.db.insert(officeSettings).values([
      { tenantId: tenant.id, officeId: main.id, currency: 'BDT' },
      { tenantId: tenant.id, officeId: branch.id, currency: 'BDT' },
    ]);
    const email = 'owner@test-shop.test';
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name: 'Owner',
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    const membership = await tenancyRepo.insertMembership({
      tenantId,
      userId: asUserId(user.id),
      email,
      name: 'Owner',
      roleId: roles.tenant_owner,
    });
    for (const officeItem of [main, branch]) {
      await tenancyRepo.insertOfficeAssignment({
        tenantId,
        officeId: officeItem.id,
        membershipId: membership.id,
        roleId: roles.office_owner,
      });
    }
    const signIn = await admin('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    const jar = new TestCookieJar();
    jar.ingest(signIn);
    const cookie = jar.toHeader();

    const office = (officeId: string) => `/api/v1/tenants/${tenant.id}/offices/${officeId}`;
    for (const { id } of [main, branch]) {
      for (const moduleKey of [
        'products',
        'inventory',
        'orders',
        'clients',
        'channels',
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
    const fields = [
      { key: 'category', type: 'select', options: ['Clothing', 'Home'], isPublic: true },
      { key: 'description', type: 'textarea', options: [], isPublic: true },
      { key: 'supplier', type: 'text', options: [], isPublic: false },
    ] as const;
    for (const [sortOrder, field] of fields.entries()) {
      const res = await admin(cookie, 'POST', `${office(main.id)}/field-definitions`, {
        entity: 'product',
        key: field.key,
        label: field.key,
        type: field.type,
        ...(field.options.length ? { options: field.options } : {}),
        sortOrder,
      });
      expect(res.status).toBe(201);
      if (field.isPublic) {
        await harness.container.db.execute(
          sql`UPDATE field_definitions SET is_public = true WHERE key = ${field.key}`,
        );
      }
    }

    return {
      cookie,
      tenantId,
      mainId: asOfficeId(main.id),
      shop: `${office(main.id)}/commerce`,
      branchShop: `${office(branch.id)}/commerce`,
      site: await createChannel('main', ORIGIN),
      branchSite: await createChannel('branch', OTHER_ORIGIN),
    };
  }

  async function createProduct(
    cookie: string,
    shop: string,
    name: string,
    stock: number,
    fields: Record<string, unknown> = {},
  ) {
    const res = await admin(cookie, 'POST', `${shop}/products`, {
      name,
      fields,
      variants: [{ sku: `SKU-${name}`, priceMinor: 25_000, initialStock: stock }],
    });
    expect(res.status).toBe(201);
    const product = ProductDetailDtoSchema.parse(await res.json());
    const [variant] = product.variants;
    if (!variant) throw new Error('variant was not created');
    return { productId: product.id, variantId: variant.id };
  }

  function order(variantId: string, quantity = 1, phone = '01712-345678') {
    return {
      customer: { name: 'Karim', phone },
      address: 'House 1, Road 2',
      district: 'Dhaka',
      lines: [{ variantId, quantity }],
      turnstileToken: 'human',
    };
  }

  function checkout(key: string, body: unknown, idempotencyKey = `web-${++sequence}`) {
    return store(key, '/checkout', { method: 'POST', body, idempotencyKey });
  }

  async function count(table: 'orders' | 'customers') {
    const result = await harness.container.db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}`,
    );
    return result.rows[0]?.n;
  }

  describe('happy paths', () => {
    it('creates, lists and changes channels from the CLI, audited as system', async () => {
      const { site } = await seedShop();
      expect(site.publishableKey).toMatch(/^pk_live_[\w-]{32}$/);

      await cli('add-origin', '--id', site.id, '--origin', 'http://localhost:8080');
      await cli('remove-origin', '--id', site.id, '--origin', ORIGIN);
      const { channels } = await cli('list');
      expect(channels.find((channel) => channel.id === site.id)).toMatchObject({
        publishableKey: site.publishableKey,
        allowedOrigins: ['http://localhost:8080'],
        status: 'active',
      });

      const rotated = await cli('rotate-key', '--id', site.id);
      expect(rotated.channels[0]?.publishableKey).not.toBe(site.publishableKey);
      const old = await store(site.publishableKey, '/catalog', {
        origin: 'http://localhost:8080',
      });
      await expectError(old, 401, 'STOREFRONT_KEY_INVALID');

      const audit = await harness.container.db.execute<{ action: string; kind: string }>(
        sql`SELECT action, metadata->>'actorKind' AS kind FROM audit_logs
            WHERE target_id = ${site.id} ORDER BY id`,
      );
      expect(audit.rows.map((row) => row.action.split('.').at(-1))).toEqual([
        'created',
        'origin_added',
        'origin_removed',
        'key_rotated',
      ]);
      expect(new Set(audit.rows.map((row) => row.kind))).toEqual(new Set(['system']));
    });

    it('serves the catalogue with public fields and availability, never stock', async () => {
      const { cookie, shop, site } = await seedShop();
      const shirt = await createProduct(cookie, shop, 'Shirt', 7, {
        category: 'Clothing',
        description: 'Cotton',
        supplier: 'secret supplier',
      });
      await createProduct(cookie, shop, 'Lamp', 0, { category: 'Home' });

      const catalog = await store(site.publishableKey, '/catalog');
      expect(catalog.status).toBe(200);
      expect(catalog.headers.get('access-control-allow-origin')).toBe(ORIGIN);
      expect(catalog.headers.get('access-control-allow-credentials')).toBeNull();
      expect(catalog.headers.get('set-cookie')).toBeNull();
      expect(StorefrontCatalogDtoSchema.parse(await catalog.json())).toEqual({
        storeName: 'Test Shop',
        currency: 'BDT',
        categories: ['Clothing', 'Home'],
      });

      const listed = await store(site.publishableKey, '/catalog/products');
      const text = await listed.text();
      expect(text).not.toMatch(/secret supplier|SKU-|stock|threshold/i);
      const page = StorefrontProductListDtoSchema.parse(JSON.parse(text));
      expect(page.items.map((item) => [item.name, item.variants[0]?.available])).toEqual([
        ['Lamp', false],
        ['Shirt', true],
      ]);

      const detail = await store(site.publishableKey, `/catalog/products/${shirt.productId}`);
      const product = StorefrontProductDtoSchema.parse(await detail.json());
      expect(product).toEqual({
        id: shirt.productId,
        name: 'Shirt',
        fields: { category: 'Clothing', description: 'Cotton' },
        optionNames: [],
        images: [],
        variants: [
          {
            id: shirt.variantId,
            options: {},
            priceMinor: 25_000,
            currency: 'BDT',
            available: true,
          },
        ],
      });
    });

    it('serves product images in their order, in the list and the detail', async () => {
      const { cookie, shop, site } = await seedShop();
      const { productId, variantId } = await createProduct(cookie, shop, 'Shirt', 1);
      const images = `${shop}/products/${productId}/images`;
      const added: { id: string; url: string }[] = [];
      for (const extra of [{ alt: 'Front' }, { variantId }]) {
        const upload = await admin(cookie, 'POST', `${images}/upload-url`, {
          contentType: 'image/webp',
          bytes: 1024,
        });
        const { storageKey } = ImageUploadDtoSchema.parse(await upload.json());
        harness.objectStorage.put(storageKey, { contentType: 'image/webp', bytes: 1024 });
        const res = await admin(cookie, 'POST', images, { storageKey, ...extra });
        added.push(ProductImageDtoSchema.parse(await res.json()));
      }
      const [front, back] = added;
      const reorder = await admin(cookie, 'PATCH', `${images}/order`, {
        imageIds: [back?.id, front?.id],
      });
      expect(reorder.status).toBe(200);
      const expected = [
        { url: back?.url, alt: null, variantId },
        { url: front?.url, alt: 'Front', variantId: null },
      ];

      const detail = await store(site.publishableKey, `/catalog/products/${productId}`);
      expect(StorefrontProductDtoSchema.parse(await detail.json()).images).toEqual(expected);
      const listed = await store(site.publishableKey, '/catalog/products');
      const page = StorefrontProductListDtoSchema.parse(await listed.json());
      expect(page.items.map((item) => item.images)).toEqual([expected]);
    });

    it('hides the image of an archived variant and keeps the product image', async () => {
      const { cookie, shop, site } = await seedShop();
      const created = await admin(cookie, 'POST', `${shop}/products`, {
        name: 'Mug',
        optionNames: ['Color'],
        variants: ['Red', 'Blue'].map((color) => ({
          sku: `MUG-${color}`,
          options: { Color: color },
          priceMinor: 100,
        })),
      });
      const product = ProductDetailDtoSchema.parse(await created.json());
      const [red] = product.variants;
      const images = `${shop}/products/${product.id}/images`;
      const urls: string[] = [];
      for (const extra of [{}, { variantId: red?.id }]) {
        const upload = await admin(cookie, 'POST', `${images}/upload-url`, {
          contentType: 'image/webp',
          bytes: 1024,
        });
        const { storageKey } = ImageUploadDtoSchema.parse(await upload.json());
        harness.objectStorage.put(storageKey, { contentType: 'image/webp', bytes: 1024 });
        const res = await admin(cookie, 'POST', images, { storageKey, ...extra });
        urls.push(ProductImageDtoSchema.parse(await res.json()).url);
      }

      const archived = await admin(cookie, 'POST', `${shop}/variants/${red?.id}/archive`);
      expect(archived.status).toBe(200);

      const expected = [{ url: urls[0], alt: null, variantId: null }];
      const detail = await store(site.publishableKey, `/catalog/products/${product.id}`);
      expect(StorefrontProductDtoSchema.parse(await detail.json()).images).toEqual(expected);
      const listed = await store(site.publishableKey, '/catalog/products');
      const page = StorefrontProductListDtoSchema.parse(await listed.json());
      expect(page.items.map((item) => item.images)).toEqual([expected]);
      // Admin still shows both.
      const own = await admin(cookie, 'GET', `${shop}/products/${product.id}`);
      expect(ProductDetailDtoSchema.parse(await own.json()).images).toHaveLength(2);
    });

    it('places a web order, reserves stock, and replays it without a second token', async () => {
      const { cookie, shop, site } = await seedShop();
      const { variantId, productId } = await createProduct(cookie, shop, 'Shirt', 3);

      const res = await checkout(site.publishableKey, order(variantId, 2), 'attempt-1');
      expect(res.status).toBe(201);
      expect(res.headers.get('set-cookie')).toBeNull();
      const placed = StorefrontCheckoutDtoSchema.parse(await res.json());
      expect(placed).toEqual({
        orderNumber: 1001,
        orderDisplayNumber: '#1001',
        status: 'pending',
        totalMinor: 50_000,
        currency: 'BDT',
      });

      const retry = await checkout(
        site.publishableKey,
        { ...order(variantId, 2), turnstileToken: 'spent' },
        'attempt-1',
      );
      expect(retry.status).toBe(201);
      expect(await retry.json()).toEqual(placed);
      expect(await count('orders')).toBe(1);

      const listed = await admin(cookie, 'GET', `${shop}/orders`);
      const [summary] = OrderListDtoSchema.parse(await listed.json()).items;
      expect(summary).toMatchObject({
        source: 'web',
        storefrontChannelId: site.id,
        createdBy: null,
        customerName: 'Karim',
        customerPhone: '01712345678',
        shippingAddress: 'House 1, Road 2, Dhaka',
      });
      const product = await admin(cookie, 'GET', `${shop}/products/${productId}`);
      expect(ProductDetailDtoSchema.parse(await product.json()).variants[0]?.stockOnHand).toBe(1);
    });

    it('reuses the customer with that phone and leaves the record unchanged', async () => {
      const { cookie, shop, site } = await seedShop();
      const { variantId } = await createProduct(cookie, shop, 'Shirt', 5);
      const saved = await admin(cookie, 'POST', `${shop}/customers`, {
        name: 'Abdul Karim',
        phone: '+8801712345678',
      });
      const { id } = (await saved.json()) as { id: string };

      expect((await checkout(site.publishableKey, order(variantId))).status).toBe(201);
      expect(await count('customers')).toBe(1);
      const listed = await admin(cookie, 'GET', `${shop}/orders`);
      const [summary] = OrderListDtoSchema.parse(await listed.json()).items;
      expect(summary).toMatchObject({ customerId: id, customerName: 'Karim' });
      const detail = await admin(cookie, 'GET', `${shop}/orders/${summary?.id}`);
      expect(OrderDetailDtoSchema.parse(await detail.json()).source).toBe('web');
      const customer = await admin(cookie, 'GET', `${shop}/customers/${id}`);
      expect(await customer.json()).toMatchObject({ name: 'Abdul Karim' });
    });
  });

  describe('edge cases', () => {
    it('reopens a disabled channel with the same key, audited once', async () => {
      const { site } = await seedShop();
      await cli('disable', '--id', site.id);
      await expectError(
        await store(site.publishableKey, '/catalog'),
        401,
        'STOREFRONT_KEY_INVALID',
      );

      const { channels } = await cli('enable', '--id', site.id);
      expect(channels[0]).toMatchObject({
        status: 'active',
        publishableKey: site.publishableKey,
      });
      await cli('enable', '--id', site.id);
      expect((await store(site.publishableKey, '/catalog')).status).toBe(200);
      const audit = await harness.container.db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM audit_logs
            WHERE target_id = ${site.id} AND action LIKE '%.enabled'`,
      );
      expect(audit.rows[0]?.n).toBe(1);
    });

    it('hides archived products and variants and refuses to sell them', async () => {
      const { cookie, shop, site } = await seedShop();
      const gone = await createProduct(cookie, shop, 'Gone', 5);
      expect(
        (await admin(cookie, 'POST', `${shop}/products/${gone.productId}/archive`)).status,
      ).toBe(200);
      const kept = await createProduct(cookie, shop, 'Kept', 5);
      const added = await admin(cookie, 'POST', `${shop}/products`, {
        name: 'Sized',
        optionNames: ['size'],
        variants: [
          { sku: 'S-1', options: { size: 'S' }, priceMinor: 1, initialStock: 1 },
          { sku: 'M-1', options: { size: 'M' }, priceMinor: 1, initialStock: 1 },
        ],
      });
      const sized = ProductDetailDtoSchema.parse(await added.json());
      const small = sized.variants[0]?.id as string;
      expect((await admin(cookie, 'POST', `${shop}/variants/${small}/archive`)).status).toBe(200);

      const listed = await store(site.publishableKey, '/catalog/products');
      const page = StorefrontProductListDtoSchema.parse(await listed.json());
      expect(page.items.map((item) => item.id)).toEqual([sized.id, kept.productId]);
      expect(page.items[0]?.variants.map((variant) => variant.options)).toEqual([{ size: 'M' }]);
      await expectError(
        await store(site.publishableKey, `/catalog/products/${gone.productId}`),
        404,
        'PRODUCT_NOT_FOUND',
      );
      await expectError(await checkout(site.publishableKey, order(small)), 409, 'RECORD_ARCHIVED');
    });

    it('pages with a cursor and filters by category and name', async () => {
      const { cookie, shop, site } = await seedShop();
      await createProduct(cookie, shop, 'A', 1, { category: 'Home' });
      await createProduct(cookie, shop, 'B', 1, { category: 'Clothing' });
      await createProduct(cookie, shop, 'C', 1, { category: 'Home' });
      const names = async (query: string) => {
        const res = await store(site.publishableKey, `/catalog/products${query}`);
        const page = StorefrontProductListDtoSchema.parse(await res.json());
        return { names: page.items.map((item) => item.name), next: page.nextCursor };
      };

      const first = await names('?limit=2');
      expect(first.names).toEqual(['C', 'B']);
      expect(await names(`?limit=2&cursor=${first.next}`)).toEqual({ names: ['A'], next: null });
      expect((await names('?category=Home')).names).toEqual(['C', 'A']);
      expect((await names('?q=b')).names).toEqual(['B']);
      expect((await names('?q=%25')).names).toEqual([]);
    });

    it('keeps each website to its own office', async () => {
      const { cookie, shop, branchShop, site, branchSite } = await seedShop();
      const mine = await createProduct(cookie, shop, 'Main', 2);
      const theirs = await createProduct(cookie, branchShop, 'Branch', 2);

      const listed = await store(branchSite.publishableKey, '/catalog/products', {
        origin: OTHER_ORIGIN,
      });
      const page = StorefrontProductListDtoSchema.parse(await listed.json());
      expect(page.items.map((item) => item.id)).toEqual([theirs.productId]);
      await expectError(
        await store(site.publishableKey, `/catalog/products/${theirs.productId}`),
        404,
        'PRODUCT_NOT_FOUND',
      );
      await expectError(
        await checkout(site.publishableKey, order(theirs.variantId)),
        404,
        'VARIANT_NOT_FOUND',
      );
      expect(await count('customers')).toBe(0);
      expect((await checkout(site.publishableKey, order(mine.variantId))).status).toBe(201);
    });

    it('answers preflights for allowed origins only', async () => {
      await seedShop();
      const preflight = (origin: string) =>
        store(undefined, '/checkout', { method: 'OPTIONS', origin });

      const allowed = await preflight(ORIGIN);
      expect(allowed.status).toBe(204);
      expect(allowed.headers.get('access-control-allow-origin')).toBe(ORIGIN);
      expect(allowed.headers.get('access-control-allow-headers')).toContain(
        'X-Qrew-Storefront-Key',
      );
      const foreign = await preflight('https://evil.example.com');
      expect(foreign.status).toBe(403);
      expect(foreign.headers.get('access-control-allow-origin')).toBeNull();
    });
  });

  describe('concurrency and tenants', () => {
    async function stockOf(cookie: string, shop: string, productId: string) {
      const res = await admin(cookie, 'GET', `${shop}/products/${productId}`);
      return ProductDetailDtoSchema.parse(await res.json()).variants[0]?.stockOnHand;
    }

    it('sells the last unit once', async () => {
      const { cookie, shop, site } = await seedShop();
      const { variantId, productId } = await createProduct(cookie, shop, 'Last', 1);
      const results = await Promise.all(
        ['01712345678', '01812345678'].map((phone) =>
          checkout(site.publishableKey, order(variantId, 1, phone)),
        ),
      );
      expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
      expect(await stockOf(cookie, shop, productId)).toBe(0);
      expect(await count('orders')).toBe(1);
    });

    it('makes one customer for two orders from one new phone', async () => {
      const { cookie, shop, site } = await seedShop();
      const first = await createProduct(cookie, shop, 'One', 5);
      const second = await createProduct(cookie, shop, 'Two', 5);
      const results = await Promise.all(
        [first, second].map(({ variantId }) => checkout(site.publishableKey, order(variantId))),
      );
      expect(results.map((res) => res.status)).toEqual([201, 201]);
      expect(await count('customers')).toBe(1);
    });

    it('places one order for parallel requests with one key', async () => {
      const { cookie, shop, site } = await seedShop();
      const { variantId, productId } = await createProduct(cookie, shop, 'Once', 5);
      const results = await Promise.all(
        [1, 2].map(() => checkout(site.publishableKey, order(variantId), 'double-click')),
      );
      expect(results.map((res) => res.status)).toEqual([201, 201]);
      const [first, second] = await Promise.all(results.map((res) => res.json()));
      expect(first).toEqual(second);
      expect(await stockOf(cookie, shop, productId)).toBe(4);
    });

    it('keeps one tenant’s products and customers out of another’s website', async () => {
      const { cookie, shop, site } = await seedShop();
      const { variantId } = await createProduct(cookie, shop, 'Mine', 5);
      expect((await checkout(site.publishableKey, order(variantId))).status).toBe(201);

      const { tenancyRepo, officeModuleRepo } = harness.container;
      const tenant = await tenancyRepo.insertTenant({ name: 'Other', slug: 'other-shop' });
      const tenantId = asTenantId(tenant.id);
      const office = await tenancyRepo.insertOffice({ tenantId, name: 'main', slug: 'main' });
      await harness.container.db
        .insert(officeSettings)
        .values({ tenantId: tenant.id, officeId: office.id, currency: 'BDT' });
      for (const moduleKey of ['products', 'channels'] as const) {
        await officeModuleRepo.enableModule({
          tenantId,
          officeId: asOfficeId(office.id),
          moduleKey,
          enabledBy: null,
        });
      }
      const { channels } = await cli(
        'create',
        '--tenant-slug',
        'other-shop',
        '--office-slug',
        'main',
        '--name',
        'Other website',
        '--origin',
        ORIGIN,
      );
      const other = channels[0]?.publishableKey as string;

      const listed = await store(other, '/catalog/products');
      expect(await listed.json()).toEqual({ items: [], nextCursor: null });
      await expectError(await checkout(other, order(variantId)), 404, 'VARIANT_NOT_FOUND');
      expect(await count('customers')).toBe(1);
      expect(await count('orders')).toBe(1);
    });
  });

  describe('error cases', () => {
    it('refuses bad keys, foreign origins and disabled channels', async () => {
      const { site, branchSite } = await seedShop();
      await expectError(await store(undefined, '/catalog'), 401, 'STOREFRONT_KEY_INVALID');
      const unknown = await store('pk_live_nope', '/catalog');
      expect(unknown.headers.get('access-control-allow-origin')).toBe(ORIGIN);
      await expectError(unknown, 401, 'STOREFRONT_KEY_INVALID');

      for (const origin of ['https://evil.example.com', OTHER_ORIGIN, null]) {
        const res = await store(site.publishableKey, '/catalog', { origin });
        expect(res.headers.get('access-control-allow-origin')).toBeNull();
        await expectError(res, 403, 'STOREFRONT_ORIGIN_FORBIDDEN');
      }

      await cli('disable', '--id', branchSite.id);
      await expectError(
        await store(branchSite.publishableKey, '/catalog', { origin: OTHER_ORIGIN }),
        401,
        'STOREFRONT_KEY_INVALID',
      );
    });

    it('refuses a store that is suspended or has its channels module switched off', async () => {
      const { tenantId, mainId, site } = await seedShop();
      await harness.container.officeModuleRepo.disableModule(
        { tenantId, officeId: mainId },
        'channels',
      );
      await expectError(await store(site.publishableKey, '/catalog'), 403, 'MODULE_NOT_ENABLED');

      await harness.container.db.execute(sql`UPDATE tenants SET status = 'suspended'`);
      await expectError(
        await store(site.publishableKey, '/catalog'),
        401,
        'STOREFRONT_KEY_INVALID',
      );
    });

    it('stores nothing when checkout is refused', async () => {
      const { cookie, shop, site } = await seedShop();
      const { variantId } = await createProduct(cookie, shop, 'Shirt', 2);
      const good = order(variantId);
      const key = site.publishableKey;

      for (const turnstileToken of [undefined, 'robot']) {
        await expectError(
          await checkout(key, { ...good, turnstileToken }),
          400,
          'TURNSTILE_FAILED',
        );
      }
      const short = await expectError(
        await checkout(key, order(variantId, 3)),
        409,
        'INSUFFICIENT_STOCK',
      );
      expect(short.details).toEqual([
        {
          field: 'lines.0.quantity',
          message: `Not enough stock of variant ${variantId}`,
          code: 'insufficient_stock',
        },
      ]);
      const invalid = [
        order(variantId, 0),
        order(variantId, 21),
        {
          ...good,
          lines: [
            { variantId, quantity: 11 },
            { variantId, quantity: 10 },
          ],
        },
        { ...good, lines: Array.from({ length: 51 }, () => ({ variantId, quantity: 1 })) },
        order(variantId, 1, '12345'),
        { ...good, discountMinor: 100 },
      ];
      for (const body of invalid) {
        await expectError(await checkout(key, body), 422, 'VALIDATION_ERROR');
      }
      expect(await count('orders')).toBe(0);
      expect(await count('customers')).toBe(0);
    });

    it('rejects a reused idempotency key and never replays a staff order', async () => {
      const { cookie, shop, site } = await seedShop();
      const { variantId } = await createProduct(cookie, shop, 'Shirt', 9);
      const key = site.publishableKey;
      expect((await checkout(key, order(variantId), 'same')).status).toBe(201);
      await expectError(
        await checkout(key, order(variantId, 2), 'same'),
        409,
        'IDEMPOTENCY_KEY_REUSED',
      );

      const customer = await admin(cookie, 'POST', `${shop}/customers`, { name: 'Walk-in' });
      const { id } = (await customer.json()) as { id: string };
      const staff = await admin(
        cookie,
        'POST',
        `${shop}/orders`,
        { customerId: id, items: [{ variantId, quantity: 1 }] },
        'staff-key',
      );
      expect(staff.status).toBe(201);
      expect(OrderDetailDtoSchema.parse(await staff.json()).source).toBe('admin');
      const web = await checkout(key, order(variantId), 'staff-key');
      expect(web.status).toBe(201);
      expect(StorefrontCheckoutDtoSchema.parse(await web.json()).orderNumber).toBe(1003);
    });

    it('limits checkout to 60 requests a minute from one address', async () => {
      const { site } = await seedShop();
      for (let attempt = 0; attempt < 60; attempt += 1) {
        expect((await checkout(site.publishableKey, {})).status).toBe(422);
      }
      const limited = await checkout(site.publishableKey, {});
      expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(limited.headers.get('access-control-allow-origin')).toBe(ORIGIN);
      await expectError(limited, 429, 'RATE_LIMITED');
      // The catalogue has its own, larger allowance.
      expect((await store(site.publishableKey, '/catalog')).status).toBe(200);
    });

    it('keeps one address from using up the catalogue allowance of a key', async () => {
      const { site } = await seedShop();
      // As many requests as the whole key allows, all from one address.
      const statuses: number[] = [];
      for (let sent = 0; sent < 6000; sent += 100) {
        const batch = await Promise.all(
          Array.from({ length: 100 }, () => store(site.publishableKey, '/catalog')),
        );
        statuses.push(...batch.map((res) => res.status));
      }
      expect(statuses.filter((status) => status === 200)).toHaveLength(1200);
      expect(statuses.filter((status) => status === 429)).toHaveLength(4800);

      ip = `198.51.100.${++sequence}`;
      expect((await store(site.publishableKey, '/catalog')).status).toBe(200);
      // All within one rate limit window.
    }, 50_000);

    it('answers a broken body with 400, not an internal error', async () => {
      const { site } = await seedShop();
      const res = await harness.app.request(`${BASE}/checkout`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'x-forwarded-for': ip,
          'x-qrew-storefront-key': site.publishableKey,
          'content-type': 'application/json',
          'idempotency-key': 'broken',
        },
        body: '{"lines":',
      });
      await expectError(res, 400, 'MALFORMED_REQUEST');
    });

    it('refuses bad CLI input', async () => {
      const { site } = await seedShop();
      for (const origin of ['https://shop.example.com/', 'http://shop.example.com', '*']) {
        await expect(cli('add-origin', '--id', site.id, '--origin', origin)).rejects.toMatchObject({
          code: 'VALIDATION_ERROR',
        });
      }
      await expect(cli('delete', '--id', site.id)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
    });
  });
});
