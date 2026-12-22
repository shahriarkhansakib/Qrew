import { ApiErrorSchema, CommerceOfficeSettingsDtoSchema } from '@qrew/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import template from '../../src/cli/templates/ecommerce-basic.json' with { type: 'json' };
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId, type Permission } from '../../src/modules/authz/index.js';
import { officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

describe('Office commerce settings', () => {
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

  async function request(
    cookie: string,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
  ) {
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
  }

  async function expectCurrency(cookie: string, path: string, currency: string) {
    const res = await request(cookie, 'GET', path);
    expect(res.status).toBe(200);
    expect(CommerceOfficeSettingsDtoSchema.parse(await res.json())).toEqual({ currency });
  }

  const settingsPath = (tenantId: string, officeId: string) =>
    `/api/v1/tenants/${tenantId}/offices/${officeId}/commerce/settings`;

  /**
   * A tenant with a signed-in owner and offices North (BDT), South (USD) and Bare (no settings
   * row), commerce enabled in all three.
   */
  async function seedShop(slug: string) {
    const { authzRepo, tenancyRepo, userDirectory, passwordHasher } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: slug, slug });
    const [north, south, bare] = await Promise.all(
      ['north', 'south', 'bare'].map((office) =>
        tenancyRepo.insertOffice({ tenantId: tenant.id, name: office, slug: office }),
      ),
    );
    if (!north || !south || !bare) throw new Error('offices were not seeded');
    await harness.container.db.insert(officeSettings).values([
      { tenantId: tenant.id, officeId: north.id, currency: 'BDT' },
      { tenantId: tenant.id, officeId: south.id, currency: 'USD' },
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
    for (const officeItem of [north, south, bare]) {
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

    for (const { id } of [north, south, bare]) {
      await harness.container.officeModuleRepo.enableModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(id),
        moduleKey: 'products',
        enabledBy: null,
      });
    }
    return { tenant, north, south, bare, cookie };
  }

  /** A `/t/{slug}` member of North whose office role holds only `permissions`. */
  async function seedMember(
    seeded: Awaited<ReturnType<typeof seedShop>>,
    key: string,
    permissions: Permission[],
  ) {
    const { authzRepo, tenancyRepo } = harness.container;
    const tenantId = seeded.tenant.id;
    const role = (scopeType: 'tenant' | 'office', granted: Permission[]) =>
      authzRepo.insertCustomRole({
        tenantId: asTenantId(tenantId),
        officeId: null,
        scopeType,
        key: `${key}-${scopeType}`,
        name: `${key} ${scopeType}`,
        permissions: granted,
      });
    const membership = await tenancyRepo.insertMembership({
      tenantId,
      userId: null,
      email: `${key}@qrew.test`,
      name: key,
      roleId: (await role('tenant', [])).id,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId,
      officeId: seeded.north.id,
      membershipId: membership.id,
      roleId: (await role('office', permissions)).id,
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

  describe('happy paths', () => {
    it('answers the owner with the currency of each office', async () => {
      const s = await seedShop('owner');

      await expectCurrency(s.cookie, settingsPath(s.tenant.id, s.north.id), 'BDT');
      await expectCurrency(s.cookie, settingsPath(s.tenant.id, s.south.id), 'USD');
    });

    it('answers order staff of the office', async () => {
      const s = await seedShop('staff');
      const orderStaff = template.roles.find((role) => role.key === 'order-staff');
      if (!orderStaff) throw new Error('the template has no order-staff role');
      const member = await seedMember(s, orderStaff.key, orderStaff.permissions as Permission[]);

      await expectCurrency(member, settingsPath(s.tenant.id, s.north.id), 'BDT');
    });
  });

  describe('edge cases', () => {
    it('answers 404 for an office without a settings row', async () => {
      const s = await seedShop('bare');

      const res = await request(s.cookie, 'GET', settingsPath(s.tenant.id, s.bare.id));

      await expectError(res, 404, 'OFFICE_SETTINGS_NOT_FOUND');
    });

    it('answers 422 for a malformed office id', async () => {
      const s = await seedShop('malformed');

      const res = await request(s.cookie, 'GET', settingsPath(s.tenant.id, 'nope'));

      expect(res.status).toBe(422);
    });
  });

  describe('error cases', () => {
    it('answers 401 without a session', async () => {
      const s = await seedShop('anonymous');

      const res = await request('', 'GET', settingsPath(s.tenant.id, s.north.id));

      expect(res.status).toBe(401);
    });

    it("refuses another tenant's owner and member", async () => {
      const s = await seedShop('mine');
      const other = await seedShop('theirs');
      const outsider = await seedMember(other, 'outsider', ['office.commerce.product.read']);
      const path = settingsPath(s.tenant.id, s.north.id);

      await expectError(await request(other.cookie, 'GET', path), 403, 'FORBIDDEN');
      await expectError(await request(outsider, 'GET', path), 403, 'FORBIDDEN');
    });

    it('answers 403 for an unknown office or an office of another tenant', async () => {
      const s = await seedShop('here');
      const other = await seedShop('there');

      for (const officeId of ['01900000-0000-7000-8000-000000000000', other.north.id]) {
        const res = await request(s.cookie, 'GET', settingsPath(s.tenant.id, officeId));
        await expectError(res, 403, 'FORBIDDEN');
      }
    });

    it('refuses a role without product read, and another office of the same member', async () => {
      const s = await seedShop('narrow');
      const narrow = await seedMember(s, 'narrow', ['office.commerce.order.read']);
      const reader = await seedMember(s, 'reader', ['office.commerce.product.read']);

      const denied = await request(narrow, 'GET', settingsPath(s.tenant.id, s.north.id));
      await expectError(denied, 403, 'FORBIDDEN');
      const elsewhere = await request(reader, 'GET', settingsPath(s.tenant.id, s.south.id));
      await expectError(elsewhere, 403, 'FORBIDDEN');
    });

    it('answers 403 when the commerce module is not enabled', async () => {
      const s = await seedShop('closed');
      const office = await harness.container.tenancyRepo.insertOffice({
        tenantId: s.tenant.id,
        name: 'closed',
        slug: 'closed-office',
      });
      const roles = await harness.container.authzRepo.ensureSystemRolesSeeded();
      const ownerMembership = await harness.container.tenancyRepo.findMembershipByTenantAndEmail(
        s.tenant.id,
        'owner@closed.test',
      );
      if (ownerMembership) {
        await harness.container.tenancyRepo.insertOfficeAssignment({
          tenantId: s.tenant.id,
          officeId: office.id,
          membershipId: ownerMembership.id,
          roleId: roles.office_owner,
        });
      }

      const res = await request(s.cookie, 'GET', settingsPath(s.tenant.id, office.id));

      await expectError(res, 403, 'MODULE_NOT_ENABLED');
    });
  });
});
