import {
  ApiErrorSchema,
  CommerceOfficeSettingsDtoSchema,
  CURRENCY_MINOR_UNITS,
  DEFAULT_INVOICE_NUMBERING,
  type InvoiceDocument,
} from '@qrew/contracts';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import template from '../../src/cli/templates/ecommerce-basic.json' with { type: 'json' };
import { asUserId } from '../../src/modules/authn/index.js';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { asOfficeId, asTenantId, type Permission } from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
import {
  customers,
  officeSettings,
  orders,
  products,
  productVariants,
} from '../../src/modules/commerce/infrastructure/schema.js';
import {
  ledgerEntries,
  paymentMethods,
  payments,
} from '../../src/modules/finances/infrastructure/schema.js';
import {
  invoices,
  invoiceTemplates,
  invoiceTemplateVersions,
} from '../../src/modules/invoices/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { officeAssignments } from '../../src/modules/tenancy/infrastructure/schema.js';
import {
  expenseCategories,
  expenses,
  requisitions,
  wallets,
  walletTransactions,
} from '../../src/modules/wallets/infrastructure/schema.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

const COL_DESC = '01900000-0000-7000-8000-000000000101';
const COL_AMOUNT = '01900000-0000-7000-8000-000000000102';

const SAMPLE_INVOICE_DOC: InvoiceDocument = {
  header: { cols: 1, rows: 1, cells: [] },
  constants: [],
  columns: [
    {
      id: COL_DESC,
      label: 'Item',
      type: 'text',
      role: 'description',
      align: 'left',
      width: null,
      options: [],
      formula: null,
      totaled: false,
      decimals: null,
    },
    {
      id: COL_AMOUNT,
      label: 'Amount',
      type: 'number',
      role: 'amount',
      align: 'right',
      width: null,
      options: [],
      formula: null,
      totaled: false,
      decimals: null,
    },
  ],
  sections: [
    {
      id: '01900000-0000-7000-8000-000000000201',
      title: 'Services',
      rows: [
        {
          id: '01900000-0000-7000-8000-000000000301',
          origin: 'template',
          locked: false,
          cells: {
            [COL_DESC]: 'Consulting',
            [COL_AMOUNT]: '150',
          },
          formula: null,
        },
      ],
      charges: [],
      baseId: '01900000-0000-7000-8000-000000000401',
      subtotal: { label: 'Subtotal', formula: null },
    },
  ],
  reservedRows: [],
  grandTotal: {
    id: '01900000-0000-7000-8000-000000000501',
    label: 'Total',
    formula: null,
  },
};

describe('Office currency settings', () => {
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
    method: 'GET' | 'POST' | 'PUT' | 'PATCH',
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ) {
    return harness.app.request(path, {
      method,
      headers: {
        cookie,
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...extraHeaders,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function expectError(res: Response, status: number, code: string) {
    const { error } = ApiErrorSchema.parse(await res.json());
    expect({ status: res.status, code: error.code }).toEqual({ status, code });
    return error;
  }

  async function expectCurrency(cookie: string, path: string, currency: string) {
    const res = await request(cookie, 'GET', path);
    expect(res.status).toBe(200);
    expect(CommerceOfficeSettingsDtoSchema.parse(await res.json())).toEqual({
      currency,
      minorUnits: CURRENCY_MINOR_UNITS[currency],
    });
  }

  const settingsPath = (tenantId: string, officeId: string) =>
    `/api/v1/tenants/${tenantId}/offices/${officeId}/commerce/settings`;

  const platformCurrencyPath = (tenantId: string, officeId: string) =>
    `/api/v1/platform/tenants/${tenantId}/offices/${officeId}/currency`;

  async function seedPlatformAdmin(slug = 'admin') {
    const { authzRepo, userDirectory, passwordHasher, bootstrapSuperAdmin, db } = harness.container;
    await authzRepo.ensureSystemRolesSeeded();
    const email = `${slug}@platform.test`;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name: 'Platform Admin',
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    const signIn = await request('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    expect(signIn.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(signIn);
    await db.update(authUsers).set({ twoFactorEnabled: true }).where(eq(authUsers.id, user.id));
    await bootstrapSuperAdmin.execute({ email });
    return jar.toHeader();
  }

  /**
   * A tenant with a signed-in owner and offices North (BDT), South (USD) and Bare (no settings
   * row). `settings` is granted on North and South.
   */
  async function seedShop(slug: string) {
    const { authzRepo, tenancyRepo, userDirectory, passwordHasher, officeModuleRepo } =
      harness.container;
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
    const ownerMembership = await tenancyRepo.insertMembership({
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
        membershipId: ownerMembership.id,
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

    const tenantId = asTenantId(tenant.id);
    const grants = [
      'settings',
      'products',
      'orders',
      'clients',
      'finances',
      'invoices',
      'invoice_templates',
      'office_config',
    ] as const;
    await officeModuleRepo.grantTenantModules(tenantId, grants, null);
    for (const { id } of [north, south]) {
      await officeModuleRepo.grantOfficeModules(
        { tenantId, officeId: asOfficeId(id) },
        grants,
        null,
      );
    }
    return { tenant, north, south, bare, cookie, ownerMembership };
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

  async function publishInvoiceTemplate(tenantId: string, officeId: string) {
    const db = harness.container.db;
    const [created] = await db
      .insert(invoiceTemplates)
      .values({
        tenantId,
        officeId,
        kind: 'general',
        name: 'Standard',
        code: 'INV',
        document: SAMPLE_INVOICE_DOC,
        numbering: DEFAULT_INVOICE_NUMBERING,
        latestVersionNo: 1,
      })
      .returning();
    const templateId = created!.id;
    await db.insert(invoiceTemplateVersions).values({
      tenantId,
      officeId,
      templateId,
      versionNo: 1,
      document: SAMPLE_INVOICE_DOC,
    });
    return templateId;
  }

  describe('happy paths', () => {
    it('answers the office owner and any assigned office member with currency and minorUnits', async () => {
      const s = await seedShop('owner');
      const orderStaff = template.roles.find((role) => role.key === 'order-staff');
      if (!orderStaff) throw new Error('the template has no order-staff role');
      const staffCookie = await seedMember(
        s,
        orderStaff.key,
        orderStaff.permissions as Permission[],
      );
      const bareMemberCookie = await seedMember(s, 'bare-member', []);

      await expectCurrency(s.cookie, settingsPath(s.tenant.id, s.north.id), 'BDT');
      await expectCurrency(s.cookie, settingsPath(s.tenant.id, s.south.id), 'USD');
      await expectCurrency(staffCookie, settingsPath(s.tenant.id, s.north.id), 'BDT');
      await expectCurrency(bareMemberCookie, settingsPath(s.tenant.id, s.north.id), 'BDT');
    });

    it('relabels BDT to USD across orders, ledger and draft invoices while issued invoices stay BDT until revised', async () => {
      const s = await seedShop('relabel');
      const adminCookie = await seedPlatformAdmin('relabel-admin');
      const officeRef = { tenantId: asTenantId(s.tenant.id), officeId: asOfficeId(s.north.id) };

      for (const moduleKey of [
        'products',
        'inventory',
        'orders',
        'clients',
        'finances',
        'invoices',
        'invoice_templates',
        'office_config',
      ] as const) {
        await harness.container.officeModuleRepo.enableModule({
          ...officeRef,
          moduleKey,
          enabledBy: null,
        });
      }

      const officeBase = `/api/v1/tenants/${s.tenant.id}/offices/${s.north.id}`;

      // Create customer, product, and order in BDT
      const customerRes = await request(s.cookie, 'POST', `${officeBase}/commerce/customers`, {
        name: 'Acme Client',
      });
      expect(customerRes.status).toBe(201);
      const customer = (await customerRes.json()) as { id: string };

      const productRes = await request(s.cookie, 'POST', `${officeBase}/commerce/products`, {
        name: 'Shirt',
        variants: [{ sku: 'SHIRT-1', priceMinor: 15000, initialStock: 10 }],
      });
      expect(productRes.status).toBe(201);
      const product = (await productRes.json()) as { variants: Array<{ id: string }> };
      const variantId = product.variants[0]?.id as string;

      const orderRes = await request(
        s.cookie,
        'POST',
        `${officeBase}/commerce/orders`,
        { customerId: customer.id, items: [{ variantId, quantity: 2 }] },
        { 'idempotency-key': 'order-before-change' },
      );
      expect(orderRes.status).toBe(201);
      const order = (await orderRes.json()) as { id: string; currency: string; totalMinor: number };
      expect(order.currency).toBe('BDT');
      expect(order.totalMinor).toBe(30000);

      // Create draft invoice and issued invoice in BDT
      const templateId = await publishInvoiceTemplate(s.tenant.id, s.north.id);
      const draftRes = await request(s.cookie, 'POST', `${officeBase}/invoices`, {
        templateId,
        clientId: customer.id,
      });
      expect(draftRes.status).toBe(201);
      const draftInv = (await draftRes.json()) as { id: string; currency: string };
      expect(draftInv.currency).toBe('BDT');

      const issuedCreateRes = await request(s.cookie, 'POST', `${officeBase}/invoices`, {
        templateId,
        clientId: customer.id,
      });
      expect(issuedCreateRes.status).toBe(201);
      const issuedCreated = (await issuedCreateRes.json()) as { id: string; lockVersion: number };

      const issueRes = await request(
        s.cookie,
        'POST',
        `${officeBase}/invoices/${issuedCreated.id}/issue`,
        { lockVersion: issuedCreated.lockVersion },
      );
      expect(issueRes.status).toBe(200);
      const issuedInv = (await issueRes.json()) as {
        id: string;
        lockVersion: number;
        totalMinor: number;
        computed: { currency: string };
      };
      expect(issuedInv.computed.currency).toBe('BDT');
      expect(issuedInv.totalMinor).toBe(15000);

      // Platform admin reads & changes currency from BDT -> USD
      await expectCurrency(adminCookie, platformCurrencyPath(s.tenant.id, s.north.id), 'BDT');
      const changeRes = await request(
        adminCookie,
        'PUT',
        platformCurrencyPath(s.tenant.id, s.north.id),
        { currency: 'USD' },
      );
      expect(changeRes.status).toBe(200);
      expect(CommerceOfficeSettingsDtoSchema.parse(await changeRes.json())).toEqual({
        currency: 'USD',
        minorUnits: 2,
      });

      // Office member sees USD
      await expectCurrency(s.cookie, settingsPath(s.tenant.id, s.north.id), 'USD');

      // Order shows USD with the same minor amount
      const orderAfter = (await (
        await request(s.cookie, 'GET', `${officeBase}/commerce/orders/${order.id}`)
      ).json()) as { currency: string; totalMinor: number };
      expect(orderAfter.currency).toBe('USD');
      expect(orderAfter.totalMinor).toBe(30000);

      // Ledger keeps the exact same minor amount
      const ledgerAfter = (await (
        await request(s.cookie, 'GET', `${officeBase}/finances/clients/${customer.id}/ledger`)
      ).json()) as { balanceMinor: number };
      expect(ledgerAfter.balanceMinor).toBe(15000);

      // Draft invoice shows USD in both row and computed preview
      const draftAfter = (await (
        await request(s.cookie, 'GET', `${officeBase}/invoices/${draftInv.id}`)
      ).json()) as { currency: string; computed: { currency: string; totalMinor: number } };
      expect(draftAfter.currency).toBe('USD');
      expect(draftAfter.computed.currency).toBe('USD');
      expect(draftAfter.computed.totalMinor).toBe(15000);

      // Issued invoice still prints BDT from its frozen snapshot
      const issuedAfter = (await (
        await request(s.cookie, 'GET', `${officeBase}/invoices/${issuedInv.id}`)
      ).json()) as {
        currency: string;
        lockVersion: number;
        document: InvoiceDocument;
        headerValues: Record<string, string>;
        recipientName: string | null;
        dueDate: string | null;
        paymentTerms: string | null;
        exchangeRate: string | null;
        computed: { currency: string };
      };
      expect(issuedAfter.computed.currency).toBe('BDT');

      // Revising the issued invoice prints USD (while revision 0 stays BDT)
      const reviseRes = await request(
        s.cookie,
        'POST',
        `${officeBase}/invoices/${issuedInv.id}/revisions`,
        {
          lockVersion: issuedAfter.lockVersion,
          reason: 'Reprint after currency relabel',
          refreshHeader: false,
          document: issuedAfter.document,
          headerValues: issuedAfter.headerValues,
          recipientName: issuedAfter.recipientName,
          dueDate: issuedAfter.dueDate,
          paymentTerms: issuedAfter.paymentTerms,
          exchangeRate: issuedAfter.exchangeRate,
        },
      );
      expect(reviseRes.status).toBe(201);
      const revised = (await reviseRes.json()) as {
        computed: { currency: string; totalMinor: number };
      };
      expect(revised.computed.currency).toBe('USD');
      expect(revised.computed.totalMinor).toBe(15000);

      const rev0 = (await (
        await request(s.cookie, 'GET', `${officeBase}/invoices/${issuedInv.id}/revisions/0`)
      ).json()) as { computed: { currency: string } };
      expect(rev0.computed.currency).toBe('BDT');

      // Audit log recorded oldCurrency and newCurrency
      const audits = await harness.container.db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.tenantId, s.tenant.id),
            eq(auditLogs.officeId, s.north.id),
            eq(auditLogs.action, 'office.currency.updated'),
          ),
        );
      expect(audits).toHaveLength(1);
      expect(audits[0]?.metadata).toMatchObject({ oldCurrency: 'BDT', newCurrency: 'USD' });
    });
  });

  describe('edge cases', () => {
    it('lets an office without the Products module read its currency', async () => {
      const s = await seedShop('no-products');

      // Neither products nor any other module is enabled on North
      await expectCurrency(s.cookie, settingsPath(s.tenant.id, s.north.id), 'BDT');
    });

    it("relabels only the chosen office and leaves another office's rows alone", async () => {
      const s = await seedShop('one-office');
      const adminCookie = await seedPlatformAdmin('one-office-admin');
      const db = harness.container.db;
      for (const officeId of [s.north.id, s.south.id]) {
        const [client] = await db
          .insert(customers)
          .values({ tenantId: s.tenant.id, officeId, name: 'Client' })
          .returning();
        await db.insert(orders).values({
          tenantId: s.tenant.id,
          officeId,
          number: 1,
          customerId: client!.id,
          customerName: 'Client',
          subtotalMinor: 1000,
          discountMinor: 0,
          deliveryFeeMinor: 0,
          totalMinor: 1000,
          currency: officeId === s.north.id ? 'BDT' : 'USD',
        });
      }

      const res = await request(adminCookie, 'PUT', platformCurrencyPath(s.tenant.id, s.north.id), {
        currency: 'EUR',
      });
      expect(res.status).toBe(200);

      await expectCurrency(s.cookie, settingsPath(s.tenant.id, s.south.id), 'USD');
      const stored = await db
        .select({ officeId: orders.officeId, currency: orders.currency })
        .from(orders)
        .where(eq(orders.tenantId, s.tenant.id));
      expect(Object.fromEntries(stored.map((row) => [row.officeId, row.currency]))).toEqual({
        [s.north.id]: 'EUR',
        [s.south.id]: 'USD',
      });
    });

    it('lets an empty office switch to a currency with different decimals (JPY, KWD)', async () => {
      const s = await seedShop('empty-decimals');
      const adminCookie = await seedPlatformAdmin('empty-decimals-admin');

      const toJpy = await request(
        adminCookie,
        'PUT',
        platformCurrencyPath(s.tenant.id, s.north.id),
        { currency: 'JPY' },
      );
      expect(toJpy.status).toBe(200);
      expect(CommerceOfficeSettingsDtoSchema.parse(await toJpy.json())).toEqual({
        currency: 'JPY',
        minorUnits: 0,
      });

      const toKwd = await request(
        adminCookie,
        'PUT',
        platformCurrencyPath(s.tenant.id, s.north.id),
        { currency: 'KWD' },
      );
      expect(toKwd.status).toBe(200);
      expect(CommerceOfficeSettingsDtoSchema.parse(await toKwd.json())).toEqual({
        currency: 'KWD',
        minorUnits: 3,
      });
    });

    it('changes nothing and writes no audit log when choosing the current currency', async () => {
      const s = await seedShop('noop');
      const adminCookie = await seedPlatformAdmin('noop-admin');

      const res = await request(adminCookie, 'PUT', platformCurrencyPath(s.tenant.id, s.north.id), {
        currency: 'BDT',
      });
      expect(res.status).toBe(200);
      expect(CommerceOfficeSettingsDtoSchema.parse(await res.json())).toEqual({
        currency: 'BDT',
        minorUnits: 2,
      });

      const audits = await harness.container.db
        .select()
        .from(auditLogs)
        .where(
          and(eq(auditLogs.officeId, s.north.id), eq(auditLogs.action, 'office.currency.updated')),
        );
      expect(audits).toHaveLength(0);
    });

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

    it('prevents concurrent order or invoice creation from ending with the old currency', async () => {
      const s = await seedShop('concurrent');
      const adminCookie = await seedPlatformAdmin('concurrent-admin');
      const officeRef = { tenantId: asTenantId(s.tenant.id), officeId: asOfficeId(s.north.id) };

      for (const moduleKey of [
        'products',
        'inventory',
        'orders',
        'clients',
        'invoices',
        'invoice_templates',
        'office_config',
      ] as const) {
        await harness.container.officeModuleRepo.enableModule({
          ...officeRef,
          moduleKey,
          enabledBy: null,
        });
      }

      const officeBase = `/api/v1/tenants/${s.tenant.id}/offices/${s.north.id}`;
      const customer = (await (
        await request(s.cookie, 'POST', `${officeBase}/commerce/customers`, { name: 'Buyer' })
      ).json()) as { id: string };
      const product = (await (
        await request(s.cookie, 'POST', `${officeBase}/commerce/products`, {
          name: 'Cap',
          variants: [{ sku: 'CAP-1', priceMinor: 500, initialStock: 50 }],
        })
      ).json()) as { variants: Array<{ id: string }> };
      const variantId = product.variants[0]?.id as string;
      const templateId = await publishInvoiceTemplate(s.tenant.id, s.north.id);

      // Fire currency change simultaneously with multiple order and invoice creations
      const results = await Promise.all([
        request(adminCookie, 'PUT', platformCurrencyPath(s.tenant.id, s.north.id), {
          currency: 'USD',
        }),
        ...Array.from({ length: 4 }, (_, i) =>
          request(
            s.cookie,
            'POST',
            `${officeBase}/commerce/orders`,
            { customerId: customer.id, items: [{ variantId, quantity: 1 }] },
            { 'idempotency-key': `conc-order-${i}` },
          ),
        ),
        ...Array.from({ length: 4 }, () =>
          request(s.cookie, 'POST', `${officeBase}/invoices`, {
            templateId,
            clientId: customer.id,
          }),
        ),
      ]);

      for (const res of results) {
        expect([200, 201]).toContain(res.status);
      }

      const storedOrders = await harness.container.db
        .select({ currency: orders.currency })
        .from(orders)
        .where(eq(orders.officeId, s.north.id));
      expect(storedOrders).toHaveLength(4);
      expect(storedOrders.every((row) => row.currency === 'USD')).toBe(true);

      const storedInvoices = await harness.container.db
        .select({ currency: invoices.currency })
        .from(invoices)
        .where(eq(invoices.officeId, s.north.id));
      expect(storedInvoices).toHaveLength(4);
      expect(storedInvoices.every((row) => row.currency === 'USD')).toBe(true);
    });
  });

  describe('error cases', () => {
    it.each([
      'product_variant',
      'ledger_entry',
      'wallet_requisition',
      'wallet_transaction',
      'expense',
      'order',
      'invoice',
      'payment',
    ] as const)(
      'refuses BDT to JPY when the office already has an amount in %s and changes nothing',
      async (source) => {
        const slug = source.replaceAll('_', '-');
        const s = await seedShop(`lock-${slug}`);
        const adminCookie = await seedPlatformAdmin(`lock-admin-${slug}`);
        const db = harness.container.db;

        if (source === 'product_variant') {
          const [prod] = await db
            .insert(products)
            .values({ tenantId: s.tenant.id, officeId: s.north.id, name: 'Widget' })
            .returning();
          await db.insert(productVariants).values({
            tenantId: s.tenant.id,
            officeId: s.north.id,
            productId: prod!.id,
            sku: 'W-1',
            priceMinor: 1000,
          });
        } else if (source === 'ledger_entry') {
          const [client] = await db
            .insert(customers)
            .values({ tenantId: s.tenant.id, officeId: s.north.id, name: 'Client' })
            .returning();
          await db.insert(ledgerEntries).values({
            tenantId: s.tenant.id,
            officeId: s.north.id,
            clientId: client!.id,
            kind: 'adjustment',
            amountMinor: 500,
            occurredOn: '2026-12-22',
            reason: 'Opening balance',
          });
        } else if (source === 'order' || source === 'invoice' || source === 'payment') {
          const [client] = await db
            .insert(customers)
            .values({ tenantId: s.tenant.id, officeId: s.north.id, name: 'Client' })
            .returning();

          if (source === 'order') {
            await db.insert(orders).values({
              tenantId: s.tenant.id,
              officeId: s.north.id,
              number: 1,
              customerId: client!.id,
              customerName: 'Client',
              subtotalMinor: 1000,
              discountMinor: 0,
              deliveryFeeMinor: 0,
              totalMinor: 1000,
              currency: 'BDT',
            });
          } else if (source === 'invoice') {
            const templateId = await publishInvoiceTemplate(s.tenant.id, s.north.id);
            const [version] = await db
              .select({ id: invoiceTemplateVersions.id })
              .from(invoiceTemplateVersions)
              .where(eq(invoiceTemplateVersions.templateId, templateId));
            await db.insert(invoices).values({
              tenantId: s.tenant.id,
              officeId: s.north.id,
              kind: 'general',
              templateId,
              templateVersionId: version!.id,
              draftNumber: 'DRAFT-1',
              document: SAMPLE_INVOICE_DOC,
              totalMinor: 1000,
              currency: 'BDT',
            });
          } else {
            const [method] = await db
              .insert(paymentMethods)
              .values({ tenantId: s.tenant.id, officeId: s.north.id, name: 'Cash', sortOrder: 0 })
              .returning();
            await db.insert(payments).values({
              tenantId: s.tenant.id,
              officeId: s.north.id,
              clientId: client!.id,
              number: 'MR-0001',
              amountMinor: 500,
              paidOn: '2026-12-22',
              methodId: method!.id,
              methodName: 'Cash',
            });
          }
        } else {
          const [wallet] = await db
            .insert(wallets)
            .values({
              tenantId: s.tenant.id,
              officeId: s.north.id,
              ownerMembershipId: s.ownerMembership.id,
              name: 'Petty Cash',
            })
            .returning();

          if (source === 'wallet_requisition') {
            await db.insert(requisitions).values({
              tenantId: s.tenant.id,
              officeId: s.north.id,
              number: 'REQ-0001',
              walletId: wallet!.id,
              requestedAmountMinor: 1000,
              purpose: 'Travel',
            });
          } else if (source === 'wallet_transaction') {
            await db.insert(walletTransactions).values({
              tenantId: s.tenant.id,
              officeId: s.north.id,
              walletId: wallet!.id,
              kind: 'adjustment',
              amountMinor: 1000,
              balanceAfterMinor: 1000,
              reason: 'Seed',
            });
          } else {
            const [cat] = await db
              .insert(expenseCategories)
              .values({
                tenantId: s.tenant.id,
                officeId: s.north.id,
                name: 'Fuel',
                token: 'FUEL',
              })
              .returning();
            await db.insert(expenses).values({
              tenantId: s.tenant.id,
              officeId: s.north.id,
              number: 'EXP-0001',
              walletId: wallet!.id,
              categoryId: cat!.id,
              amountMinor: 500,
              description: 'Fuel',
              spentOn: '2026-12-22',
            });
          }
        }

        const res = await request(
          adminCookie,
          'PUT',
          platformCurrencyPath(s.tenant.id, s.north.id),
          { currency: 'JPY' },
        );
        const error = await expectError(res, 409, 'CURRENCY_DECIMALS_LOCKED');
        expect(error.message).toMatch(/decimals/i);

        // Nothing changed
        await expectCurrency(s.cookie, settingsPath(s.tenant.id, s.north.id), 'BDT');
      },
    );

    it('refuses a currency that amounts already use beside the office one', async () => {
      const s = await seedShop('relabel-used');
      const adminCookie = await seedPlatformAdmin('relabel-used-admin');
      const [client] = await harness.container.db
        .insert(customers)
        .values({ tenantId: s.tenant.id, officeId: s.north.id, name: 'Rahim' })
        .returning();
      if (!client) throw new Error('the client was not seeded');
      await harness.container.db.insert(ledgerEntries).values({
        tenantId: s.tenant.id,
        officeId: s.north.id,
        clientId: client.id,
        kind: 'adjustment',
        amountMinor: 100,
        currency: 'USD',
        occurredOn: '2026-01-01',
        reason: 'Old dues',
      });

      const path = platformCurrencyPath(s.tenant.id, s.north.id);
      const refused = await request(adminCookie, 'PUT', path, { currency: 'USD' });
      await expectError(refused, 409, 'CURRENCY_IN_USE');
      await expectCurrency(s.cookie, settingsPath(s.tenant.id, s.north.id), 'BDT');
      const other = await request(adminCookie, 'PUT', path, { currency: 'INR' });
      expect(other.status).toBe(200);
    });

    it('moves a template in the new currency into the office currency', async () => {
      const s = await seedShop('relabel-template');
      const adminCookie = await seedPlatformAdmin('relabel-template-admin');
      const templateId = await publishInvoiceTemplate(s.tenant.id, s.north.id);
      const db = harness.container.db;
      await db
        .update(invoiceTemplates)
        .set({ currency: 'USD' })
        .where(eq(invoiceTemplates.id, templateId));

      const path = platformCurrencyPath(s.tenant.id, s.north.id);
      const changed = await request(adminCookie, 'PUT', path, { currency: 'USD' });
      expect(changed.status).toBe(200);
      const [template] = await db
        .select({ currency: invoiceTemplates.currency })
        .from(invoiceTemplates)
        .where(eq(invoiceTemplates.id, templateId));
      expect(template?.currency).toBeNull();
    });

    it('answers 404 on the platform route for an office of another tenant', async () => {
      const s = await seedShop('platform-mine');
      const other = await seedShop('platform-theirs');
      const adminCookie = await seedPlatformAdmin('platform-cross-admin');
      const path = platformCurrencyPath(s.tenant.id, other.north.id);

      await expectError(await request(adminCookie, 'GET', path), 404, 'OFFICE_NOT_FOUND');
      await expectError(
        await request(adminCookie, 'PUT', path, { currency: 'USD' }),
        404,
        'OFFICE_NOT_FOUND',
      );
      await expectCurrency(other.cookie, settingsPath(other.tenant.id, other.north.id), 'BDT');
    });

    it('refuses unknown currency codes and customer accounts on the platform route', async () => {
      const s = await seedShop('platform-guard');
      const adminCookie = await seedPlatformAdmin('platform-guard-admin');
      const memberCookie = await seedMember(s, 'member', ['office.settings.update']);

      const badCode = await request(
        adminCookie,
        'PUT',
        platformCurrencyPath(s.tenant.id, s.north.id),
        { currency: 'XXX' },
      );
      expect(badCode.status).toBe(422);

      const ownerDenied = await request(
        s.cookie,
        'PUT',
        platformCurrencyPath(s.tenant.id, s.north.id),
        { currency: 'USD' },
      );
      await expectError(ownerDenied, 403, 'FORBIDDEN');

      const memberDenied = await request(
        memberCookie,
        'PUT',
        platformCurrencyPath(s.tenant.id, s.north.id),
        { currency: 'USD' },
      );
      expect([401, 403]).toContain(memberDenied.status);
    });

    it('refuses platform currency read/update when the settings module is not granted', async () => {
      const s = await seedShop('no-settings-grant');
      const adminCookie = await seedPlatformAdmin('no-settings-grant-admin');

      await harness.container.officeModuleRepo.revokeOfficeModules(
        { tenantId: asTenantId(s.tenant.id), officeId: asOfficeId(s.north.id) },
        ['settings'],
      );

      const getRes = await request(
        adminCookie,
        'GET',
        platformCurrencyPath(s.tenant.id, s.north.id),
      );
      await expectError(getRes, 403, 'MODULE_NOT_GRANTED');

      const putRes = await request(
        adminCookie,
        'PUT',
        platformCurrencyPath(s.tenant.id, s.north.id),
        { currency: 'USD' },
      );
      await expectError(putRes, 403, 'MODULE_NOT_GRANTED');
    });

    it('answers 403 to a tenant owner without an assignment in the office', async () => {
      const s = await seedShop('unassigned');
      const office = await harness.container.tenancyRepo.insertOffice({
        tenantId: s.tenant.id,
        name: 'east',
        slug: 'east',
      });
      await harness.container.db
        .insert(officeSettings)
        .values({ tenantId: s.tenant.id, officeId: office.id, currency: 'BDT' });

      const res = await request(s.cookie, 'GET', settingsPath(s.tenant.id, office.id));

      await expectError(res, 403, 'FORBIDDEN');
    });

    it('answers 403 once the office assignment is revoked', async () => {
      const s = await seedShop('deactivated');
      const memberCookie = await seedMember(s, 'leaver', []);
      const path = settingsPath(s.tenant.id, s.north.id);
      await expectCurrency(memberCookie, path, 'BDT');

      await harness.container.db
        .update(officeAssignments)
        .set({ status: 'revoked' })
        .where(eq(officeAssignments.officeId, s.north.id));

      await expectError(await request(memberCookie, 'GET', path), 403, 'FORBIDDEN');
    });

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

    it('answers 403 for an unknown office, another tenant office, or another office of the same member', async () => {
      const s = await seedShop('here');
      const other = await seedShop('there');
      const reader = await seedMember(s, 'reader', ['office.commerce.product.read']);

      for (const officeId of ['01900000-0000-7000-8000-000000000000', other.north.id]) {
        const res = await request(s.cookie, 'GET', settingsPath(s.tenant.id, officeId));
        await expectError(res, 403, 'FORBIDDEN');
      }

      const elsewhere = await request(reader, 'GET', settingsPath(s.tenant.id, s.south.id));
      await expectError(elsewhere, 403, 'FORBIDDEN');
    });
  });
});
