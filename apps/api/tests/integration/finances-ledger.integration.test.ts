import {
  ApiErrorSchema,
  LedgerEntryDtoSchema,
  LedgerStatementDtoSchema,
  PaymentResultDtoSchema,
} from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DrizzleUnitOfWork } from '../../src/db/client.js';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

type Method = 'GET' | 'POST';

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
      for (const moduleKey of ['products', 'clients', 'finances', 'office_config'] as const) {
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

  async function pay(
    cookie: string,
    base: string,
    clientId: string,
    amountMinor: number,
    paidOn = '2026-03-10',
  ) {
    const res = await request(cookie, 'POST', `${base}/finances/clients/${clientId}/payments`, {
      amountMinor,
      paidOn,
      method: 'cash',
    });
    expect(res.status).toBe(201);
    return PaymentResultDtoSchema.parse(await res.json());
  }

  describe('happy paths', () => {
    it('shows the remainder after a charge and a partial payment', async () => {
      const seeded = await seedShop('acme');
      const { cookie, northBase } = seeded;
      const clientId = await createClient(cookie, northBase);
      await postCharge(seeded, clientId, 10_000, '2026-03-01');

      const { payment, entry } = await pay(cookie, northBase, clientId, 4_000);
      expect(payment).toMatchObject({ amountMinor: 4_000, status: 'recorded', method: 'cash' });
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

    it('holds an overpayment as client credit and applies it', async () => {
      const seeded = await seedShop('acme');
      const { cookie, northBase } = seeded;
      const clientId = await createClient(cookie, northBase);
      await postCharge(seeded, clientId, 1_000, '2026-03-01');
      await pay(cookie, northBase, clientId, 3_500);

      expect(await statement(cookie, northBase, clientId)).toMatchObject({
        balanceMinor: -2_500,
        availableCreditMinor: 2_500,
      });

      const res = await request(
        cookie,
        'POST',
        `${northBase}/finances/clients/${clientId}/credit/apply`,
        {
          amountMinor: 1_000,
          note: 'for the next invoice',
        },
      );
      expect(res.status).toBe(201);
      expect(LedgerEntryDtoSchema.parse(await res.json())).toMatchObject({
        kind: 'credit_applied',
        amountMinor: 0,
        appliedMinor: 1_000,
        balanceAfterMinor: -2_500,
      });
      expect(await statement(cookie, northBase, clientId)).toMatchObject({
        balanceMinor: -2_500,
        availableCreditMinor: 1_500,
      });
    });

    it('posts a manual adjustment with its reason', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const res = await request(
        cookie,
        'POST',
        `${northBase}/finances/clients/${clientId}/adjustments`,
        {
          amountMinor: 750,
          reason: 'Opening balance from the old books',
        },
      );
      expect(res.status).toBe(201);
      expect(LedgerEntryDtoSchema.parse(await res.json())).toMatchObject({
        kind: 'adjustment',
        amountMinor: 750,
        reason: 'Opening balance from the old books',
        balanceAfterMinor: 750,
      });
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
      // The original payment stays: the ledger is append-only.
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
      expect(march.meta.totalItems).toBe(1);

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
  });

  describe('error cases', () => {
    it('answers 422 to a zero or negative payment', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      for (const amountMinor of [0, -5]) {
        const res = await request(
          cookie,
          'POST',
          `${northBase}/finances/clients/${clientId}/payments`,
          {
            amountMinor,
            paidOn: '2026-03-10',
            method: 'cash',
          },
        );
        await expectError(res, 422, 'VALIDATION_ERROR');
      }
      expect((await statement(cookie, northBase, clientId)).balanceMinor).toBe(0);
    });

    it('answers 422 to a zero adjustment, a missing reason and a reversed date range', async () => {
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
        await request(
          cookie,
          'GET',
          `${northBase}/finances/clients/${clientId}/ledger?from=2026-05-01&to=2026-04-01`,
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

    it('answers 409 when applying more credit than the client holds', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      await pay(cookie, northBase, clientId, 300);
      const error = await expectError(
        await request(cookie, 'POST', `${northBase}/finances/clients/${clientId}/credit/apply`, {
          amountMinor: 301,
        }),
        409,
        'INSUFFICIENT_CREDIT',
      );
      expect(error.message).toBeTruthy();
    });

    it('answers 409 when voiding a payment whose credit was already applied', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      const { payment } = await pay(cookie, northBase, clientId, 500);
      const applied = await request(
        cookie,
        'POST',
        `${northBase}/finances/clients/${clientId}/credit/apply`,
        { amountMinor: 500 },
      );
      expect(applied.status).toBe(201);
      await expectError(
        await request(cookie, 'POST', `${northBase}/finances/payments/${payment.id}/void`, {
          reason: 'Mistake',
        }),
        409,
        'PAYMENT_CREDIT_ALREADY_APPLIED',
      );
      expect((await statement(cookie, northBase, clientId)).balanceMinor).toBe(-500);
    });

    it('lets only one of two parallel credit applications past the available credit', async () => {
      const { cookie, northBase } = await seedShop('acme');
      const clientId = await createClient(cookie, northBase);
      await pay(cookie, northBase, clientId, 500);
      const url = `${northBase}/finances/clients/${clientId}/credit/apply`;
      const results = await Promise.all([
        request(cookie, 'POST', url, { amountMinor: 300 }),
        request(cookie, 'POST', url, { amountMinor: 300 }),
      ]);
      expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
      expect((await statement(cookie, northBase, clientId)).availableCreditMinor).toBe(200);
    });

    it('answers 404 for a client or payment of another office', async () => {
      const seeded = await seedShop('acme');
      const { cookie, northBase, southBase } = seeded;
      const southClient = await createClient(cookie, southBase);
      const { payment } = await pay(cookie, southBase, southClient, 200);

      await expectError(
        await request(cookie, 'GET', `${northBase}/finances/clients/${southClient}/ledger`),
        404,
        'CLIENT_NOT_FOUND',
      );
      await expectError(
        await request(cookie, 'POST', `${northBase}/finances/clients/${southClient}/payments`, {
          amountMinor: 100,
          paidOn: '2026-03-10',
          method: 'cash',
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
    });

    it('answers 403 without the permission', async () => {
      const seeded = await seedShop('acme');
      const clientId = await createClient(seeded.cookie, seeded.northBase);
      const member = await seedMember(seeded, 'clerk', seeded.roles.office_member);
      await expectError(
        await request(member, 'GET', `${seeded.northBase}/finances/clients/${clientId}/ledger`),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await request(member, 'POST', `${seeded.northBase}/finances/clients/${clientId}/payments`, {
          amountMinor: 100,
          paidOn: '2026-03-10',
          method: 'cash',
        }),
        403,
        'FORBIDDEN',
      );
    });

    it('answers 403 MODULE_NOT_ENABLED when the office has not enabled finances', async () => {
      const seeded = await seedShop('acme');
      const clientId = await createClient(seeded.cookie, seeded.northBase);
      await harness.container.officeModuleRepo.disableModule(
        { tenantId: asTenantId(seeded.tenant.id), officeId: asOfficeId(seeded.north.id) },
        'finances',
      );
      await expectError(
        await request(
          seeded.cookie,
          'GET',
          `${seeded.northBase}/finances/clients/${clientId}/ledger`,
        ),
        403,
        'MODULE_NOT_ENABLED',
      );
    });
  });
});
