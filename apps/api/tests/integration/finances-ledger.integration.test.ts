import {
  ApiErrorSchema,
  ClientBalanceListDtoSchema,
  FinanceSummaryDtoSchema,
  LedgerEntryDtoSchema,
  LedgerStatementDtoSchema,
  PaymentListDtoSchema,
  PaymentMethodDtoSchema,
  PaymentMethodListDtoSchema,
  PaymentResultDtoSchema,
} from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DrizzleUnitOfWork } from '../../src/db/client.js';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import { fileStages, opsFiles } from '../../src/modules/files/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

type Method = 'GET' | 'POST' | 'PATCH';

describe('Finances client ledger', () => {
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

  /** A tenant with offices North and South, finances enabled in both, and a signed-in owner. */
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
    await harness.container.db
      .insert(officeSettings)
      .values(
        [north, south].map((o) => ({ tenantId: tenant.id, officeId: o.id, currency: 'BDT' })),
      );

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
    for (const { id } of [north, south]) {
      for (const moduleKey of [
        'products',
        'inventory',
        'orders',
        'clients',
        'finances',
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
    return {
      roles,
      tenant,
      north,
      south,
      cookie,
      membershipId: membership.id,
      office,
      northBase: office(north.id),
      southBase: office(south.id),
    };
  }

  /** A `/t/{slug}` member of North holding the given office role. */
  async function seedMember(
    seeded: Awaited<ReturnType<typeof seedShop>>,
    name: string,
    officeRoleId: string | null,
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

  async function createClient(cookie: string, base: string, name = 'Client') {
    const res = await request(cookie, 'POST', `${base}/commerce/customers`, { name });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  /** What the invoice engine will do: post a charge through the one writer. */
  async function postCharge(
    seeded: Awaited<ReturnType<typeof seedShop>>,
    clientId: string,
    amountMinor: number,
    occurredOn: string,
  ) {
    const { ledgerService, db } = harness.container;
    const unitOfWork = new DrizzleUnitOfWork(db);
    await unitOfWork.execute((tx) =>
      ledgerService.post(
        tx,
        { tenantId: seeded.tenant.id, officeId: seeded.north.id },
        { clientId, kind: 'charge', amountMinor, occurredOn, createdBy: null },
      ),
    );
  }

  async function statement(cookie: string, base: string, clientId: string, query = '') {
    const res = await request(cookie, 'GET', `${base}/finances/clients/${clientId}/ledger${query}`);
    expect(res.status).toBe(200);
    return LedgerStatementDtoSchema.parse(await res.json());
  }

  async function methods(cookie: string, base: string) {
    const res = await request(cookie, 'GET', `${base}/finances/payment-methods`);
    expect(res.status).toBe(200);
    return PaymentMethodListDtoSchema.parse(await res.json()).items;
  }

  async function methodIdOf(cookie: string, base: string, name = 'Cash') {
    const method = (await methods(cookie, base)).find((item) => item.name === name);
    if (!method) throw new Error(`no method ${name}`);
    return method.id;
  }

  async function pay(
    cookie: string,
    base: string,
    clientId: string,
    amountMinor: number,
    paidOn = '2026-03-10',
    extra: Record<string, unknown> = {},
  ) {
    const res = await request(cookie, 'POST', `${base}/finances/clients/${clientId}/payments`, {
      amountMinor,
      paidOn,
      methodId: await methodIdOf(cookie, base),
      ...extra,
    });
    expect(res.status).toBe(201);
    return PaymentResultDtoSchema.parse(await res.json());
  }

  async function get<T>(schema: { parse: (value: unknown) => T }, cookie: string, url: string) {
    const res = await request(cookie, 'GET', url);
    expect(res.status).toBe(200);
    return schema.parse(await res.json());
  }

  /** Today in Dhaka time, as the server sees it (UTC+6). */
  const today = () => new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);

  describe('happy paths', () => {
    it('shows the remainder after a charge and a partial payment', async () => {
      const seeded = await seedShop('acme');
      const { cookie, northBase } = seeded;
      const clientId = await createClient(cookie, northBase);
      await postCharge(seeded, clientId, 10_000, '2026-03-01');

      const { payment, entry } = await pay(cookie, northBase, clientId, 4_000);
      expect(payment).toMatchObject({
        amountMinor: 4_000,
        status: 'recorded',
        methodName: 'Cash',
        number: 'MR-0001',
        fileId: null,
      });
      expect(entry).toMatchObject({
        kind: 'payment',
        amountMinor: -4_000,
        balanceAfterMinor: 6_000,
      });

      const result = await statement(cookie, northBase, clientId);
      expect(result).toMatchObject({
        balanceMinor: 6_000,
        openingBalanceMinor: 0,
        closingBalanceMinor: 6_000,
        availableCreditMinor: 0,
      });
      expect(result.items.map((item) => [item.kind, item.balanceAfterMinor])).toEqual([
        ['charge', 10_000],
        ['payment', 6_000],
      ]);
    });

    it('holds an overpayment as client credit', async () => {
      const seeded = await seedShop('acme');
      const { cookie, northBase } = seeded;
      const clientId = await createClient(cookie, northBase);
      await postCharge(seeded, clientId, 1_000, '2026-03-01');
      await pay(cookie, northBase, clientId, 3_500);
      expect(await statement(cookie, northBase, clientId)).toMatchObject({
        balanceMinor: -2_500,
        availableCreditMinor: 2_500,
      });
    });

    it('posts a manual adjustment with its reason, dated today in office time by default', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const res = await request(
        cookie,
        'POST',
        `${northBase}/finances/clients/${clientId}/adjustments`,
        { amountMinor: 750, reason: 'Opening balance from the old books' },
      );
      expect(res.status).toBe(201);
      const entry = LedgerEntryDtoSchema.parse(await res.json());
      expect(entry).toMatchObject({
        kind: 'adjustment',
        amountMinor: 750,
        reason: 'Opening balance from the old books',
        balanceAfterMinor: 750,
      });
      // Allow for the clock passing midnight during the request.
      expect([today(), addDay(today(), -1)]).toContain(entry.occurredOn);
    });

    it('accepts an adjustment dated in the past', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const res = await request(
        cookie,
        'POST',
        `${northBase}/finances/clients/${clientId}/adjustments`,
        { amountMinor: -100, reason: 'Old discount', occurredOn: '2026-01-05' },
      );
      expect(res.status).toBe(201);
      expect(LedgerEntryDtoSchema.parse(await res.json()).occurredOn).toBe('2026-01-05');
    });

    it('takes money-receipt numbers in order and keeps one after the void', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const first = await pay(cookie, northBase, clientId, 100);
      const second = await pay(cookie, northBase, clientId, 200);
      expect([first.payment.number, second.payment.number]).toEqual(['MR-0001', 'MR-0002']);

      const res = await request(
        cookie,
        'POST',
        `${northBase}/finances/payments/${first.payment.id}/void`,
        { reason: 'Bounced' },
      );
      expect(PaymentResultDtoSchema.parse(await res.json()).payment).toMatchObject({
        status: 'voided',
        number: 'MR-0001',
      });
      // A voided number is not handed out again.
      expect((await pay(cookie, northBase, clientId, 300)).payment.number).toBe('MR-0003');
    });

    it('uses the numbering format from the office finances module config', async () => {
      const seeded = await seedShop('acme');
      const { cookie, northBase } = seeded;
      await harness.container.db.execute(
        sql`insert into office_module_configs (tenant_id, office_id, module_key, config, version)
          values (${seeded.tenant.id}, ${seeded.north.id}, 'finances',
            '{"numbering":{"format":"RCPT/{SEQ:3}"}}'::jsonb, 1)`,
      );
      const clientId = await createClient(cookie, northBase);
      expect((await pay(cookie, northBase, clientId, 100)).payment.number).toBe('RCPT/001');
    });

    it('never repeats a receipt number when the reset period changes', async () => {
      const { cookie, northBase, tenant, north } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const numbers: string[] = [];
      for (const resetPeriod of ['never', 'yearly']) {
        const config = JSON.stringify({
          numbering: { format: 'MR-{YYYY}-{SEQ:3}', resetPeriod },
        });
        await harness.container.db.execute(
          sql`insert into office_module_configs (tenant_id, office_id, module_key, config, version)
            values (${tenant.id}, ${north.id}, 'finances', ${config}::jsonb, 1)
            on conflict (office_id, module_key) do update set config = excluded.config`,
        );
        for (let i = 0; i < 2; i += 1) {
          numbers.push((await pay(cookie, northBase, clientId, 100)).payment.number);
        }
      }
      expect(numbers.map((number) => number.slice(-3))).toEqual(['001', '002', '003', '004']);
    });

    it('stores the optional file id and filters payments by it', async () => {
      const { cookie, northBase, tenant, north } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const fileId = '01900000-0000-7000-8000-0000000000aa';
      const [stage] = await harness.container.db
        .insert(fileStages)
        .values({ tenantId: tenant.id, officeId: north.id, key: 'open', name: 'Open', position: 0 })
        .returning();
      if (!stage) throw new Error('stage was not seeded');
      await harness.container.db.insert(opsFiles).values({
        id: fileId,
        tenantId: tenant.id,
        officeId: north.id,
        number: 1,
        displayNumber: 'FILE-0001',
        title: 'Client File',
        clientId,
        stageId: stage.id,
      });
      const withFile = await pay(cookie, northBase, clientId, 100, '2026-03-10', { fileId });
      await pay(cookie, northBase, clientId, 200);
      expect(withFile.payment.fileId).toBe(fileId);
      const result = await get(
        PaymentListDtoSchema,
        cookie,
        `${northBase}/finances/payments?fileId=${fileId}`,
      );
      expect(result.items.map((item) => item.id)).toEqual([withFile.payment.id]);
      expect(result.totalMinor).toBe(100);
    });

    it('lists only clients with a non-zero balance, with search, filter and sort', async () => {
      const seeded = await seedShop('acme');
      const { cookie, northBase } = seeded;
      const ada = await createClient(cookie, northBase, 'Ada Owes');
      const bob = await createClient(cookie, northBase, 'Bob Credit');
      const zed = await createClient(cookie, northBase, 'Zed Settled');
      await createClient(cookie, northBase, 'Never Touched');
      await postCharge(seeded, ada, 5_000, '2026-03-01');
      await postCharge(seeded, zed, 1_000, '2026-03-01');
      await pay(cookie, northBase, zed, 1_000, '2026-03-02');
      await pay(cookie, northBase, bob, 700, '2026-03-05');
      await pay(cookie, northBase, ada, 1_000, '2026-03-06');

      const all = await get(ClientBalanceListDtoSchema, cookie, `${northBase}/finances/balances`);
      expect(all.items.map((row) => [row.clientName, row.balanceMinor])).toEqual([
        ['Ada Owes', 4_000],
        ['Bob Credit', -700],
      ]);
      expect(all.items[1]).toMatchObject({
        availableCreditMinor: 700,
        lastPaymentOn: '2026-03-05',
      });
      expect(all.items[0]).toMatchObject({ availableCreditMinor: 0, lastPaymentOn: '2026-03-06' });

      const credit = await get(
        ClientBalanceListDtoSchema,
        cookie,
        `${northBase}/finances/balances?filter=credit`,
      );
      expect(credit.items.map((row) => row.clientId)).toEqual([bob]);
      const owed = await get(
        ClientBalanceListDtoSchema,
        cookie,
        `${northBase}/finances/balances?filter=owed&search=ada`,
      );
      expect(owed.items.map((row) => row.clientId)).toEqual([ada]);
      const byName = await get(
        ClientBalanceListDtoSchema,
        cookie,
        `${northBase}/finances/balances?sort=name&order=desc`,
      );
      expect(byName.items.map((row) => row.clientName)).toEqual(['Bob Credit', 'Ada Owes']);
      expect(byName.meta.totalItems).toBe(2);
    });

    it('totals only the recorded payments and filters by date, status and client', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const one = await createClient(cookie, northBase, 'One');
      const two = await createClient(cookie, northBase, 'Two');
      const kept = await pay(cookie, northBase, one, 1_000, '2026-03-01');
      const voided = await pay(cookie, northBase, one, 500, '2026-03-02');
      await pay(cookie, northBase, two, 250, '2026-04-01');
      await request(cookie, 'POST', `${northBase}/finances/payments/${voided.payment.id}/void`, {
        reason: 'Mistake',
      });

      const all = await get(PaymentListDtoSchema, cookie, `${northBase}/finances/payments`);
      expect(all.meta.totalItems).toBe(3);
      expect(all.totalMinor).toBe(1_250);
      expect(all.items[0]?.paidOn).toBe('2026-04-01');

      const march = await get(
        PaymentListDtoSchema,
        cookie,
        `${northBase}/finances/payments?from=2026-03-01&to=2026-03-31&clientId=${one}`,
      );
      expect(march.items.map((item) => item.id).sort()).toEqual(
        [kept.payment.id, voided.payment.id].sort(),
      );
      expect(march.totalMinor).toBe(1_000);
      const onlyVoided = await get(
        PaymentListDtoSchema,
        cookie,
        `${northBase}/finances/payments?status=voided`,
      );
      expect(onlyVoided.totalMinor).toBe(0);
      expect(onlyVoided.items).toHaveLength(1);
      const cash = await methodIdOf(cookie, northBase);
      const byMethod = await get(
        PaymentListDtoSchema,
        cookie,
        `${northBase}/finances/payments?methodId=${cash}`,
      );
      expect(byMethod.meta.totalItems).toBe(3);
    });

    it('sums what is owed, held as credit and collected this month', async () => {
      const seeded = await seedShop('acme');
      const { cookie, northBase } = seeded;
      const ada = await createClient(cookie, northBase, 'Ada');
      const bob = await createClient(cookie, northBase, 'Bob');
      await postCharge(seeded, ada, 5_000, '2026-01-01');
      await pay(cookie, northBase, bob, 900, today());
      await pay(cookie, northBase, ada, 300, '2020-01-01');
      const result = await get(FinanceSummaryDtoSchema, cookie, `${northBase}/finances/summary`);
      expect(result).toEqual({
        totalOwedMinor: 4_700,
        totalCreditMinor: 900,
        collectedThisMonthMinor: 900,
        byCurrency: [
          {
            currency: 'BDT',
            totalOwedMinor: 4_700,
            totalCreditMinor: 900,
            collectedThisMonthMinor: 900,
          },
        ],
      });
    });

    it('seeds the default payment methods and manages them', async () => {
      const { cookie, northBase } = await seedShop('acme');
      expect((await methods(cookie, northBase)).map((m) => m.name)).toEqual([
        'Cash',
        'Bank transfer',
        'Card',
        'Mobile wallet',
        'Cheque',
      ]);

      const created = await request(cookie, 'POST', `${northBase}/finances/payment-methods`, {
        name: 'bKash',
      });
      expect(created.status).toBe(201);
      const bkash = PaymentMethodDtoSchema.parse(await created.json());
      expect(bkash).toMatchObject({ name: 'bKash', status: 'active', sortOrder: 6 });

      const renamed = await request(
        cookie,
        'PATCH',
        `${northBase}/finances/payment-methods/${bkash.id}`,
        { name: 'bKash wallet' },
      );
      expect(PaymentMethodDtoSchema.parse(await renamed.json()).name).toBe('bKash wallet');

      const ids = (await methods(cookie, northBase)).map((m) => m.id).reverse();
      const reordered = await request(
        cookie,
        'POST',
        `${northBase}/finances/payment-methods/reorder`,
        { ids },
      );
      expect(reordered.status).toBe(200);
      expect(
        PaymentMethodListDtoSchema.parse(await reordered.json()).items.map((m) => m.id),
      ).toEqual(ids);
    });

    it('rejects a new payment on an archived method but keeps old payments showing it', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const { payment } = await pay(cookie, northBase, clientId, 100);
      const cash = payment.methodId;
      const archiveUrl = `${northBase}/finances/payment-methods/${cash}/archive`;

      const archive = await request(cookie, 'POST', archiveUrl);
      expect(PaymentMethodDtoSchema.parse(await archive.json()).status).toBe('archived');
      // Archiving twice is fine.
      expect((await request(cookie, 'POST', archiveUrl)).status).toBe(200);

      await expectError(
        await request(cookie, 'POST', `${northBase}/finances/clients/${clientId}/payments`, {
          amountMinor: 100,
          paidOn: '2026-03-10',
          methodId: cash,
        }),
        409,
        'PAYMENT_METHOD_ARCHIVED',
      );
      // Renaming the method does not change what the old payment says.
      await request(cookie, 'PATCH', `${northBase}/finances/payment-methods/${cash}`, {
        name: 'Hard cash',
      });
      const old = await get(PaymentListDtoSchema, cookie, `${northBase}/finances/payments`);
      expect(old.items[0]).toMatchObject({ methodId: cash, methodName: 'Cash' });
      expect((await methods(cookie, northBase)).find((m) => m.id === cash)?.status).toBe(
        'archived',
      );
    });

    it('writes an audit event for each change', async () => {
      const { cookie, northBase, tenant } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const { payment } = await pay(cookie, northBase, clientId, 100);
      await request(cookie, 'POST', `${northBase}/finances/payments/${payment.id}/void`, {
        reason: 'Bounced',
      });
      const rows = await harness.container.db.execute<{ action: string }>(
        sql`select action from audit_logs where tenant_id = ${tenant.id} and action like 'office.finance.%' order by created_at, id`,
      );
      expect(rows.rows.map((row) => row.action)).toEqual([
        'office.finance.payment.recorded',
        'office.finance.payment.voided',
      ]);
    });
  });

  describe('edge cases', () => {
    it('restores the balance through a reversing entry when a payment is voided', async () => {
      const seeded = await seedShop('acme');
      const { cookie, northBase } = seeded;
      const clientId = await createClient(cookie, northBase);
      await postCharge(seeded, clientId, 5_000, '2026-03-01');
      const { payment } = await pay(cookie, northBase, clientId, 5_000);

      const res = await request(
        cookie,
        'POST',
        `${northBase}/finances/payments/${payment.id}/void`,
        {
          reason: 'Cheque bounced',
        },
      );
      expect(res.status).toBe(200);
      const voided = PaymentResultDtoSchema.parse(await res.json());
      expect(voided.payment).toMatchObject({ status: 'voided', voidReason: 'Cheque bounced' });
      expect(voided.entry).toMatchObject({
        kind: 'payment_reversal',
        amountMinor: 5_000,
        paymentId: payment.id,
        reason: 'Cheque bounced',
      });

      const result = await statement(cookie, northBase, clientId);
      expect(result.balanceMinor).toBe(5_000);
      expect(result.items.map((item) => item.kind)).toEqual([
        'charge',
        'payment',
        'payment_reversal',
      ]);
    });

    it('opens a date-filtered statement with the balance brought forward', async () => {
      const seeded = await seedShop('acme');
      const { cookie, northBase } = seeded;
      const clientId = await createClient(cookie, northBase);
      await postCharge(seeded, clientId, 8_000, '2026-01-10');
      await pay(cookie, northBase, clientId, 3_000, '2026-02-05');
      await postCharge(seeded, clientId, 2_000, '2026-03-01');
      await pay(cookie, northBase, clientId, 1_000, '2026-04-01');

      const march = await statement(cookie, northBase, clientId, '?from=2026-03-01&to=2026-03-31');
      expect(march).toMatchObject({
        openingBalanceMinor: 5_000,
        closingBalanceMinor: 7_000,
        balanceMinor: 6_000,
      });
      expect(march.items).toHaveLength(1);
      expect(march.items[0]).toMatchObject({ kind: 'charge', balanceAfterMinor: 7_000 });

      const paged = await statement(cookie, northBase, clientId, '?page=2&pageSize=2');
      expect(paged.items.map((item) => item.balanceAfterMinor)).toEqual([7_000, 6_000]);
      expect(paged.meta).toMatchObject({ totalItems: 4, totalPages: 2 });
    });

    it('dates a back-dated payment on its payment date', async () => {
      const seeded = await seedShop('acme');
      const { cookie, northBase } = seeded;
      const clientId = await createClient(cookie, northBase);
      await postCharge(seeded, clientId, 1_000, '2026-03-01');
      await pay(cookie, northBase, clientId, 400, '2026-02-01');
      const result = await statement(cookie, northBase, clientId);
      expect(result.items.map((item) => [item.kind, item.balanceAfterMinor])).toEqual([
        ['payment', -400],
        ['charge', 600],
      ]);
    });

    it('serializes two voids of one payment into one reversal', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const { payment } = await pay(cookie, northBase, clientId, 900);
      const url = `${northBase}/finances/payments/${payment.id}/void`;
      const results = await Promise.all([
        request(cookie, 'POST', url, { reason: 'one' }),
        request(cookie, 'POST', url, { reason: 'two' }),
      ]);
      expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
      expect((await statement(cookie, northBase, clientId)).balanceMinor).toBe(0);
    });

    it('gives parallel payments distinct receipt numbers', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const cash = await methodIdOf(cookie, northBase);
      const results = await Promise.all(
        [1, 2, 3].map((n) =>
          request(cookie, 'POST', `${northBase}/finances/clients/${clientId}/payments`, {
            amountMinor: n * 100,
            paidOn: '2026-03-10',
            methodId: cash,
          }),
        ),
      );
      const numbers = await Promise.all(
        results.map(async (res) => PaymentResultDtoSchema.parse(await res.json()).payment.number),
      );
      expect(numbers.sort()).toEqual(['MR-0001', 'MR-0002', 'MR-0003']);
    });

    it('refuses to hard-delete a client that has ledger entries or payments', async () => {
      const { cookie, northBase, tenant } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      await pay(cookie, northBase, clientId, 100);
      await expect(
        harness.container.db.execute(
          sql`delete from customers where tenant_id = ${tenant.id} and id = ${clientId}`,
        ),
      ).rejects.toThrow();
      expect((await statement(cookie, northBase, clientId)).items).toHaveLength(1);
    });

    it('seeds the default methods once when two requests ask at the same time', async () => {
      const { cookie, northBase } = await seedShop('acme');
      await Promise.all([methods(cookie, northBase), methods(cookie, northBase)]);
      expect(await methods(cookie, northBase)).toHaveLength(5);
    });
  });

  describe('error cases', () => {
    it('answers 422 to a zero or negative payment', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const cash = await methodIdOf(cookie, northBase);
      for (const amountMinor of [0, -5]) {
        await expectError(
          await request(cookie, 'POST', `${northBase}/finances/clients/${clientId}/payments`, {
            amountMinor,
            paidOn: '2026-03-10',
            methodId: cash,
          }),
          422,
          'VALIDATION_ERROR',
        );
      }
      expect((await statement(cookie, northBase, clientId)).balanceMinor).toBe(0);
    });

    it('answers 422 to a zero adjustment, a missing reason, a future date and a reversed range', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const adjust = `${northBase}/finances/clients/${clientId}/adjustments`;
      await expectError(
        await request(cookie, 'POST', adjust, { amountMinor: 0, reason: 'x' }),
        422,
        'VALIDATION_ERROR',
      );
      await expectError(
        await request(cookie, 'POST', adjust, { amountMinor: 5 }),
        422,
        'VALIDATION_ERROR',
      );
      await expectError(
        await request(cookie, 'POST', adjust, {
          amountMinor: 5,
          reason: 'Future',
          occurredOn: addDay(today(), 2),
        }),
        422,
        'VALIDATION_ERROR',
      );
      await expectError(
        await request(
          cookie,
          'GET',
          `${northBase}/finances/clients/${clientId}/ledger?from=2026-05-01&to=2026-04-01`,
        ),
        422,
        'VALIDATION_ERROR',
      );
      await expectError(
        await request(
          cookie,
          'GET',
          `${northBase}/finances/payments?from=2026-05-01&to=2026-04-01`,
        ),
        422,
        'VALIDATION_ERROR',
      );
    });

    it('answers 409 when a payment is voided twice', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const { payment } = await pay(cookie, northBase, clientId, 500);
      const url = `${northBase}/finances/payments/${payment.id}/void`;
      expect((await request(cookie, 'POST', url, { reason: 'Mistake' })).status).toBe(200);
      await expectError(
        await request(cookie, 'POST', url, { reason: 'Again' }),
        409,
        'PAYMENT_ALREADY_VOIDED',
      );
      expect((await statement(cookie, northBase, clientId)).balanceMinor).toBe(0);
    });

    it('answers 404 or 422 for an unknown payment method', async () => {
      const { cookie, northBase, southBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const southCash = await methodIdOf(cookie, southBase);
      // Another office's method is as unknown as a made-up one.
      await expectError(
        await request(cookie, 'POST', `${northBase}/finances/clients/${clientId}/payments`, {
          amountMinor: 100,
          paidOn: '2026-03-10',
          methodId: southCash,
        }),
        404,
        'PAYMENT_METHOD_NOT_FOUND',
      );
      await expectError(
        await request(cookie, 'POST', `${northBase}/finances/clients/${clientId}/payments`, {
          amountMinor: 100,
          paidOn: '2026-03-10',
          methodId: 'not-an-id',
        }),
        422,
        'VALIDATION_ERROR',
      );
      await expectError(
        await request(cookie, 'POST', `${northBase}/finances/payment-methods/${southCash}/archive`),
        404,
        'PAYMENT_METHOD_NOT_FOUND',
      );
    });

    it('answers 409 to a duplicate method name and 422 to a partial reorder', async () => {
      const { cookie, northBase } = await seedShop('acme');
      await expectError(
        await request(cookie, 'POST', `${northBase}/finances/payment-methods`, { name: 'cash' }),
        409,
        'PAYMENT_METHOD_NAME_TAKEN',
      );
      const [first, second] = await methods(cookie, northBase);
      await expectError(
        await request(cookie, 'PATCH', `${northBase}/finances/payment-methods/${first?.id}`, {
          name: second?.name,
        }),
        409,
        'PAYMENT_METHOD_NAME_TAKEN',
      );
      await expectError(
        await request(cookie, 'POST', `${northBase}/finances/payment-methods/reorder`, {
          ids: [first?.id],
        }),
        422,
        'VALIDATION_ERROR',
      );
    });

    it('answers 404 for a client or payment of another office', async () => {
      const { cookie, northBase, southBase } = await seedShop('acme');
      const southClient = await createClient(cookie, southBase);
      const { payment } = await pay(cookie, southBase, southClient, 200);
      const northCash = await methodIdOf(cookie, northBase);

      await expectError(
        await request(cookie, 'GET', `${northBase}/finances/clients/${southClient}/ledger`),
        404,
        'CLIENT_NOT_FOUND',
      );
      await expectError(
        await request(cookie, 'POST', `${northBase}/finances/clients/${southClient}/payments`, {
          amountMinor: 100,
          paidOn: '2026-03-10',
          methodId: northCash,
        }),
        404,
        'CLIENT_NOT_FOUND',
      );
      await expectError(
        await request(cookie, 'POST', `${northBase}/finances/payments/${payment.id}/void`, {
          reason: 'nope',
        }),
        404,
        'PAYMENT_NOT_FOUND',
      );
      expect((await statement(cookie, southBase, southClient)).balanceMinor).toBe(-200);
      // The lists never show another office's rows.
      const payments = await get(PaymentListDtoSchema, cookie, `${northBase}/finances/payments`);
      expect(payments.meta.totalItems).toBe(0);
      const balances = await get(
        ClientBalanceListDtoSchema,
        cookie,
        `${northBase}/finances/balances`,
      );
      expect(balances.meta.totalItems).toBe(0);
    });

    it('answers 403 without the permission', async () => {
      const seeded = await seedShop('acme');
      const base = seeded.northBase;
      const clientId = await createClient(seeded.cookie, base);
      const cash = await methodIdOf(seeded.cookie, base);
      const member = await seedMember(seeded, 'clerk', null);
      for (const path of ['balances', 'payments', 'summary', 'payment-methods']) {
        await expectError(
          await request(member, 'GET', `${base}/finances/${path}`),
          403,
          'FORBIDDEN',
        );
      }
      await expectError(
        await request(member, 'GET', `${base}/finances/clients/${clientId}/ledger`),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await request(member, 'POST', `${base}/finances/clients/${clientId}/payments`, {
          amountMinor: 100,
          paidOn: '2026-03-10',
          methodId: cash,
        }),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await request(member, 'POST', `${base}/finances/payment-methods`, { name: 'Crypto' }),
        403,
        'FORBIDDEN',
      );
    });

    it('answers 403 MODULE_DISABLED when the office has not enabled finances', async () => {
      const seeded = await seedShop('acme');
      await harness.container.officeModuleRepo.disableModule(
        { tenantId: asTenantId(seeded.tenant.id), officeId: asOfficeId(seeded.north.id) },
        'finances',
      );
      for (const path of ['summary', 'payments', 'payment-methods']) {
        await expectError(
          await request(seeded.cookie, 'GET', `${seeded.northBase}/finances/${path}`),
          403,
          'MODULE_DISABLED',
        );
      }
    });
  });
});

function addDay(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
