import {
  EffectiveOfficeLabelsDtoSchema,
  FieldDefinitionDtoSchema,
  OfficeModuleConfigDtoSchema,
  OrderDetailDtoSchema,
  ProductDetailDtoSchema,
  ProductVariantDtoSchema,
  StorefrontCheckoutDtoSchema,
  TenantLabelsDtoSchema,
} from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';
const ORIGIN = 'http://localhost:3000';
const STOREFRONT_ORIGIN = 'https://shop.example.com';

describe('per-module office configuration (#94)', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness?.close();
  });

  async function signInUser(email: string, name: string, isAdmin = false) {
    const { userDirectory, passwordHasher } = harness.container;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name,
      passwordHash: await passwordHasher.hash(PASSWORD),
    });

    const signInRes = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(signInRes.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(signInRes);

    if (isAdmin) {
      await harness.container.db
        .update(authUsers)
        .set({ twoFactorEnabled: true })
        .where(eq(authUsers.id, user.id));
      await harness.container.bootstrapSuperAdmin.execute({ email });
    }

    return { userId: user.id, cookie: jar.toHeader() };
  }

  async function seedShop(
    slug: string,
    modules: string[] = [
      'office_config',
      'products',
      'inventory',
      'customers',
      'orders',
      'channels',
    ],
  ) {
    const { authzRepo, tenancyRepo, officeModuleRepo } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: `Shop ${slug}`, slug });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'Main Office',
      slug: 'main',
    });
    const owner = await signInUser(`owner@${slug}.test`, `Owner ${slug}`);
    const ownerMembership = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: asUserId(owner.userId),
      email: `owner@${slug}.test`,
      name: `Owner ${slug}`,
      roleId: roles.tenant_owner,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: tenant.id,
      officeId: office.id,
      membershipId: ownerMembership.id,
      roleId: roles.office_manager,
    });

    const member = await signInUser(`member@${slug}.test`, `Member ${slug}`);
    const memberMembership = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: asUserId(member.userId),
      email: `member@${slug}.test`,
      name: `Member ${slug}`,
      roleId: roles.office_member,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: tenant.id,
      officeId: office.id,
      membershipId: memberMembership.id,
      roleId: roles.office_member,
    });

    if (modules.length > 0) {
      await officeModuleRepo.grantTenantModules(tenant.id, modules as never, null);
      await officeModuleRepo.grantOfficeModules(
        { tenantId: tenant.id, officeId: office.id },
        modules as never,
        null,
      );
      await officeModuleRepo.enableOfficeModules(
        { tenantId: tenant.id, officeId: office.id },
        modules as never,
        null,
      );
    }

    return { tenant, office, owner, member, roles };
  }

  function req(
    method: string,
    path: string,
    cookie: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ) {
    return harness.app.request(path, {
      method,
      headers: {
        cookie,
        origin: ORIGIN,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...extraHeaders,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  describe('happy paths', () => {
    it('reads and updates module config on customer and platform endpoints with audit logs', async () => {
      const admin = await signInUser('admin@qrew.test', 'Platform Admin', true);
      const { tenant, office, owner } = await seedShop('cfg-happy');

      const customerBase = `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/orders/config`;
      const platformBase = `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules/orders/config`;

      const initialRes = await req('GET', customerBase, owner.cookie);
      expect(initialRes.status).toBe(200);
      const initial = OfficeModuleConfigDtoSchema.parse(await initialRes.json());
      expect(initial.version).toBe(0);
      expect(initial.config).toEqual({});

      const putCustomer = await req('PUT', customerBase, owner.cookie, {
        expectedVersion: 0,
        config: {
          labels: { nav: 'Sales', 'status.pending': 'Awaiting' },
          numbering: { prefix: 'ORD' },
          defaultDeliveryFeeMinor: 6000,
        },
      });
      expect(putCustomer.status).toBe(200);
      const afterCustomer = OfficeModuleConfigDtoSchema.parse(await putCustomer.json());
      expect(afterCustomer.version).toBe(1);
      expect(afterCustomer.config).toEqual({
        labels: { nav: 'Sales', 'status.pending': 'Awaiting' },
        numbering: { prefix: 'ORD' },
        defaultDeliveryFeeMinor: 6000,
      });

      const getPlatform = await req('GET', platformBase, admin.cookie);
      expect(getPlatform.status).toBe(200);
      expect(OfficeModuleConfigDtoSchema.parse(await getPlatform.json()).version).toBe(1);

      const putPlatform = await req('PUT', platformBase, admin.cookie, {
        expectedVersion: 1,
        config: {
          labels: { nav: 'Dispatches' },
          numbering: { prefix: 'DSP' },
          defaultDeliveryFeeMinor: 8000,
        },
      });
      expect(putPlatform.status).toBe(200);
      expect(OfficeModuleConfigDtoSchema.parse(await putPlatform.json()).version).toBe(2);

      const audits = await harness.container.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'office.module_config.updated'));
      expect(audits).toHaveLength(2);
      expect(audits.map((a) => a.scopeType).sort()).toEqual(['office', 'platform']);
    });

    it('manages tenant labels and resolves effective labels (office -> tenant -> default) for office members', async () => {
      const admin = await signInUser('admin@qrew.test', 'Platform Admin', true);
      const { tenant, office, owner, member } = await seedShop('labels-happy');

      const tenantLabelsPath = `/api/v1/platform/tenants/${tenant.id}/labels`;
      const officeOrdersPath = `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/orders/config`;
      const effectivePath = `/api/v1/tenants/${tenant.id}/offices/${office.id}/labels`;

      const initialTenantRes = await req('GET', tenantLabelsPath, admin.cookie);
      expect(initialTenantRes.status).toBe(200);
      expect(TenantLabelsDtoSchema.parse(await initialTenantRes.json()).version).toBe(0);

      const putTenantRes = await req('PUT', tenantLabelsPath, admin.cookie, {
        expectedVersion: 0,
        labels: {
          orders: { nav: 'Tenant Orders', singular: 'Tenant Order' },
          customers: { nav: 'Clients', singular: 'Client', plural: 'Clients' },
        },
      });
      expect(putTenantRes.status).toBe(200);
      expect(TenantLabelsDtoSchema.parse(await putTenantRes.json()).version).toBe(1);

      const putOfficeRes = await req('PUT', officeOrdersPath, owner.cookie, {
        expectedVersion: 0,
        config: {
          labels: { nav: 'Office Sales' },
        },
      });
      expect(putOfficeRes.status).toBe(200);

      // Plain office_member (without office.settings.update) can read effective labels.
      const effectiveRes = await req('GET', effectivePath, member.cookie);
      expect(effectiveRes.status).toBe(200);
      const effective = EffectiveOfficeLabelsDtoSchema.parse(await effectiveRes.json());
      expect(effective.labels.orders).toEqual({
        nav: 'Office Sales',
        singular: 'Tenant Order',
        plural: 'Orders',
        'status.pending': 'Pending',
        'status.confirmed': 'Confirmed',
        'status.shipped': 'Shipped',
        'status.delivered': 'Delivered',
        'status.cancelled': 'Cancelled',
      });
      expect(effective.labels.customers).toEqual({
        nav: 'Clients',
        singular: 'Client',
        plural: 'Clients',
      });
    });

    it('applies order prefix, default delivery fee (staff + storefront), and low-stock threshold to new records only', async () => {
      const { tenant, office, owner } = await seedShop('defaults-happy');

      // 1. Create a product + variant and customer BEFORE setting configs.
      const productBeforeRes = await req(
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce/products`,
        owner.cookie,
        {
          name: 'Classic Tee',
          variants: [{ sku: 'TEE-001', priceMinor: 10000, initialStock: 50 }],
        },
      );
      expect(productBeforeRes.status).toBe(201);
      const productBefore = ProductDetailDtoSchema.parse(await productBeforeRes.json());
      const variantBefore = productBefore.variants[0]!;
      expect(variantBefore.lowStockThreshold).toBe(0);

      const customerRes = await req(
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce/customers`,
        owner.cookie,
        { name: 'Ayesha', phone: '01711000001' },
      );
      expect(customerRes.status).toBe(201);
      const customer = (await customerRes.json()) as { id: string };

      const orderBeforeRes = await req(
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce/orders`,
        owner.cookie,
        {
          customerId: customer.id,
          items: [{ variantId: variantBefore.id, quantity: 1 }],
        },
        { 'Idempotency-Key': 'order-before-1' },
      );
      expect(orderBeforeRes.status).toBe(201);
      const orderBefore = OrderDetailDtoSchema.parse(await orderBeforeRes.json());
      expect(orderBefore.displayNumber).toBe('#1001');
      expect(orderBefore.deliveryFeeMinor).toBe(0);

      // 2. Configure orders and inventory defaults.
      expect(
        (
          await req(
            'PUT',
            `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/orders/config`,
            owner.cookie,
            {
              expectedVersion: 0,
              config: { numbering: { prefix: 'ORD' }, defaultDeliveryFeeMinor: 6000 },
            },
          )
        ).status,
      ).toBe(200);

      expect(
        (
          await req(
            'PUT',
            `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/inventory/config`,
            owner.cookie,
            {
              expectedVersion: 0,
              config: { defaultLowStockThreshold: 7 },
            },
          )
        ).status,
      ).toBe(200);

      // 3. New product & added variant get inventory default; existing variant stays 0.
      const productAfterRes = await req(
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce/products`,
        owner.cookie,
        {
          name: 'Hoodie',
          optionNames: ['Size'],
          variants: [
            { sku: 'HOOD-001', options: { Size: 'M' }, priceMinor: 20000, initialStock: 20 },
          ],
        },
      );
      expect(productAfterRes.status).toBe(201);
      const productAfter = ProductDetailDtoSchema.parse(await productAfterRes.json());
      expect(productAfter.variants[0]!.lowStockThreshold).toBe(7);

      const addedVariantRes = await req(
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce/products/${productAfter.id}/variants`,
        owner.cookie,
        { sku: 'HOOD-002', options: { Size: 'L' }, priceMinor: 22000, initialStock: 10 },
      );
      expect(addedVariantRes.status).toBe(201);
      expect(ProductVariantDtoSchema.parse(await addedVariantRes.json()).lowStockThreshold).toBe(7);

      const refreshedBeforeRes = await req(
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce/products/${productBefore.id}`,
        owner.cookie,
      );
      expect(
        ProductDetailDtoSchema.parse(await refreshedBeforeRes.json()).variants[0]!
          .lowStockThreshold,
      ).toBe(0);

      // 4. New staff order gets prefix + defaultDeliveryFeeMinor; old order stays #1001 / 0.
      const orderAfterRes = await req(
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce/orders`,
        owner.cookie,
        {
          customerId: customer.id,
          items: [{ variantId: variantBefore.id, quantity: 1 }],
        },
        { 'Idempotency-Key': 'order-after-1' },
      );
      expect(orderAfterRes.status).toBe(201);
      const orderAfter = OrderDetailDtoSchema.parse(await orderAfterRes.json());
      expect(orderAfter.displayNumber).toBe('ORD-1002');
      expect(orderAfter.deliveryFeeMinor).toBe(6000);
      expect(orderAfter.totalMinor).toBe(16000);

      // 5. Storefront checkout also gets prefix + defaultDeliveryFeeMinor.
      const channel = await harness.container.manageStorefrontChannels.create({
        office: { tenantId: asTenantId(tenant.id), officeId: asOfficeId(office.id) },
        name: 'Web Store',
        origins: [STOREFRONT_ORIGIN],
        dryRun: false,
      });
      expect(channel).not.toBeNull();
      const checkoutRes = await harness.app.request('/api/storefront/v1/checkout', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: STOREFRONT_ORIGIN,
          'X-Qrew-Storefront-Key': channel!.publishableKey,
          'Idempotency-Key': 'sf-order-1',
        },
        body: JSON.stringify({
          customer: { name: 'Web Buyer', phone: '01811000002' },
          address: 'House 10, Road 4, Banani',
          district: 'Dhaka',
          lines: [{ variantId: variantBefore.id, quantity: 1 }],
        }),
      });
      expect(checkoutRes.status).toBe(201);
      const checkout = StorefrontCheckoutDtoSchema.parse(await checkoutRes.json());
      expect(checkout.orderDisplayNumber).toBe('ORD-1003');
      expect(checkout.totalMinor).toBe(16000);

      const oldOrderGet = await req(
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce/orders/${orderBefore.id}`,
        owner.cookie,
      );
      const oldOrderRefetched = OrderDetailDtoSchema.parse(await oldOrderGet.json());
      expect(oldOrderRefetched.displayNumber).toBe('#1001');
      expect(oldOrderRefetched.deliveryFeeMinor).toBe(0);
    });

    it('supports platform field-definition mirrors (list, create, update, retire) with audit logs', async () => {
      const admin = await signInUser('admin@qrew.test', 'Platform Admin', true);
      const { tenant, office } = await seedShop('fields-platform', []);
      const base = `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/field-definitions`;

      const createRes = await req('POST', base, admin.cookie, {
        entity: 'customer',
        key: 'company_size',
        label: 'Company Size',
        type: 'select',
        options: ['1-10', '11-50'],
      });
      expect(createRes.status).toBe(201);
      const created = FieldDefinitionDtoSchema.parse(await createRes.json());

      const listRes = await req('GET', `${base}?entity=customer`, admin.cookie);
      expect(listRes.status).toBe(200);
      expect((await listRes.json()) as unknown[]).toHaveLength(1);

      const patchRes = await req('PATCH', `${base}/${created.id}`, admin.cookie, {
        label: 'Team Size',
      });
      expect(patchRes.status).toBe(200);
      expect(FieldDefinitionDtoSchema.parse(await patchRes.json()).label).toBe('Team Size');

      const retireRes = await req('POST', `${base}/${created.id}/retire`, admin.cookie);
      expect(retireRes.status).toBe(200);
      expect(FieldDefinitionDtoSchema.parse(await retireRes.json()).retiredAt).not.toBeNull();

      const audits = await harness.container.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.targetId, created.id));
      expect(audits).toHaveLength(3);
      expect(audits.every((a) => a.scopeType === 'platform')).toBe(true);
    });
  });

  describe('edge cases', () => {
    it('allows explicit 0 deliveryFeeMinor and explicit 0 lowStockThreshold to override office defaults', async () => {
      const { tenant, office, owner } = await seedShop('explicit-zero');

      await req(
        'PUT',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/orders/config`,
        owner.cookie,
        { expectedVersion: 0, config: { defaultDeliveryFeeMinor: 6000 } },
      );
      await req(
        'PUT',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/inventory/config`,
        owner.cookie,
        { expectedVersion: 0, config: { defaultLowStockThreshold: 9 } },
      );

      const prodRes = await req(
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce/products`,
        owner.cookie,
        {
          name: 'Explicit Zero Item',
          variants: [{ sku: 'EZ-1', priceMinor: 5000, initialStock: 10, lowStockThreshold: 0 }],
        },
      );
      expect(prodRes.status).toBe(201);
      const prod = ProductDetailDtoSchema.parse(await prodRes.json());
      expect(prod.variants[0]!.lowStockThreshold).toBe(0);

      const custRes = await req(
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce/customers`,
        owner.cookie,
        { name: 'Pickup Buyer', phone: '01711000009' },
      );
      const cust = (await custRes.json()) as { id: string };

      const orderRes = await req(
        'POST',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce/orders`,
        owner.cookie,
        {
          customerId: cust.id,
          items: [{ variantId: prod.variants[0]!.id, quantity: 1 }],
          deliveryFeeMinor: 0,
        },
        { 'Idempotency-Key': 'explicit-zero-order' },
      );
      expect(orderRes.status).toBe(201);
      const order = OrderDetailDtoSchema.parse(await orderRes.json());
      expect(order.deliveryFeeMinor).toBe(0);
      expect(order.totalMinor).toBe(5000);
    });

    it('preserves office module config when a module is disabled and re-enabled', async () => {
      const admin = await signInUser('admin@qrew.test', 'Platform Admin', true);
      const { tenant, office, owner } = await seedShop('persist-cfg');

      const configUrl = `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/orders/config`;
      expect(
        (
          await req('PUT', configUrl, owner.cookie, {
            expectedVersion: 0,
            config: { numbering: { prefix: 'KEEP' } },
          })
        ).status,
      ).toBe(200);

      // Platform disables orders, then re-enables orders.
      await req(
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
        admin.cookie,
        {
          granted: ['office_config', 'products', 'inventory', 'customers', 'orders', 'channels'],
          enabled: ['office_config', 'products', 'inventory', 'customers', 'channels'],
        },
      );
      await req(
        'PUT',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules`,
        admin.cookie,
        {
          granted: ['office_config', 'products', 'inventory', 'customers', 'orders', 'channels'],
          enabled: ['office_config', 'products', 'inventory', 'customers', 'orders', 'channels'],
        },
      );

      const res = await req('GET', configUrl, owner.cookie);
      expect(res.status).toBe(200);
      const dto = OfficeModuleConfigDtoSchema.parse(await res.json());
      expect(dto.version).toBe(1);
      expect(dto.config).toEqual({ numbering: { prefix: 'KEEP' } });
    });
  });

  describe('error cases', () => {
    it('returns 409 CONFIG_VERSION_CONFLICT on stale expectedVersion for office config and tenant labels', async () => {
      const admin = await signInUser('admin@qrew.test', 'Platform Admin', true);
      const { tenant, office, owner } = await seedShop('conflict-cfg');

      const cfgUrl = `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/orders/config`;
      await req('PUT', cfgUrl, owner.cookie, {
        expectedVersion: 0,
        config: { numbering: { prefix: 'A' } },
      });

      const staleCfg = await req('PUT', cfgUrl, owner.cookie, {
        expectedVersion: 0,
        config: { numbering: { prefix: 'B' } },
      });
      expect(staleCfg.status).toBe(409);
      expect((await staleCfg.json()) as { error: { code: string } }).toMatchObject({
        error: { code: 'CONFIG_VERSION_CONFLICT' },
      });

      const labelsUrl = `/api/v1/platform/tenants/${tenant.id}/labels`;
      await req('PUT', labelsUrl, admin.cookie, {
        expectedVersion: 0,
        labels: { orders: { nav: 'First' } },
      });
      const staleLabels = await req('PUT', labelsUrl, admin.cookie, {
        expectedVersion: 0,
        labels: { orders: { nav: 'Second' } },
      });
      expect(staleLabels.status).toBe(409);
      expect((await staleLabels.json()) as { error: { code: string } }).toMatchObject({
        error: { code: 'CONFIG_VERSION_CONFLICT' },
      });
    });

    it('refuses customer config without office_config, without module enabled, without permission, and cross-tenant', async () => {
      const {
        tenant: t1,
        office: o1,
        owner: owner1,
        member: member1,
      } = await seedShop('err-t1', ['products']);
      const { tenant: t2, office: o2, owner: owner2 } = await seedShop('err-t2');

      // Missing office_config on t1/o1
      const noOfficeConfig = await req(
        'GET',
        `/api/v1/tenants/${t1.id}/offices/${o1.id}/modules/products/config`,
        owner1.cookie,
      );
      expect(noOfficeConfig.status).toBe(403);
      expect((await noOfficeConfig.json()) as { error: { code: string } }).toMatchObject({
        error: { code: 'MODULE_DISABLED' },
      });

      // Missing target module (orders) on t2/o2 when office_config is enabled
      const { officeModuleRepo } = harness.container;
      await officeModuleRepo.grantTenantModules(t1.id, ['office_config'], null);
      await officeModuleRepo.grantOfficeModules(
        { tenantId: t1.id, officeId: o1.id },
        ['office_config'],
        null,
      );
      await officeModuleRepo.enableOfficeModules(
        { tenantId: t1.id, officeId: o1.id },
        ['office_config'],
        null,
      );

      const noOrdersModule = await req(
        'GET',
        `/api/v1/tenants/${t1.id}/offices/${o1.id}/modules/orders/config`,
        owner1.cookie,
      );
      expect(noOrdersModule.status).toBe(403);
      expect((await noOrdersModule.json()) as { error: { code: string } }).toMatchObject({
        error: { code: 'MODULE_DISABLED' },
      });

      // Member without office.settings.update
      const noPerm = await req(
        'GET',
        `/api/v1/tenants/${t1.id}/offices/${o1.id}/modules/products/config`,
        member1.cookie,
      );
      expect(noPerm.status).toBe(403);

      // Cross-tenant config and effective labels
      const crossTenantCfg = await req(
        'GET',
        `/api/v1/tenants/${t2.id}/offices/${o2.id}/modules/orders/config`,
        owner1.cookie,
      );
      expect(crossTenantCfg.status).toBe(403);

      const crossTenantLabels = await req(
        'GET',
        `/api/v1/tenants/${t2.id}/offices/${o2.id}/labels`,
        owner1.cookie,
      );
      expect(crossTenantLabels.status).toBe(403);

      // Unknown config key rejected (422)
      const invalidKey = await req(
        'PUT',
        `/api/v1/tenants/${t2.id}/offices/${o2.id}/modules/orders/config`,
        owner2.cookie,
        { expectedVersion: 0, config: { unknownSetting: 123 } },
      );
      expect(invalidKey.status).toBe(422);
    });

    it('enforces platform guards and rejects new reserved keys and dropped requisitions', async () => {
      const admin = await signInUser('admin@qrew.test', 'Platform Admin', true);
      const { tenant, office, owner } = await seedShop('err-plat', ['products']);

      // Non-platform caller cannot access platform endpoints
      expect(
        (await req('GET', `/api/v1/platform/tenants/${tenant.id}/labels`, owner.cookie)).status,
      ).toBe(403);
      expect(
        (
          await req(
            'GET',
            `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/field-definitions`,
            owner.cookie,
          )
        ).status,
      ).toBe(403);

      // Platform config refused when module not granted to office
      const notGranted = await req(
        'GET',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules/orders/config`,
        admin.cookie,
      );
      expect(notGranted.status).toBe(403);
      expect((await notGranted.json()) as { error: { code: string } }).toMatchObject({
        error: { code: 'MODULE_NOT_GRANTED' },
      });

      // Unknown office returns 404 on platform field mirrors
      expect(
        (
          await req(
            'GET',
            `/api/v1/platform/tenants/${tenant.id}/offices/01900000-0000-7000-8000-000000000099/field-definitions`,
            admin.cookie,
          )
        ).status,
      ).toBe(404);

      // Reserved keys and dropped `requisitions` rejected (422) on module grants and config routes
      for (const key of [
        'wallets',
        'delivery',
        'returns',
        'promotions',
        'quotations',
        'requisitions',
      ]) {
        const grantRes = await req(
          'PUT',
          `/api/v1/platform/tenants/${tenant.id}/modules`,
          admin.cookie,
          { granted: [key] },
        );
        expect(grantRes.status).toBe(422);

        const cfgRes = await req(
          'GET',
          `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules/${key}/config`,
          admin.cookie,
        );
        expect(cfgRes.status).toBe(422);
      }
    });
  });
});
