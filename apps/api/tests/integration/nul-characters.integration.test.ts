import { ApiErrorSchema } from '@qrew/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';
const NUL = '\u0000';

describe('NUL characters in requests', () => {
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

  async function request(cookie: string, method: string, path: string, body?: unknown) {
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

  async function expectRejected(res: Response, field: string) {
    const { error } = ApiErrorSchema.parse(await res.json());
    expect({ status: res.status, code: error.code, fields: error.details?.map((d) => d.field) })
      // One entry, naming where the character was.
      .toEqual({ status: 422, code: 'VALIDATION_ERROR', fields: [field] });
  }

  /** A signed-in owner of one office with commerce enabled. */
  async function seedShop() {
    const { authzRepo, tenancyRepo, userDirectory, passwordHasher } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: 'Shop', slug: 'shop' });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'North',
      slug: 'north',
    });
    const email = 'owner@shop.test';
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
    const signIn = await request('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    expect(signIn.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(signIn);
    const cookie = jar.toHeader();
    const base = `/api/v1/tenants/${tenant.id}/offices/${office.id}`;
    for (const moduleKey of [
      'products',
      'inventory',
      'orders',
      'clients',
      'office_config',
    ] as const) {
      await harness.container.officeModuleRepo.enableModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(office.id),
        moduleKey,
        enabledBy: null,
      });
    }
    return { cookie, base, commerce: `${base}/commerce` };
  }

  const variants = [{ sku: 'SKU-1', priceMinor: 100 }];

  // Happy
  it('still accepts ordinary writes and searches', async () => {
    const { cookie, commerce } = await seedShop();
    const created = await request(cookie, 'POST', `${commerce}/products`, {
      name: 'Tea \\u0000 ☕',
      variants,
    });
    expect(created.status).toBe(201);
    expect((await request(cookie, 'GET', `${commerce}/products?search=tea`)).status).toBe(200);
  });

  // Error
  it('rejects a query string', async () => {
    const { cookie, commerce } = await seedShop();
    for (const list of ['products', 'customers']) {
      await expectRejected(
        await request(cookie, 'GET', `${commerce}/${list}?search=%00`),
        'search',
      );
    }
  });

  it('rejects a request body', async () => {
    const { cookie, commerce } = await seedShop();
    await expectRejected(
      await request(cookie, 'POST', `${commerce}/products`, { name: `Tea${NUL}`, variants }),
      'name',
    );
    await expectRejected(
      await request(cookie, 'POST', `${commerce}/customers`, { name: `Rahim${NUL}` }),
      'name',
    );
  });

  it('rejects a custom field value', async () => {
    const { cookie, base, commerce } = await seedShop();
    const definition = await request(cookie, 'POST', `${base}/field-definitions`, {
      entity: 'customer',
      key: 'note',
      label: 'Note',
      type: 'text',
    });
    expect(definition.status).toBe(201);
    await expectRejected(
      await request(cookie, 'POST', `${commerce}/customers`, {
        name: 'Rahim',
        fields: { note: `a${NUL}b` },
      }),
      'fields.note',
    );
  });

  it('rejects a Better Auth request body', async () => {
    await expectRejected(
      await request('', 'POST', '/api/auth/reset-password', {
        token: `token${NUL}`,
        newPassword: PASSWORD,
      }),
      'token',
    );
  });
});
