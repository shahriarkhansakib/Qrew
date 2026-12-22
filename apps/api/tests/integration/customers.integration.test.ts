import { ApiErrorSchema, CustomerDetailDtoSchema, CustomerListDtoSchema } from '@qrew/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const RAHIM = { name: 'Rahim Uddin', phone: '01711-000001', email: 'rahim@example.com' };

describe('Customers', () => {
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
      for (const moduleKey of ['products', 'clients', 'office_config'] as const) {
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

  async function createCustomer(cookie: string, shop: string, body: unknown = RAHIM) {
    const res = await request(cookie, 'POST', `${shop}/customers`, body);
    expect(res.status).toBe(201);
    return CustomerDetailDtoSchema.parse(await res.json());
  }

  async function listNames(cookie: string, shop: string, query = '') {
    const res = await request(cookie, 'GET', `${shop}/customers${query}`);
    expect(res.status).toBe(200);
    return CustomerListDtoSchema.parse(await res.json()).items.map((customer) => customer.name);
  }

  async function auditLogs(tenantId: string) {
    const logs = await harness.container.authzRepo.listAuditLogs({
      tenantId: asTenantId(tenantId),
    });
    return logs.filter((log) => log.action.startsWith('office.client.'));
  }

  describe('happy paths', () => {
    it('creates, searches by phone, updates a custom field and archives', async () => {
      const { cookie, shop, office, north, tenant } = await seedShop('acme');
      const field = await request(cookie, 'POST', `${office(north.id)}/field-definitions`, {
        entity: 'customer',
        key: 'area',
        label: 'Area',
        type: 'text',
      });
      expect(field.status).toBe(201);

      const created = await createCustomer(cookie, shop, {
        ...RAHIM,
        fields: { area: 'Mirpur' },
      });
      expect(created).toMatchObject({
        phone: '01711000001',
        fields: { area: 'Mirpur' },
        status: 'active',
        orderCount: 0,
        totalSpentMinor: 0,
      });
      expect(await listNames(cookie, shop, '?search=01711-000')).toEqual(['Rahim Uddin']);

      const res = await request(cookie, 'PATCH', `${shop}/customers/${created.id}`, {
        fields: { area: 'Uttara' },
      });
      expect(res.status).toBe(200);
      expect(CustomerDetailDtoSchema.parse(await res.json()).fields).toEqual({ area: 'Uttara' });

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const archived = await request(cookie, 'POST', `${shop}/customers/${created.id}/archive`);
        expect(archived.status).toBe(200);
        expect(CustomerDetailDtoSchema.parse(await archived.json()).status).toBe('archived');
      }
      expect(await listNames(cookie, shop)).toEqual([]);
      expect(await listNames(cookie, shop, '?status=archived')).toEqual(['Rahim Uddin']);
      const read = await request(cookie, 'GET', `${shop}/customers/${created.id}`);
      expect(read.status).toBe(200);

      const logs = await auditLogs(tenant.id);
      expect(logs.map((log) => log.action).sort()).toEqual([
        'office.client.archived',
        'office.client.created',
        'office.client.updated',
      ]);
      // No personal data in the audit trail.
      expect(JSON.stringify(logs)).not.toContain('01711000001');
      expect(JSON.stringify(logs)).not.toContain('Rahim');
    });

    it('lets a tenant member of the office read but not write', async () => {
      const seeded = await seedShop('acme');
      const { cookie, shop } = seeded;
      const created = await createCustomer(cookie, shop);
      const readerRole = await harness.container.authzRepo.insertCustomRole({
        tenantId: asTenantId(seeded.tenant.id),
        officeId: asOfficeId(seeded.north.id),
        scopeType: 'office',
        key: 'client-reader',
        name: 'Client Reader',
        permissions: ['office.client.read'],
      });
      const member = await seedMember(seeded, 'clerk', readerRole.id);

      expect(await listNames(member, shop)).toEqual(['Rahim Uddin']);
      for (const [method, path, body] of [
        ['POST', '', { name: 'X' }],
        ['PATCH', `/${created.id}`, { name: 'X' }],
        ['POST', `/${created.id}/archive`, undefined],
      ] as const) {
        const res = await request(member, method, `${shop}/customers${path}`, body);
        await expectError(res, 403, 'FORBIDDEN');
      }
    });

    it('gates /customers on clients even when products is disabled', async () => {
      const { cookie, shop, office, north } = await seedShop('acme');
      const off = await request(cookie, 'DELETE', `${office(north.id)}/modules/products`);
      expect(off.status).toBe(200);

      const created = await createCustomer(cookie, shop);
      expect(await listNames(cookie, shop)).toEqual(['Rahim Uddin']);
      expect((await request(cookie, 'GET', `${shop}/customers/${created.id}`)).status).toBe(200);
      expect(
        (await request(cookie, 'PATCH', `${shop}/customers/${created.id}`, { name: 'Rahim K.' }))
          .status,
      ).toBe(200);
      expect(
        (await request(cookie, 'POST', `${shop}/customers/${created.id}/archive`)).status,
      ).toBe(200);
    });
  });

  describe('edge cases', () => {
    it('accepts several customers without a phone and keeps a leading plus', async () => {
      const { cookie, shop } = await seedShop('acme');
      await createCustomer(cookie, shop, { name: 'Walk-in A' });
      const second = await createCustomer(cookie, shop, { name: 'Walk-in B' });
      expect(second).toMatchObject({ phone: null, email: null });

      const intl = await createCustomer(cookie, shop, {
        name: 'Karim',
        phone: ' +880 (1711) 000.002 ',
      });
      expect(intl.phone).toBe('+8801711000002');
      expect(await listNames(cookie, shop, '?search=%2B880')).toEqual(['Karim']);
    });

    it('searches name and email literally and paginates', async () => {
      const { cookie, shop } = await seedShop('acme');
      await createCustomer(cookie, shop);
      await createCustomer(cookie, shop, { name: '100% Traders' });

      expect(await listNames(cookie, shop, '?search=rahim%40')).toEqual(['Rahim Uddin']);
      expect(await listNames(cookie, shop, '?search=%25')).toEqual(['100% Traders']);
      expect(await listNames(cookie, shop, '?search=_')).toEqual([]);
      expect(await listNames(cookie, shop, '?pageSize=1&page=2')).toEqual(['Rahim Uddin']);
    });

    it('frees the phone on archive and clears it with null', async () => {
      const { cookie, shop } = await seedShop('acme');
      const first = await createCustomer(cookie, shop);
      await request(cookie, 'POST', `${shop}/customers/${first.id}/archive`);
      const second = await createCustomer(cookie, shop);

      const res = await request(cookie, 'PATCH', `${shop}/customers/${second.id}`, {
        phone: null,
      });
      expect(res.status).toBe(200);
      expect(CustomerDetailDtoSchema.parse(await res.json()).phone).toBeNull();
    });

    it('restores /customers access with existing records when clients is re-enabled', async () => {
      const { cookie, shop, office, north } = await seedShop('acme');
      const created = await createCustomer(cookie, shop);

      expect((await request(cookie, 'DELETE', `${office(north.id)}/modules/clients`)).status).toBe(
        200,
      );
      await expectError(
        await request(cookie, 'GET', `${shop}/customers`),
        403,
        'MODULE_NOT_ENABLED',
      );

      expect((await request(cookie, 'PUT', `${office(north.id)}/modules/clients`)).status).toBe(
        200,
      );
      expect(await listNames(cookie, shop)).toEqual(['Rahim Uddin']);
      const read = await request(cookie, 'GET', `${shop}/customers/${created.id}`);
      expect(read.status).toBe(200);
    });
  });

  describe('error cases', () => {
    it('answers 409 CUSTOMER_PHONE_TAKEN on create and update, per office', async () => {
      const { cookie, shop, otherShop, tenant } = await seedShop('acme');
      await createCustomer(cookie, shop);
      await createCustomer(cookie, otherShop);
      const other = await createCustomer(cookie, shop, { name: 'Other' });
      const before = (await auditLogs(tenant.id)).length;

      const error = await expectError(
        await request(cookie, 'POST', `${shop}/customers`, {
          name: 'Copy',
          phone: '01711 000001',
        }),
        409,
        'CUSTOMER_PHONE_TAKEN',
      );
      expect(error.details?.[0]?.field).toBe('phone');
      await expectError(
        await request(cookie, 'PATCH', `${shop}/customers/${other.id}`, { phone: RAHIM.phone }),
        409,
        'CUSTOMER_PHONE_TAKEN',
      );
      expect(await auditLogs(tenant.id)).toHaveLength(before);
    });

    it('lets only one of two racing creates take a phone', async () => {
      const { cookie, shop } = await seedShop('acme');

      const results = await Promise.all(
        ['A', 'B'].map((name) =>
          request(cookie, 'POST', `${shop}/customers`, { name, phone: '01711000009' }),
        ),
      );

      expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    });

    it('answers 422 for unknown fields and bad input, and 409 for archived records', async () => {
      const { cookie, shop } = await seedShop('acme');
      const unknown = await expectError(
        await request(cookie, 'POST', `${shop}/customers`, {
          name: 'X',
          fields: { nope: 'y' },
        }),
        422,
        'VALIDATION_ERROR',
      );
      expect(unknown.details?.[0]?.field).toBe('fields.nope');

      for (const body of [
        { name: ' ' },
        { name: 'X', phone: 'abc' },
        { name: 'X', phone: '' },
        { name: 'X', email: 'nope' },
      ]) {
        const res = await request(cookie, 'POST', `${shop}/customers`, body);
        await expectError(res, 422, 'VALIDATION_ERROR');
      }

      const created = await createCustomer(cookie, shop);
      await request(cookie, 'POST', `${shop}/customers/${created.id}/archive`);
      await expectError(
        await request(cookie, 'PATCH', `${shop}/customers/${created.id}`, { name: 'Y' }),
        409,
        'RECORD_ARCHIVED',
      );
    });

    it('isolates offices and tenants and requires the module', async () => {
      const acme = await seedShop('acme');
      const globex = await seedShop('globex');
      const created = await createCustomer(acme.cookie, acme.shop);

      expect(await listNames(acme.cookie, acme.otherShop)).toEqual([]);
      for (const [method, suffix, body] of [
        ['GET', '', undefined],
        ['PATCH', '', { name: 'Stolen' }],
        ['POST', '/archive', undefined],
      ] as const) {
        const path = `${acme.otherShop}/customers/${created.id}${suffix}`;
        const res = await request(acme.cookie, method, path, body);
        await expectError(res, 404, 'CUSTOMER_NOT_FOUND');
      }

      const cross = await request(globex.cookie, 'GET', `${acme.shop}/customers`);
      expect(cross.status).toBe(403);
      // Another tenant's id on the caller's own office path finds nothing.
      for (const [method, suffix, body] of [
        ['GET', '', undefined],
        ['PATCH', '', { name: 'Stolen' }],
        ['POST', '/archive', undefined],
      ] as const) {
        const path = `${globex.shop}/customers/${created.id}${suffix}`;
        const res = await request(globex.cookie, method, path, body);
        await expectError(res, 404, 'CUSTOMER_NOT_FOUND');
      }

      const readerRole = await harness.container.authzRepo.insertCustomRole({
        tenantId: asTenantId(acme.tenant.id),
        officeId: asOfficeId(acme.north.id),
        scopeType: 'office',
        key: 'north-client-reader',
        name: 'North Client Reader',
        permissions: ['office.client.read'],
      });
      const member = await seedMember(acme, 'north-only', readerRole.id);
      expect((await request(member, 'GET', `${acme.otherShop}/customers`)).status).toBe(403);

      const off = await request(
        acme.cookie,
        'DELETE',
        `${acme.office(acme.north.id)}/modules/clients`,
      );
      expect(off.status).toBe(200);
      for (const [method, suffix, body] of [
        ['GET', '', undefined],
        ['GET', `/${created.id}`, undefined],
        ['POST', '', { name: 'Blocked' }],
        ['PATCH', `/${created.id}`, { name: 'Blocked' }],
        ['POST', `/${created.id}/archive`, undefined],
      ] as const) {
        await expectError(
          await request(acme.cookie, method, `${acme.shop}/customers${suffix}`, body),
          403,
          'MODULE_NOT_ENABLED',
        );
      }

      // Permission check runs before module gate: a member without write access still sees FORBIDDEN.
      await expectError(
        await request(member, 'POST', `${acme.shop}/customers`, { name: 'Blocked' }),
        403,
        'FORBIDDEN',
      );
    });
  });
});
