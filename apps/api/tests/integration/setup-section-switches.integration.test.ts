import {
  ApiErrorSchema,
  ClientOfficeConfigSectionsDtoSchema,
  OfficeModuleConfigDtoSchema,
  OfficeModuleSectionSwitchesDtoSchema,
  PaymentMethodDtoSchema,
} from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

describe('Setup section switches ("client can change this", #144)', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness({ enforceSectionSwitches: true });
  }, 60_000);

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness?.close();
  });

  async function request(
    cookie: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH',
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
    return error;
  }

  async function seedShop(
    slug: string,
    options: { readonly officeConfigOff?: boolean; readonly skipAdmin?: boolean } = {},
  ) {
    const { authzRepo, tenancyRepo, userDirectory, passwordHasher, bootstrapSuperAdmin } =
      harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();

    let adminCookie = '';
    if (!options.skipAdmin) {
      // Platform super admin
      const adminEmail = `admin-${slug}@qrew.test`;
      const adminUser = await userDirectory.provisionVerifiedCredentialUser({
        email: adminEmail,
        name: 'Admin',
        passwordHash: await passwordHasher.hash(PASSWORD),
      });
      const adminSignIn = await request('', 'POST', '/api/auth/sign-in/email', {
        email: adminEmail,
        password: PASSWORD,
      });
      expect(adminSignIn.status).toBe(200);
      const adminJar = new TestCookieJar();
      adminJar.ingest(adminSignIn);
      await harness.container.db
        .update(authUsers)
        .set({ twoFactorEnabled: true })
        .where(eq(authUsers.id, adminUser.id));
      await bootstrapSuperAdmin.execute({ email: adminEmail });
      adminCookie = adminJar.toHeader();
    }

    // Tenant + Office + Owner
    const tenant = await tenancyRepo.insertTenant({ name: slug, slug });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'Main',
      slug: 'main',
    });
    await harness.container.db
      .insert(officeSettings)
      .values({ tenantId: tenant.id, officeId: office.id, currency: 'BDT' });

    const ownerEmail = `owner@${slug}.test`;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email: ownerEmail,
      name: 'Owner',
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    const membership = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: asUserId(user.id),
      email: ownerEmail,
      name: 'Owner',
      roleId: roles.tenant_owner,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: tenant.id,
      officeId: office.id,
      membershipId: membership.id,
      roleId: roles.office_owner,
    });

    const ownerSignIn = await request('', 'POST', '/api/auth/sign-in/email', {
      email: ownerEmail,
      password: PASSWORD,
    });
    expect(ownerSignIn.status).toBe(200);
    const ownerJar = new TestCookieJar();
    ownerJar.ingest(ownerSignIn);
    const ownerCookie = ownerJar.toHeader();

    // Grant & enable modules
    const modules = [
      'clients',
      'finances',
      'products',
      'expenses',
      ...(options.officeConfigOff ? [] : (['office_config'] as const)),
    ] as const;
    for (const moduleKey of modules) {
      await harness.container.officeModuleRepo.enableModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(office.id),
        moduleKey,
        enabledBy: null,
      });
    }

    const platformBase = `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}`;
    const officeBase = `/api/v1/tenants/${tenant.id}/offices/${office.id}`;

    return { adminCookie, ownerCookie, platformBase, officeBase, tenant, office };
  }

  describe('happy paths', () => {
    it('allows a client with permission to add a payment method once its section switch is turned on, and exposes open sections', async () => {
      const { adminCookie, ownerCookie, platformBase, officeBase } = await seedShop('happy-sec');

      // Initially all switches are off
      const initialClient = await request(ownerCookie, 'GET', `${officeBase}/config/sections`);
      expect(initialClient.status).toBe(200);
      const parsedInitial = ClientOfficeConfigSectionsDtoSchema.parse(await initialClient.json());
      expect(parsedInitial.officeConfigEnabled).toBe(true);
      const financesEntry = parsedInitial.modules.find((m) => m.moduleKey === 'finances');
      expect(financesEntry?.sections.payment_methods).toBe(false);

      // Platform turns on payment_methods for finances
      const toggleRes = await request(
        adminCookie,
        'PUT',
        `${platformBase}/modules/finances/sections`,
        { expectedVersion: 0, sections: { payment_methods: true } },
      );
      expect(toggleRes.status).toBe(200);
      const toggleDto = OfficeModuleSectionSwitchesDtoSchema.parse(await toggleRes.json());
      expect(toggleDto.sections.payment_methods).toBe(true);
      expect(toggleDto.sections.labels).toBe(false);
      expect(toggleDto.version).toBe(1);

      // Client adds a payment method
      const addRes = await request(ownerCookie, 'POST', `${officeBase}/finances/payment-methods`, {
        name: 'Nagad',
      });
      expect(addRes.status).toBe(201);
      expect(PaymentMethodDtoSchema.parse(await addRes.json()).name).toBe('Nagad');
    });

    it('allows a first save of labels when numbering is sent with its effective default while numbering is locked', async () => {
      const { adminCookie, ownerCookie, platformBase, officeBase } =
        await seedShop('happy-first-save');

      // Open only `labels` on finances (no config row exists yet; `numbering` is locked)
      const openLabels = await request(
        adminCookie,
        'PUT',
        `${platformBase}/modules/finances/sections`,
        { expectedVersion: 0, sections: { labels: true } },
      );
      expect(openLabels.status).toBe(200);

      // First save (expectedVersion: 0) sends labels + default numbering -> succeeds
      const firstSave = await request(ownerCookie, 'PUT', `${officeBase}/modules/finances/config`, {
        expectedVersion: 0,
        config: {
          labels: { nav: 'Collections' },
          numbering: { format: 'MR-{SEQ:4}', resetPeriod: 'never' },
        },
      });
      expect(firstSave.status).toBe(200);
      expect(OfficeModuleConfigDtoSchema.parse(await firstSave.json()).version).toBe(1);
    });
  });

  describe('edge cases', () => {
    it('keeps daily work working when all switches are off, preserves data when turned off, and saves labels when numbering is unchanged', async () => {
      const { adminCookie, ownerCookie, platformBase, officeBase } = await seedShop('edge-sec');

      // Daily work works with all switches off: create client, list payment methods, record payment
      const clientRes = await request(ownerCookie, 'POST', `${officeBase}/commerce/customers`, {
        name: 'Daily Client',
        phone: '01700000002',
      });
      expect(clientRes.status).toBe(201);
      const client = (await clientRes.json()) as { id: string };

      const methodsRes = await request(
        ownerCookie,
        'GET',
        `${officeBase}/finances/payment-methods`,
      );
      expect(methodsRes.status).toBe(200);
      const { items: methods } = (await methodsRes.json()) as { items: Array<{ id: string }> };

      const payRes = await request(
        ownerCookie,
        'POST',
        `${officeBase}/finances/clients/${client.id}/payments`,
        { amountMinor: 10_000, paidOn: '2026-12-22', methodId: methods[0]!.id },
      );
      expect(payRes.status).toBe(201);

      // Setup writes are refused while switches are off
      const lockedMethod = await request(
        ownerCookie,
        'POST',
        `${officeBase}/finances/payment-methods`,
        { name: 'bKash' },
      );
      await expectError(lockedMethod, 403, 'SECTION_LOCKED_PAYMENT_METHODS');

      // Platform sets numbering on finances, and opens only `labels`
      const platCfg = await request(adminCookie, 'PUT', `${platformBase}/modules/finances/config`, {
        expectedVersion: 0,
        config: {
          numbering: { prefix: 'RCP', resetPeriod: 'never' },
        },
      });
      expect(platCfg.status).toBe(200);

      const openLabels = await request(
        adminCookie,
        'PUT',
        `${platformBase}/modules/finances/sections`,
        { expectedVersion: 0, sections: { labels: true, payment_methods: true } },
      );
      expect(openLabels.status).toBe(200);

      // Client saves labels while keeping numbering unchanged -> succeeds
      const saveLabels = await request(
        ownerCookie,
        'PUT',
        `${officeBase}/modules/finances/config`,
        {
          expectedVersion: 1,
          config: {
            labels: { nav: 'Receipts' },
            numbering: { prefix: 'RCP', resetPeriod: 'never' },
          },
        },
      );
      expect(saveLabels.status).toBe(200);
      expect(OfficeModuleConfigDtoSchema.parse(await saveLabels.json()).version).toBe(2);

      // Client adds a payment method, then platform turns payment_methods off -> method remains readable
      const added = await request(ownerCookie, 'POST', `${officeBase}/finances/payment-methods`, {
        name: 'Rocket',
      });
      expect(added.status).toBe(201);

      const closeSwitch = await request(
        adminCookie,
        'PUT',
        `${platformBase}/modules/finances/sections`,
        { expectedVersion: 1, sections: { labels: true, payment_methods: false } },
      );
      expect(closeSwitch.status).toBe(200);

      const afterCloseRead = await request(
        ownerCookie,
        'GET',
        `${officeBase}/finances/payment-methods`,
      );
      expect(afterCloseRead.status).toBe(200);
      const afterList = (await afterCloseRead.json()) as { items: Array<{ name: string }> };
      expect(afterList.items.some((m) => m.name === 'Rocket')).toBe(true);
    });
  });

  describe('error cases', () => {
    it('returns 403 naming the section on locked writes, refuses when office_config is off, and rejects unknown sections', async () => {
      const { adminCookie, ownerCookie, platformBase, officeBase } = await seedShop('err-sec');

      // Locked custom_fields -> 403 SECTION_LOCKED_CUSTOM_FIELDS
      const lockedField = await request(ownerCookie, 'POST', `${officeBase}/field-definitions`, {
        entity: 'product',
        key: 'origin',
        label: 'Origin',
        type: 'text',
      });
      await expectError(lockedField, 403, 'SECTION_LOCKED_CUSTOM_FIELDS');

      // Locked categories -> 403 SECTION_LOCKED_CATEGORIES
      const lockedCat = await request(ownerCookie, 'POST', `${officeBase}/expense-categories`, {
        name: 'Fuel',
        token: 'FUEL',
      });
      await expectError(lockedCat, 403, 'SECTION_LOCKED_CATEGORIES');

      // Unknown section for finances -> 422 VALIDATION_ERROR
      const badSection = await request(
        adminCookie,
        'PUT',
        `${platformBase}/modules/finances/sections`,
        { expectedVersion: 0, sections: { stages: true } },
      );
      await expectError(badSection, 422, 'VALIDATION_ERROR');

      // office_config off refuses even when switch is on
      const noCfg = await seedShop('err-no-cfg', { officeConfigOff: true, skipAdmin: true });
      const openSwitch = await request(
        adminCookie,
        'PUT',
        `${noCfg.platformBase}/modules/finances/sections`,
        { expectedVersion: 0, sections: { payment_methods: true } },
      );
      expect(openSwitch.status).toBe(200);

      const refused = await request(
        noCfg.ownerCookie,
        'POST',
        `${noCfg.officeBase}/finances/payment-methods`,
        { name: 'bKash' },
      );
      await expectError(refused, 403, 'MODULE_DISABLED');
    });
  });
});
