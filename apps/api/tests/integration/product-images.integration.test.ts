import {
  ApiErrorSchema,
  ImageUploadDtoSchema,
  MAX_IMAGE_BYTES,
  ProductDetailDtoSchema,
  type ProductImageDto,
  ProductImageDtoSchema,
  ProductImageListDtoSchema,
  ProductListDtoSchema,
} from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';
const MB = 1024 * 1024;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const SHIRT = {
  name: 'Shirt',
  optionNames: ['Size'],
  variants: ['M', 'L'].map((size) => ({
    sku: `SH-${size}`,
    options: { Size: size },
    priceMinor: 1000,
  })),
};

describe('Product images', () => {
  let harness: TestHarness;
  let bare: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
    bare = await createTestHarness({ objectStorage: null });
  });

  beforeEach(async () => {
    await harness.resetDatabase();
    harness.objectStorage.objects.clear();
  });

  afterAll(async () => {
    await harness.close();
    await bare.close();
  });

  async function request(
    cookie: string,
    method: Method,
    path: string,
    body?: unknown,
    target: TestHarness = harness,
  ) {
    return target.app.request(path, {
      method,
      headers: {
        cookie,
        origin: target.env.WEB_PUBLIC_ORIGIN,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function expectError(res: Response, status: number, code: string) {
    const { error } = ApiErrorSchema.parse(await res.json());
    expect({ status: res.status, code: error.code }).toEqual({ status, code });
  }

  /** Offices North and South with commerce enabled, a signed-in owner and one North product. */
  async function seedShop(slug = 'acme') {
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
    const ownerMembership = await tenancyRepo.insertMembership({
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
        membershipId: ownerMembership.id,
        roleId: roles.office_owner,
      });
    }
    const signIn = await request('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    const jar = new TestCookieJar();
    jar.ingest(signIn);
    const cookie = jar.toHeader();

    const office = (officeId: string) => `/api/v1/tenants/${tenant.id}/offices/${officeId}`;
    for (const { id } of [north, south]) {
      await harness.container.officeModuleRepo.enableModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(id),
        moduleKey: 'products',
        enabledBy: null,
      });
    }
    const shop = `${office(north.id)}/commerce`;
    const otherShop = `${office(south.id)}/commerce`;
    const product = await createProduct(cookie, shop, SHIRT);
    return {
      roles,
      tenant,
      north,
      cookie,
      shop,
      otherShop,
      product,
      images: `${shop}/products/${product.id}/images`,
    };
  }

  type Shop = Awaited<ReturnType<typeof seedShop>>;

  async function createProduct(cookie: string, shop: string, body: unknown) {
    const res = await request(cookie, 'POST', `${shop}/products`, body);
    expect(res.status).toBe(201);
    return ProductDetailDtoSchema.parse(await res.json());
  }

  async function readProduct({ cookie, shop, product }: Shop, target: TestHarness = harness) {
    const res = await request(cookie, 'GET', `${shop}/products/${product.id}`, undefined, target);
    expect(res.status).toBe(200);
    return ProductDetailDtoSchema.parse(await res.json());
  }

  async function uploadUrl(
    { cookie, images }: Shop,
    body: Record<string, unknown> = { contentType: 'image/jpeg', bytes: MB },
  ) {
    const res = await request(cookie, 'POST', `${images}/upload-url`, body);
    expect(res.status).toBe(200);
    return ImageUploadDtoSchema.parse(await res.json());
  }

  /** Upload URL, the browser's `PUT`, then confirm. */
  async function addImage(shop: Shop, extra: Record<string, unknown> = {}) {
    const { storageKey } = await uploadUrl(shop);
    harness.objectStorage.put(storageKey, { contentType: 'image/jpeg', bytes: MB });
    const res = await request(shop.cookie, 'POST', shop.images, { storageKey, ...extra });
    expect(res.status).toBe(201);
    return { storageKey, image: ProductImageDtoSchema.parse(await res.json()) };
  }

  /** A `/t/{slug}` member of North who can only read products. */
  async function seedViewer({ roles, tenant, north }: Shop) {
    const { authzRepo, tenancyRepo } = harness.container;
    const emptyRole = await authzRepo.insertCustomRole({
      tenantId: asTenantId(tenant.id),
      officeId: null,
      scopeType: 'tenant',
      key: 'viewer',
      name: 'viewer',
      permissions: [],
    });
    const membership = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: null,
      email: 'viewer@qrew.test',
      name: 'viewer',
      roleId: emptyRole.id,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: tenant.id,
      officeId: north.id,
      membershipId: membership.id,
      roleId: null,
    });
    await tenancyRepo.insertMemberSession({
      tenantId: tenant.id,
      membershipId: membership.id,
      tokenHash: hashMemberToken('viewer-token'),
      expiresAt: new Date(Date.now() + 60_000),
    });
    return 'qrew_member_session=viewer-token';
  }

  const ids = (images: readonly ProductImageDto[]) => images.map((image) => image.id);

  describe('happy paths', () => {
    it('uploads, confirms, lists, reorders, edits and deletes images', async () => {
      const shop = await seedShop();
      const { cookie, images, product } = shop;

      const upload = await uploadUrl(shop);
      expect(upload.storageKey).toMatch(
        new RegExp(
          `^tenants/${shop.tenant.id}/offices/${shop.north.id}/products/${product.id}/[0-9a-f-]{36}\\.jpg$`,
        ),
      );
      expect(upload.uploadUrl).toContain('X-Amz-Expires=300');
      expect(Date.parse(upload.expiresAt)).toBeGreaterThan(Date.now());
      expect((await readProduct(shop)).images).toEqual([]);

      const first = await addImage(shop, { alt: 'Front' });
      const second = await addImage(shop);
      expect(first.image).toMatchObject({ alt: 'Front', variantId: null, position: 0 });
      expect(first.image.url).toBe(harness.objectStorage.publicUrl(first.storageKey));
      expect((await readProduct(shop)).images).toEqual([first.image, second.image]);

      const list = await request(cookie, 'GET', `${shop.shop}/products`);
      const [listed] = ProductListDtoSchema.parse(await list.json()).items;
      expect(listed?.images).toEqual([first.image, second.image]);

      const reorder = await request(cookie, 'PATCH', `${images}/order`, {
        imageIds: [second.image.id, first.image.id],
      });
      expect(reorder.status).toBe(200);
      const ordered = ProductImageListDtoSchema.parse(await reorder.json()).items;
      expect(ids(ordered)).toEqual([second.image.id, first.image.id]);
      expect(ids((await readProduct(shop)).images)).toEqual(ids(ordered));

      const [variant] = product.variants;
      const patch = await request(cookie, 'PATCH', `${images}/${first.image.id}`, {
        alt: null,
        variantId: variant?.id,
      });
      expect(patch.status).toBe(200);
      expect(ProductImageDtoSchema.parse(await patch.json())).toMatchObject({
        alt: null,
        variantId: variant?.id,
      });

      const removed = await request(cookie, 'DELETE', `${images}/${first.image.id}`);
      expect(removed.status).toBe(204);
      expect(harness.objectStorage.objects.has(first.storageKey)).toBe(false);
      expect(harness.objectStorage.objects.has(second.storageKey)).toBe(true);
      expect(ids((await readProduct(shop)).images)).toEqual([second.image.id]);

      const logs = await harness.container.authzRepo.listAuditLogs({
        tenantId: asTenantId(shop.tenant.id),
      });
      expect(
        logs
          .map((log) => log.action)
          .filter((action) => action.startsWith('office.commerce.product_image.'))
          .sort(),
      ).toEqual(
        ['added', 'added', 'removed', 'reordered', 'updated'].map(
          (action) => `office.commerce.product_image.${action}`,
        ),
      );
    });
  });

  describe('edge cases', () => {
    it('keeps an image of one variant', async () => {
      const shop = await seedShop();
      const [, large] = shop.product.variants;
      const { image } = await addImage(shop, { variantId: large?.id });
      expect(image.variantId).toBe(large?.id);
    });

    it('allows 20 images per product', async () => {
      const shop = await seedShop();
      const spare = await uploadUrl(shop);
      harness.objectStorage.put(spare.storageKey, { contentType: 'image/jpeg', bytes: MB });
      for (let index = 0; index < 20; index += 1) {
        await addImage(shop);
      }
      const another = await request(shop.cookie, 'POST', `${shop.images}/upload-url`, {
        contentType: 'image/png',
        bytes: 10,
      });
      await expectError(another, 409, 'IMAGE_LIMIT_REACHED');
      // A URL issued before the limit was reached cannot get past it either.
      const confirm = await request(shop.cookie, 'POST', shop.images, {
        storageKey: spare.storageKey,
      });
      await expectError(confirm, 409, 'IMAGE_LIMIT_REACHED');
    });

    it('lets only one of two concurrent confirms take the last place', async () => {
      const shop = await seedShop();
      for (let index = 0; index < 19; index += 1) {
        await addImage(shop);
      }
      const uploads = [await uploadUrl(shop), await uploadUrl(shop)];
      for (const { storageKey } of uploads) {
        harness.objectStorage.put(storageKey, { contentType: 'image/jpeg', bytes: MB });
      }
      const results = await Promise.all(
        uploads.map(({ storageKey }) => request(shop.cookie, 'POST', shop.images, { storageKey })),
      );
      expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
      const positions = (await readProduct(shop)).images.map((image) => image.position);
      expect(positions).toEqual([...Array(20).keys()]);
    });

    it('still edits an image whose variant was archived', async () => {
      const shop = await seedShop();
      const [variant] = shop.product.variants;
      const { image } = await addImage(shop, { variantId: variant?.id });
      const archive = `${shop.shop}/variants/${variant?.id}/archive`;
      expect((await request(shop.cookie, 'POST', archive)).status).toBe(200);
      const patch = await request(shop.cookie, 'PATCH', `${shop.images}/${image.id}`, {
        alt: 'Side',
        variantId: variant?.id,
      });
      expect(patch.status).toBe(200);
      expect((await readProduct(shop)).images).toEqual([{ ...image, alt: 'Side' }]);
    });

    it('succeeds on delete when the file cannot be removed', async () => {
      const shop = await seedShop();
      const { image } = await addImage(shop);
      const failing = vi
        .spyOn(harness.objectStorage, 'delete')
        .mockRejectedValueOnce(new Error('storage is down'));
      const res = await request(shop.cookie, 'DELETE', `${shop.images}/${image.id}`);
      expect(res.status).toBe(204);
      expect((await readProduct(shop)).images).toEqual([]);
      failing.mockRestore();
    });

    it('archives the images with the product and keeps the files', async () => {
      const shop = await seedShop();
      const { storageKey, image } = await addImage(shop);
      const archive = await request(
        shop.cookie,
        'POST',
        `${shop.shop}/products/${shop.product.id}/archive`,
      );
      expect(ProductDetailDtoSchema.parse(await archive.json()).images).toEqual([]);
      expect((await readProduct(shop)).images).toEqual([]);
      expect(harness.objectStorage.objects.has(storageKey)).toBe(true);
      const { rows } = await harness.container.db.execute(
        sql`SELECT id FROM product_images WHERE archived_at IS NOT NULL`,
      );
      expect(rows).toEqual([{ id: image.id }]);
      await expectError(
        await request(shop.cookie, 'DELETE', `${shop.images}/${image.id}`),
        409,
        'RECORD_ARCHIVED',
      );
    });

    it('answers 503 on image routes without object storage and leaves products working', async () => {
      const shop = await seedShop();
      await addImage(shop);
      const some = shop.product.id;
      const calls: [Method, string, unknown?][] = [
        ['POST', `${shop.images}/upload-url`, { contentType: 'image/jpeg', bytes: MB }],
        ['POST', shop.images, { storageKey: 'x' }],
        ['PATCH', `${shop.images}/order`, { imageIds: [some] }],
        ['PATCH', `${shop.images}/${some}`, { alt: 'x' }],
        ['DELETE', `${shop.images}/${some}`],
      ];
      for (const [method, path, body] of calls) {
        const res = await request(shop.cookie, method, path, body, bare);
        await expectError(res, 503, 'IMAGES_NOT_CONFIGURED');
      }
      expect((await readProduct(shop, bare)).images).toEqual([]);
    });
  });

  describe('error cases', () => {
    it('rejects a wrong type or a file over 5 MB', async () => {
      const { cookie, images } = await seedShop();
      for (const body of [
        { contentType: 'image/gif', bytes: 10 },
        { contentType: 'image/jpeg', bytes: MAX_IMAGE_BYTES + 1 },
        { contentType: 'image/jpeg', bytes: 0 },
      ]) {
        const res = await request(cookie, 'POST', `${images}/upload-url`, body);
        await expectError(res, 422, 'VALIDATION_ERROR');
      }
    });

    it('rejects a confirm without an upload, or with a different file', async () => {
      const shop = await seedShop();
      const { storageKey } = await uploadUrl(shop);
      const confirm = () => request(shop.cookie, 'POST', shop.images, { storageKey });

      await expectError(await confirm(), 422, 'IMAGE_NOT_UPLOADED');
      harness.objectStorage.put(storageKey, { contentType: 'image/png', bytes: MB });
      await expectError(await confirm(), 422, 'IMAGE_MISMATCH');
      harness.objectStorage.put(storageKey, {
        contentType: 'image/jpeg',
        bytes: MAX_IMAGE_BYTES + 1,
      });
      await expectError(await confirm(), 422, 'IMAGE_MISMATCH');
      expect((await readProduct(shop)).images).toEqual([]);

      harness.objectStorage.put(storageKey, { contentType: 'image/jpeg', bytes: MB });
      expect((await confirm()).status).toBe(201);
      await expectError(await confirm(), 409, 'IMAGE_ALREADY_ADDED');
    });

    it("rejects another office's key, product, variant and image", async () => {
      const shop = await seedShop();
      const { cookie, otherShop } = shop;
      const { storageKey, image } = await addImage(shop);
      const theirs = await createProduct(cookie, otherShop, SHIRT);
      const theirImages = `${otherShop}/products/${theirs.id}/images`;

      await expectError(
        await request(cookie, 'POST', theirImages, { storageKey }),
        422,
        'IMAGE_KEY_INVALID',
      );
      await expectError(
        await request(cookie, 'POST', `${otherShop}/products/${shop.product.id}/images`, {
          storageKey,
        }),
        404,
        'PRODUCT_NOT_FOUND',
      );
      await expectError(
        await request(cookie, 'POST', `${shop.images}/upload-url`, {
          contentType: 'image/jpeg',
          bytes: MB,
          variantId: theirs.variants[0]?.id,
        }),
        404,
        'VARIANT_NOT_FOUND',
      );
      await expectError(
        await request(cookie, 'DELETE', `${theirImages}/${image.id}`),
        404,
        'IMAGE_NOT_FOUND',
      );
      await expectError(
        await request(cookie, 'PATCH', `${theirImages}/order`, { imageIds: [image.id] }),
        422,
        'IMAGE_ORDER_INVALID',
      );
    });

    it("rejects a variant of another product and another tenant's images", async () => {
      const shop = await seedShop();
      const { storageKey, image } = await addImage(shop);
      const cap = await createProduct(shop.cookie, shop.shop, {
        name: 'Cap',
        variants: [{ sku: 'CAP', priceMinor: 100 }],
      });
      const variantId = cap.variants[0]?.id;
      const spare = await uploadUrl(shop);
      harness.objectStorage.put(spare.storageKey, { contentType: 'image/jpeg', bytes: MB });
      const moves: [Method, string, Record<string, unknown>][] = [
        ['POST', `${shop.images}/upload-url`, { contentType: 'image/jpeg', bytes: MB, variantId }],
        ['POST', shop.images, { storageKey: spare.storageKey, variantId }],
        ['PATCH', `${shop.images}/${image.id}`, { variantId }],
      ];
      for (const [method, path, body] of moves) {
        const res = await request(shop.cookie, method, path, body);
        await expectError(res, 404, 'VARIANT_NOT_FOUND');
      }

      const rival = await seedShop('rival');
      await expectError(
        await request(rival.cookie, 'POST', rival.images, { storageKey }),
        422,
        'IMAGE_KEY_INVALID',
      );
      await expectError(
        await request(rival.cookie, 'DELETE', `${rival.images}/${image.id}`),
        404,
        'IMAGE_NOT_FOUND',
      );
      // Their session does not reach this tenant at all.
      const reach = await request(rival.cookie, 'PATCH', `${shop.images}/${image.id}`, {
        alt: 'x',
      });
      expect(reach.status).toBe(403);
      expect(harness.objectStorage.objects.has(storageKey)).toBe(true);
    });

    it('refuses a member who cannot update products', async () => {
      const shop = await seedShop();
      const { image } = await addImage(shop);
      const viewer = await seedViewer(shop);
      const calls: [Method, string, unknown?][] = [
        ['POST', `${shop.images}/upload-url`, { contentType: 'image/jpeg', bytes: MB }],
        ['POST', shop.images, { storageKey: 'x' }],
        ['PATCH', `${shop.images}/order`, { imageIds: [image.id] }],
        ['PATCH', `${shop.images}/${image.id}`, { alt: 'x' }],
        ['DELETE', `${shop.images}/${image.id}`],
      ];
      for (const [method, path, body] of calls) {
        await expectError(await request(viewer, method, path, body), 403, 'FORBIDDEN');
      }
    });
  });
});
