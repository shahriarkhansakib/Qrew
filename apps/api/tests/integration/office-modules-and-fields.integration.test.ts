import {
  ACTIVE_OFFICE_MODULE_KEYS,
  AccessSnapshotDtoSchema,
  ApiErrorSchema,
  FieldDefinitionDtoSchema,
  OfficeModuleDtoSchema,
  OfficeModulesDtoSchema,
  RESERVED_OFFICE_MODULE_KEYS,
} from '@qrew/contracts';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import ecommerceTemplate from '../../src/cli/templates/ecommerce-basic.json' with { type: 'json' };
import { asUserId } from '../../src/modules/authn/index.js';
import {
  type AuthzEnvVariables,
  asOfficeId,
  asTenantId,
  createAuthorizeActorMiddleware,
  PERMISSIONS,
} from '../../src/modules/authz/index.js';
import { createRequireModule, validateCustomFields } from '../../src/modules/commerce/index.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { AppError } from '../../src/shared/errors.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

describe('Office modules and custom field definitions', () => {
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
    expect(res.status).toBe(status);
    const { error } = ApiErrorSchema.parse(await res.json());
    expect(error.code).toBe(code);
    return error;
  }

  async function signIn(email: string): Promise<{ userId: string; cookie: string }> {
    const { userDirectory, passwordHasher } = harness.container;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name: email,
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    const res = await request('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    expect(res.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(res);
    return { userId: user.id, cookie: jar.toHeader() };
  }

  async function seedTenant(slug: string) {
    const { authzRepo, officeModuleRepo, tenancyRepo } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: slug, slug });
    const north = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'North',
      slug: 'north',
    });
    const south = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'South',
      slug: 'south',
    });
    await officeModuleRepo.updateTenantAllowModuleToggle(asTenantId(tenant.id), true);
    await officeModuleRepo.grantTenantModules(
      asTenantId(tenant.id),
      ['products', 'office_config'],
      null,
    );
    for (const officeId of [north.id, south.id]) {
      const scope = { tenantId: asTenantId(tenant.id), officeId: asOfficeId(officeId) };
      await officeModuleRepo.grantOfficeModules(scope, ['products', 'office_config'], null);
      await officeModuleRepo.enableOfficeModules(scope, ['office_config'], null);
    }
    const base = (officeId: string) => `/api/v1/tenants/${tenant.id}/offices/${officeId}`;
    return { roles, tenant, north, south, base };
  }

  async function seedOwner(slug: string) {
    const seeded = await seedTenant(slug);
    const user = await signIn(`owner@${slug}.test`);
    const membership = await harness.container.tenancyRepo.insertMembership({
      tenantId: seeded.tenant.id,
      userId: asUserId(user.userId),
      email: `owner@${slug}.test`,
      name: 'Owner',
      roleId: seeded.roles.tenant_owner,
    });
    for (const officeItem of [seeded.north, seeded.south]) {
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId: seeded.tenant.id,
        officeId: officeItem.id,
        membershipId: membership.id,
        roleId: seeded.roles.office_owner,
      });
    }
    return { ...seeded, cookie: user.cookie, membershipId: membership.id };
  }

  /** A `/t/{slug}` member with an office role in North and no tenant permissions. */
  async function seedOfficeMember(seeded: Awaited<ReturnType<typeof seedTenant>>) {
    const { authzRepo, tenancyRepo } = harness.container;
    const tenantId = seeded.tenant.id;
    const emptyRole = await authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantId),
      officeId: null,
      scopeType: 'tenant',
      key: 'staff',
      name: 'Staff',
      permissions: [],
    });
    const membership = await tenancyRepo.insertMembership({
      tenantId,
      userId: null,
      email: 'staff@qrew.test',
      name: 'Staff',
      roleId: emptyRole.id,
    });
    const officeReaderRole = await authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantId),
      officeId: asOfficeId(seeded.north.id),
      scopeType: 'office',
      key: 'office-field-reader',
      name: 'Office Field Reader',
      permissions: ['office.profile.read', 'office.custom_field.read'],
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId,
      officeId: seeded.north.id,
      membershipId: membership.id,
      roleId: officeReaderRole.id,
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

  /** A member holding one onboarding template role in North, exactly as onboarding grants it. */
  async function seedTemplateStaff(
    seeded: Awaited<ReturnType<typeof seedTenant>>,
    roleKey: 'order-staff' | 'inventory-staff',
  ) {
    const role = ecommerceTemplate.roles.find((candidate) => candidate.key === roleKey);
    if (!role) throw new Error(`the template has no ${roleKey} role`);
    return seedStaff(seeded, roleKey, role.permissions);
  }

  async function seedStaff(
    seeded: Awaited<ReturnType<typeof seedTenant>>,
    key: string,
    permissions: readonly string[],
  ) {
    const { authzRepo, tenancyRepo } = harness.container;
    const tenantId = seeded.tenant.id;
    const role = (scopeType: 'tenant' | 'office', roleKey: string, granted: readonly string[]) =>
      authzRepo.insertCustomRole({
        tenantId: asTenantId(tenantId),
        officeId: null,
        scopeType,
        key: roleKey,
        name: roleKey,
        permissions: [...granted],
      });
    const membership = await tenancyRepo.insertMembership({
      tenantId,
      userId: null,
      email: `${key}@qrew.test`,
      name: key,
      roleId: (await role('tenant', `${key}-base`, [])).id,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId,
      officeId: seeded.north.id,
      membershipId: membership.id,
      roleId: (await role('office', key, permissions)).id,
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

  /** One field per entity in North. */
  async function seedFieldPerEntity(slug: string) {
    const seeded = await seedOwner(slug);
    const north = seeded.base(seeded.north.id);
    const product = await createField(seeded.cookie, north, {});
    await createField(seeded.cookie, north, { entity: 'variant', key: 'finish' });
    await createField(seeded.cookie, north, { entity: 'customer', key: 'district' });
    return { ...seeded, shop: north, productFieldId: product.id };
  }

  const entitiesOf = (fields: readonly { entity: string }[]) =>
    fields.map((field) => field.entity).sort();

  async function createField(cookie: string, base: string, body: Record<string, unknown>) {
    const res = await request(cookie, 'POST', `${base}/field-definitions`, {
      entity: 'product',
      key: 'colour',
      label: 'Colour',
      type: 'select',
      options: ['red', 'blue'],
      ...body,
    });
    expect(res.status).toBe(201);
    return FieldDefinitionDtoSchema.parse(await res.json());
  }

  async function listFields(cookie: string, base: string, query = '') {
    const res = await request(cookie, 'GET', `${base}/field-definitions${query}`);
    expect(res.status).toBe(200);
    return FieldDefinitionDtoSchema.array().parse(await res.json());
  }

  async function getModules(cookie: string, base: string) {
    const res = await request(cookie, 'GET', `${base}/modules`);
    expect(res.status).toBe(200);
    return OfficeModulesDtoSchema.parse(await res.json());
  }

  /** The modules switched on for the office. */
  async function listModules(cookie: string, base: string) {
    return (await getModules(cookie, base)).modules.filter((state) => state.enabled);
  }

  async function auditActions(tenantId: string): Promise<string[]> {
    const logs = await harness.container.authzRepo.listAuditLogs({
      tenantId: asTenantId(tenantId),
    });
    return logs.map((log) => log.action).sort();
  }

  /** No commerce route exists yet (#13), so the middleware is exercised on a probe route. */
  function commerceProbe(tenantId: string, officeId: string) {
    const { authorizationEngine, actorSessionResolver, officeModuleRepo } = harness.container;
    const probe = new Hono<{ Variables: AuthzEnvVariables }>();
    probe.onError((err, c) => {
      if (!(err instanceof AppError)) throw err;
      return c.json(
        { error: { code: err.code, message: err.message, requestId: 'probe' } },
        err.statusCode as 403,
      );
    });
    probe.get(
      '/probe',
      createAuthorizeActorMiddleware(
        authorizationEngine,
        actorSessionResolver,
        () => ({
          kind: 'office',
          tenantId: asTenantId(tenantId),
          officeId: asOfficeId(officeId),
        }),
        PERMISSIONS.OFFICE_CUSTOM_FIELD_READ,
      ),
      createRequireModule(officeModuleRepo)('products'),
      (c) => c.text('ok'),
    );
    return (cookie: string) => probe.request('/probe', { headers: { cookie } });
  }

  describe('happy paths', () => {
    it('enables and disables commerce, gating routes and the access snapshot', async () => {
      const { cookie, base, north, south, tenant, membershipId } = await seedOwner('acme');
      const probe = commerceProbe(tenant.id, north.id);
      await expectError(await probe(cookie), 403, 'MODULE_NOT_ENABLED');

      const enabled = await request(cookie, 'PUT', `${base(north.id)}/modules/products`);
      expect(enabled.status).toBe(200);
      expect(OfficeModuleDtoSchema.parse(await enabled.json())).toMatchObject({
        moduleKey: 'products',
        enabledBy: membershipId,
      });
      expect(await listModules(cookie, base(north.id))).toHaveLength(2);
      expect(await listModules(cookie, base(south.id))).toHaveLength(1);
      expect((await probe(cookie)).status).toBe(200);

      const snapshot = AccessSnapshotDtoSchema.parse(
        await (await request(cookie, 'GET', '/api/v1/me/access')).json(),
      );
      expect(Object.fromEntries(snapshot.entitlements.map((e) => [e.officeId, e.modules]))).toEqual(
        { [north.id]: ['office_config', 'products'], [south.id]: ['office_config'] },
      );

      const disabled = await request(cookie, 'DELETE', `${base(north.id)}/modules/products`);
      expect(disabled.status).toBe(200);
      expect((await listModules(cookie, base(north.id))).map((m) => m.moduleKey)).toEqual([
        'office_config',
      ]);
      await expectError(await probe(cookie), 403, 'MODULE_NOT_ENABLED');
    });

    it('reports a granted and enabled module with who enabled it and when', async () => {
      const { cookie, base, north, membershipId } = await seedOwner('acme');
      await request(cookie, 'PUT', `${base(north.id)}/modules/products`);

      const { allowModuleToggle, modules } = await getModules(cookie, base(north.id));
      expect(allowModuleToggle).toBe(true);
      expect(modules.map((state) => state.moduleKey)).toEqual([...ACTIVE_OFFICE_MODULE_KEYS]);
      const products = modules.find((state) => state.moduleKey === 'products');
      expect(products).toMatchObject({ granted: true, enabled: true, enabledBy: membershipId });
      expect(Number.isNaN(Date.parse(products?.enabledAt ?? ''))).toBe(false);
    });

    it('reports a granted module that is switched off', async () => {
      const { cookie, base, north } = await seedOwner('acme');

      const { modules } = await getModules(cookie, base(north.id));
      expect(modules.find((state) => state.moduleKey === 'products')).toEqual({
        moduleKey: 'products',
        granted: true,
        enabled: false,
        enabledAt: null,
        enabledBy: null,
      });
    });

    it('reports a module the platform did not grant, and keeps reserved keys out', async () => {
      const { cookie, base, north } = await seedOwner('acme');

      const { modules } = await getModules(cookie, base(north.id));
      expect(modules).toHaveLength(ACTIVE_OFFICE_MODULE_KEYS.length);
      expect(modules.find((state) => state.moduleKey === 'orders')).toEqual({
        moduleKey: 'orders',
        granted: false,
        enabled: false,
        enabledAt: null,
        enabledBy: null,
      });
      for (const reserved of RESERVED_OFFICE_MODULE_KEYS) {
        expect(modules.some((state) => state.moduleKey === (reserved as string))).toBe(false);
      }
    });

    it('creates, filters, updates and validates against field definitions', async () => {
      const { cookie, base, north, tenant } = await seedOwner('acme');
      const colour = await createField(cookie, base(north.id), { sortOrder: 2 });
      await createField(cookie, base(north.id), {
        entity: 'customer',
        key: 'district',
        label: 'District',
        type: 'text',
        options: undefined,
      });

      expect(await listFields(cookie, base(north.id))).toHaveLength(2);
      expect(await listFields(cookie, base(north.id), '?entity=product')).toEqual([colour]);

      const patched = await request(
        cookie,
        'PATCH',
        `${base(north.id)}/field-definitions/${colour.id}`,
        { label: 'Shade', required: true, options: ['red', 'green'] },
      );
      expect(patched.status).toBe(200);
      expect(FieldDefinitionDtoSchema.parse(await patched.json())).toMatchObject({
        label: 'Shade',
        required: true,
        options: ['red', 'green'],
        type: 'select',
        sortOrder: 2,
      });

      const definitions = await harness.container.listFieldDefinitions.execute({
        decision: await harness.container.authorizationEngine.authorize({
          actor: await harness.container.actorSessionResolver.requireActorForTenant(
            new Headers({ cookie }),
            asTenantId(tenant.id),
          ),
          scope: {
            kind: 'office',
            tenantId: asTenantId(tenant.id),
            officeId: asOfficeId(north.id),
          },
          permission: PERMISSIONS.OFFICE_CUSTOM_FIELD_READ,
        }),
      });
      expect(
        validateCustomFields('product', { colour: 'green' }, definitions, { partial: false }),
      ).toEqual({ colour: 'green' });
    });

    it('lets order and inventory staff read the fields of the records they work with', async () => {
      const seeded = await seedFieldPerEntity('staffread');
      const orders = await seedTemplateStaff(seeded, 'order-staff');
      const stock = await seedTemplateStaff(seeded, 'inventory-staff');

      expect(entitiesOf(await listFields(orders, seeded.shop, '?entity=product'))).toEqual([
        'product',
      ]);
      expect(entitiesOf(await listFields(orders, seeded.shop, '?entity=customer'))).toEqual([
        'customer',
      ]);
      expect(entitiesOf(await listFields(orders, seeded.shop))).toEqual([
        'customer',
        'product',
        'variant',
      ]);
      expect(entitiesOf(await listFields(stock, seeded.shop, '?entity=product'))).toEqual([
        'product',
      ]);
    });

    it('lets a custom_field.read holder list every entity without any record read key', async () => {
      const seeded = await seedFieldPerEntity('fieldread');
      const reader = await seedStaff(seeded, 'form-reader', [PERMISSIONS.OFFICE_CUSTOM_FIELD_READ]);

      expect(entitiesOf(await listFields(reader, seeded.shop))).toEqual([
        'customer',
        'product',
        'variant',
      ]);
    });
  });

  describe('edge cases', () => {
    it('hides a retired field and lets its key be used again in a new row', async () => {
      const { cookie, base, north } = await seedOwner('acme');
      const first = await createField(cookie, base(north.id), {});
      const retirePath = `${base(north.id)}/field-definitions/${first.id}/retire`;

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const retired = await request(cookie, 'POST', retirePath);
        expect(retired.status).toBe(200);
        expect(FieldDefinitionDtoSchema.parse(await retired.json()).retiredAt).not.toBeNull();
      }
      expect(await listFields(cookie, base(north.id))).toEqual([]);

      const second = await createField(cookie, base(north.id), {});
      expect(second.id).not.toBe(first.id);
      await expectError(
        await request(cookie, 'PATCH', `${base(north.id)}/field-definitions/${first.id}`, {
          label: 'Old',
        }),
        409,
        'FIELD_RETIRED',
      );
    });

    it('reports allowModuleToggle false for a tenant that may not toggle', async () => {
      const { cookie, base, north, tenant } = await seedOwner('acme');
      await request(cookie, 'PUT', `${base(north.id)}/modules/products`);
      await harness.container.officeModuleRepo.updateTenantAllowModuleToggle(
        asTenantId(tenant.id),
        false,
      );

      const { allowModuleToggle, modules } = await getModules(cookie, base(north.id));
      expect(allowModuleToggle).toBe(false);
      expect(modules.find((state) => state.moduleKey === 'products')).toMatchObject({
        granted: true,
        enabled: true,
      });
      await expectError(
        await request(cookie, 'DELETE', `${base(north.id)}/modules/products`),
        403,
        'MODULE_TOGGLE_DISABLED',
      );
    });

    it('scopes the state to the requested office', async () => {
      const { cookie, base, north, south, tenant } = await seedOwner('acme');
      await harness.container.officeModuleRepo.revokeOfficeModules(
        { tenantId: asTenantId(tenant.id), officeId: asOfficeId(south.id) },
        ['products'],
      );
      await request(cookie, 'PUT', `${base(north.id)}/modules/products`);

      const northProducts = (await getModules(cookie, base(north.id))).modules.find(
        (state) => state.moduleKey === 'products',
      );
      const southProducts = (await getModules(cookie, base(south.id))).modules.find(
        (state) => state.moduleKey === 'products',
      );
      expect(northProducts).toMatchObject({ granted: true, enabled: true });
      expect(southProducts).toMatchObject({ granted: false, enabled: false });
    });

    it('treats repeated enable and disable as no-ops with one audit event each', async () => {
      const { cookie, base, north, tenant } = await seedOwner('acme');
      const path = `${base(north.id)}/modules/products`;

      for (const method of ['PUT', 'PUT', 'DELETE', 'DELETE'] as const) {
        expect((await request(cookie, method, path)).status).toBe(200);
      }

      expect(await auditActions(tenant.id)).toEqual([
        'office.module.disabled',
        'office.module.enabled',
      ]);
    });

    it('writes one audit event per field change, also when retired twice', async () => {
      const { cookie, base, north, tenant } = await seedOwner('acme');
      const field = await createField(cookie, base(north.id), {});
      const path = `${base(north.id)}/field-definitions/${field.id}`;

      expect((await request(cookie, 'PATCH', path, { label: 'Shade' })).status).toBe(200);
      expect((await request(cookie, 'POST', `${path}/retire`)).status).toBe(200);
      expect((await request(cookie, 'POST', `${path}/retire`)).status).toBe(200);

      expect(await auditActions(tenant.id)).toEqual([
        'office.custom_field.created',
        'office.custom_field.retired',
        'office.custom_field.updated',
      ]);
    });

    it('records a tenant-portal member by membership id when they make changes', async () => {
      const { tenant, north, base, roles } = await seedTenant('acme');
      const { tenancyRepo, authzRepo } = harness.container;
      const membership = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: 'admin@acme.test',
        name: 'Portal Admin',
        roleId: roles.tenant_owner,
      });
      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: north.id,
        membershipId: membership.id,
        roleId: roles.office_owner,
      });
      await tenancyRepo.insertMemberSession({
        tenantId: tenant.id,
        membershipId: membership.id,
        tokenHash: hashMemberToken('portal-admin'),
        expiresAt: new Date(Date.now() + 60_000),
      });
      const cookie = 'qrew_member_session=portal-admin';

      const enabled = await request(cookie, 'PUT', `${base(north.id)}/modules/products`);
      expect(enabled.status).toBe(200);
      expect(OfficeModuleDtoSchema.parse(await enabled.json()).enabledBy).toBe(membership.id);
      await createField(cookie, base(north.id), {});

      const logs = await authzRepo.listAuditLogs({ tenantId: asTenantId(tenant.id) });
      expect(logs).toHaveLength(2);
      for (const log of logs) {
        expect(log.actorUserId).toBeNull();
        expect(log.metadata.actorMembershipId).toBe(membership.id);
      }
    });

    it('lets concurrent writes of the same row succeed only once', async () => {
      const { cookie, base, north, tenant } = await seedOwner('acme');
      const create = () =>
        request(cookie, 'POST', `${base(north.id)}/field-definitions`, {
          entity: 'product',
          key: 'size',
          label: 'Size',
          type: 'text',
        });
      const enable = () => request(cookie, 'PUT', `${base(north.id)}/modules/products`);

      const created = await Promise.all([create(), create()]);
      expect(created.map((res) => res.status).sort()).toEqual([201, 409]);
      const enabled = await Promise.all([enable(), enable()]);
      expect(enabled.map((res) => res.status)).toEqual([200, 200]);

      expect(await auditActions(tenant.id)).toEqual([
        'office.custom_field.created',
        'office.module.enabled',
      ]);
    });

    it('lets an office member on a tenant portal read definitions but not change them', async () => {
      const seeded = await seedOwner('acme');
      const north = seeded.base(seeded.north.id);
      await createField(seeded.cookie, north, {});
      const member = await seedOfficeMember(seeded);

      expect(await listFields(member, north)).toHaveLength(1);
      await expectError(
        await request(member, 'POST', `${north}/field-definitions`, {
          entity: 'product',
          key: 'size',
          label: 'Size',
          type: 'text',
        }),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await request(member, 'PUT', `${north}/modules/products`),
        403,
        'FORBIDDEN',
      );
      await expectError(await request(member, 'GET', `${north}/modules`), 403, 'FORBIDDEN');
      await expectError(
        await request(member, 'GET', `${seeded.base(seeded.south.id)}/field-definitions`),
        403,
        'FORBIDDEN',
      );
    });

    it('opens only the entities whose records the actor may read', async () => {
      const seeded = await seedFieldPerEntity('partial');
      const stock = await seedTemplateStaff(seeded, 'inventory-staff');
      const customers = await seedStaff(seeded, 'crm', [PERMISSIONS.OFFICE_CLIENT_READ]);

      expect(entitiesOf(await listFields(stock, seeded.shop))).toEqual(['product', 'variant']);
      expect(entitiesOf(await listFields(customers, seeded.shop))).toEqual(['customer']);
      for (const [cookie, entity] of [
        [stock, 'customer'],
        [customers, 'product'],
        [customers, 'variant'],
      ] as const) {
        await expectError(
          await request(cookie, 'GET', `${seeded.shop}/field-definitions?entity=${entity}`),
          403,
          'FORBIDDEN',
        );
      }
    });

    it('keeps product and variant read access apart', async () => {
      const seeded = await seedFieldPerEntity('apart');
      for (const [own, other, permission] of [
        ['product', 'variant', PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ],
        ['variant', 'product', PERMISSIONS.OFFICE_COMMERCE_VARIANT_READ],
      ] as const) {
        const reader = await seedStaff(seeded, `${own}-only`, [permission]);

        expect(entitiesOf(await listFields(reader, seeded.shop))).toEqual([own]);
        await expectError(
          await request(reader, 'GET', `${seeded.shop}/field-definitions?entity=${other}`),
          403,
          'FORBIDDEN',
        );
      }
    });
  });

  describe('error cases', () => {
    it("answers 403 for another tenant's office modules", async () => {
      const acme = await seedOwner('acme');
      const rival = await seedOwner('rival');

      for (const path of [acme.base(acme.north.id), rival.base(acme.north.id)]) {
        const res = await request(rival.cookie, 'GET', `${path}/modules`);
        await expectError(res.clone(), 403, 'FORBIDDEN');
        expect(await res.text()).not.toContain('moduleKey');
      }
      expect((await getModules(acme.cookie, acme.base(acme.north.id))).modules).toHaveLength(
        ACTIVE_OFFICE_MODULE_KEYS.length,
      );
    });

    it('answers 409 for a duplicate active key, per office and entity', async () => {
      const { cookie, base, north, south } = await seedOwner('acme');
      await createField(cookie, base(north.id), {});

      await expectError(
        await request(cookie, 'POST', `${base(north.id)}/field-definitions`, {
          entity: 'product',
          key: 'colour',
          label: 'Again',
          type: 'text',
        }),
        409,
        'FIELD_KEY_TAKEN',
      );
      await createField(cookie, base(north.id), { entity: 'variant' });
      await createField(cookie, base(south.id), {});
    });

    it('answers 422 for immutable properties and bad definitions', async () => {
      const { cookie, base, north } = await seedOwner('acme');
      const colour = await createField(cookie, base(north.id), {});
      const patchPath = `${base(north.id)}/field-definitions/${colour.id}`;

      for (const body of [{ type: 'text' }, { key: 'other' }, {}, { options: [] }]) {
        await expectError(await request(cookie, 'PATCH', patchPath, body), 422, 'VALIDATION_ERROR');
      }
      for (const body of [
        { key: 'Bad Key' },
        { key: 'a', options: undefined },
        { key: 'b', type: 'text' },
        { key: 'c', options: ['x', 'x'] },
      ]) {
        await expectError(
          await request(cookie, 'POST', `${base(north.id)}/field-definitions`, {
            entity: 'product',
            label: 'L',
            type: 'select',
            options: ['x'],
            ...body,
          }),
          422,
          'VALIDATION_ERROR',
        );
      }
      await expectError(
        await request(cookie, 'PUT', `${base(north.id)}/modules/payroll`),
        422,
        'VALIDATION_ERROR',
      );
    });

    it("answers 404 for another office's definition and 403 across tenants", async () => {
      const acme = await seedOwner('acme');
      const rival = await seedOwner('rival');
      const colour = await createField(acme.cookie, acme.base(acme.north.id), {});

      for (const [method, suffix, body] of [
        ['PATCH', '', { label: 'Stolen' }],
        ['POST', '/retire', undefined],
      ] as const) {
        await expectError(
          await request(
            acme.cookie,
            method,
            `${acme.base(acme.south.id)}/field-definitions/${colour.id}${suffix}`,
            body,
          ),
          404,
          'FIELD_NOT_FOUND',
        );
      }

      // Another tenant's owner, both on the real path and with a mismatched office id.
      for (const path of [acme.base(acme.north.id), rival.base(acme.north.id)]) {
        await expectError(
          await request(rival.cookie, 'GET', `${path}/field-definitions`),
          403,
          'FORBIDDEN',
        );
      }
      expect((await listFields(acme.cookie, acme.base(acme.north.id)))[0]?.label).toBe('Colour');
    });

    it('does not let staff who may read fields create, update or retire them', async () => {
      const seeded = await seedFieldPerEntity('readonly');
      const orders = await seedTemplateStaff(seeded, 'order-staff');
      const field = `${seeded.shop}/field-definitions/${seeded.productFieldId}`;

      for (const [method, path, body] of [
        ['POST', `${seeded.shop}/field-definitions`, { entity: 'product', key: 'x', label: 'X' }],
        ['PATCH', field, { label: 'Stolen' }],
        ['POST', `${field}/retire`, undefined],
      ] as const) {
        await expectError(await request(orders, method, path, body), 403, 'FORBIDDEN');
      }
      expect((await listFields(orders, seeded.shop, '?entity=product'))[0]?.label).toBe('Colour');
    });

    it('answers 403 to the field list without any read key or outside the office', async () => {
      const seeded = await seedFieldPerEntity('nokey');
      const nothing = await seedStaff(seeded, 'nothing', [PERMISSIONS.OFFICE_PROFILE_READ]);
      const orders = await seedTemplateStaff(seeded, 'order-staff');

      for (const path of [
        `${seeded.shop}/field-definitions`,
        `${seeded.shop}/field-definitions?entity=product`,
        `${seeded.shop}/field-definitions?entity=nonsense`,
      ]) {
        await expectError(await request(nothing, 'GET', path), 403, 'FORBIDDEN');
      }
      await expectError(
        await request(orders, 'GET', `${seeded.base(seeded.south.id)}/field-definitions`),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await request(orders, 'GET', `${seeded.shop}/field-definitions?entity=nonsense`),
        422,
        'VALIDATION_ERROR',
      );
    });

    it('answers 401 without a session', async () => {
      const { base, north } = await seedTenant('acme');
      await expectError(await request('', 'GET', `${base(north.id)}/modules`), 401, 'UNAUTHORIZED');
      await expectError(
        await request('', 'GET', `${base(north.id)}/field-definitions`),
        401,
        'UNAUTHORIZED',
      );
      await expectError(
        await request('', 'PUT', `${base(north.id)}/modules/products`),
        401,
        'UNAUTHORIZED',
      );
    });
  });
});
