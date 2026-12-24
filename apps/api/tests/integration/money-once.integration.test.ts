import { ApiErrorSchema, LedgerEntryDtoSchema, PaymentResultDtoSchema } from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { addCalendarDays, getTodayDateString } from '../../src/shared/timezone.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

/** Everything a money request can write, apart from the key itself. */
const TABLES = [
  'payments',
  'ledger_entries',
  'expenses',
  'requisitions',
  'wallets',
  'wallet_transactions',
  'audit_logs',
];
const OPERATIONS = [
  'client payment',
  'client adjustment',
  'expense',
  'requisition',
  'wallet settlement',
  'wallet adjustment',
] as const;
type Operation = (typeof OPERATIONS)[number];

describe('Money requests count once', () => {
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

  function send(cookie: string, path: string, body: unknown, key?: string) {
    return harness.app.request(path, {
      method: 'POST',
      headers: {
        cookie,
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        'content-type': 'application/json',
        ...(key === undefined ? {} : { 'idempotency-key': key }),
      },
      body: JSON.stringify(body),
    });
  }

  async function created<T = Record<string, unknown>>(res: Response): Promise<T> {
    expect(res.status, await res.clone().text()).toBe(201);
    return (await res.json()) as T;
  }

  async function errorOf(res: Response) {
    const { error } = ApiErrorSchema.parse(await res.json());
    return { status: res.status, code: error.code, details: error.details };
  }

  /** Rows per table, plus the last number every counter gave out. */
  async function written(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const table of TABLES) {
      const { rows } = await harness.container.db.execute<{ n: number }>(
        sql`select count(*)::int as n from ${sql.identifier(table)}`,
      );
      counts[table] = rows[0]?.n ?? 0;
    }
    const { rows } = await harness.container.db.execute<{ n: number }>(
      sql`select coalesce(sum(last_number), 0)::int as n from numbering_counters`,
    );
    return { ...counts, numbers: rows[0]?.n ?? 0 };
  }

  async function seed() {
    const { authzRepo, tenancyRepo, officeModuleRepo, db } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: 'Acme', slug: 'acme' });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'North',
      slug: 'north',
    });
    await db
      .insert(officeSettings)
      .values({ tenantId: tenant.id, officeId: office.id, currency: 'BDT' });
    for (const moduleKey of ['clients', 'finances', 'wallets', 'expenses'] as const) {
      await officeModuleRepo.enableModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(office.id),
        moduleKey,
        enabledBy: null,
      });
    }

    async function member(name: string, officeRoleId: string) {
      const tenantRole = await authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: null,
        scopeType: 'tenant',
        key: name,
        name,
        permissions: [],
      });
      const membership = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: `${name}@qrew.test`,
        name,
        roleId: tenantRole.id,
      });
      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: office.id,
        membershipId: membership.id,
        roleId: officeRoleId,
      });
      const token = `token-${membership.id}`;
      await tenancyRepo.insertMemberSession({
        tenantId: tenant.id,
        membershipId: membership.id,
        tokenHash: hashMemberToken(token),
        expiresAt: new Date(Date.now() + 60_000),
      });
      return { id: membership.id, cookie: `qrew_member_session=${token}` };
    }

    const base = `/api/v1/tenants/${tenant.id}/offices/${office.id}`;
    const manager = await authzRepo.insertCustomRole({
      tenantId: asTenantId(tenant.id),
      officeId: asOfficeId(office.id),
      scopeType: 'office',
      key: 'manager',
      name: 'manager',
      permissions: [
        'office.finance.ledger.record_payment',
        'office.finance.ledger.adjust',
        'office.expense.create',
        'office.requisition.create',
        'office.wallet.settle',
        'office.wallet.adjust',
        'office.wallet.read_all',
      ],
    });
    const ann = await member('ann', roles.office_owner);
    const ben = await member('ben', manager.id);
    const id = async (path: string, body: unknown) =>
      (await created<{ id: string }>(await send(ann.cookie, `${base}${path}`, body))).id;
    const clientId = await id('/commerce/customers', { name: 'Client' });
    const methodId = await id('/finances/payment-methods', { name: 'Hand to hand' });
    const categoryId = await id('/expense-categories', { name: 'Fuel', token: 'FUEL' });
    const walletId = await id('/wallets', { ownerMembershipId: ann.id, name: 'Ann' });
    const paidOn = getTodayDateString();

    const requests: Record<Operation, { path: string; body: Record<string, unknown> }> = {
      'client payment': {
        path: `/finances/clients/${clientId}/payments`,
        body: { amountMinor: 500, paidOn, methodId },
      },
      'client adjustment': {
        path: `/finances/clients/${clientId}/adjustments`,
        body: { amountMinor: 500, reason: 'Fix' },
      },
      expense: {
        path: '/expenses',
        body: { categoryId, clientId, amountMinor: 500, description: 'Diesel' },
      },
      requisition: { path: '/requisitions', body: { amountMinor: 500, purpose: 'Trip' } },
      'wallet settlement': {
        path: `/wallets/${walletId}/settlements`,
        body: { kind: 'reimbursement', amountMinor: 500 },
      },
      'wallet adjustment': {
        path: `/wallets/${walletId}/adjustments`,
        body: { amountMinor: 500, reason: 'Fix' },
      },
    };
    const post = (
      operation: Operation,
      key?: string,
      change: Record<string, unknown> = {},
      cookie = ann.cookie,
    ) => {
      const { path, body } = requests[operation];
      return send(cookie, `${base}${path}`, { ...body, ...change }, key);
    };
    return { tenant, base, ann, ben, clientId, post, id };
  }

  describe('happy paths', () => {
    it.each(OPERATIONS)('records one %s for the same request sent twice', async (operation) => {
      const { post } = await seed();
      const before = await written();
      const first = await created(await post(operation, 'form-1'));
      const once = await written();
      expect(once).not.toEqual(before);
      const second = await created(await post(operation, 'form-1'));
      expect(second).toEqual(first);
      expect(await written()).toEqual(once);
    });
  });

  describe('edge cases', () => {
    it.each(OPERATIONS)('records one %s for ten requests at the same moment', async (operation) => {
      const { post } = await seed();
      const before = await written();
      const answers = await Promise.all(
        Array.from({ length: 10 }, async () => created(await post(operation, 'form-1'))),
      );
      for (const answer of answers) expect(answer).toEqual(answers[0]);
      const once = await written();
      // A second form adds one record. The ten must have added the same, not ten times that.
      await created(await post(operation, 'form-2'));
      const twice = await written();
      for (const [name, count] of Object.entries(once)) {
        // The first expense or requisition also opens a wallet, and audits it.
        const opensWallet = operation === 'expense' || operation === 'requisition';
        if (opensWallet && (name === 'wallets' || name === 'audit_logs')) continue;
        expect(count - (before[name] ?? 0), name).toBe((twice[name] ?? 0) - count);
      }
    });

    it('records two payments of the same amount with different keys', async () => {
      const { post } = await seed();
      const first = await created<{ payment: object }>(await post('client payment', 'form-1'));
      const second = await created<{ payment: object }>(await post('client payment', 'form-2'));
      expect(second.payment).not.toEqual(first.payment);
    });

    it('still records every request that sends no key', async () => {
      const { post } = await seed();
      const before = await written();
      await created(await post('client payment'));
      await created(await post('client payment'));
      expect((await written()).numbers).toBe((before.numbers ?? 0) + 2);
    });

    it('replays a payment in another currency than the office uses', async () => {
      const { post } = await seed();
      const usd = { currency: 'USD' };
      const first = await created(await post('client payment', 'form-1', usd));
      const second = await created(await post('client payment', 'form-1', usd));
      expect(second).toEqual(first);
      expect(PaymentResultDtoSchema.parse(second).payment.currency).toBe('USD');
      const fix = await created(await post('client adjustment', 'form-1', usd));
      expect(LedgerEntryDtoSchema.parse(fix).currency).toBe('USD');
    });

    it('keeps the same key apart between two offices of one person', async () => {
      const { tenant, base, ann } = await seed();
      const { authzRepo, tenancyRepo, officeModuleRepo } = harness.container;
      const roles = await authzRepo.ensureSystemRolesSeeded();
      const south = await tenancyRepo.insertOffice({
        tenantId: tenant.id,
        name: 'South',
        slug: 'south',
      });
      await officeModuleRepo.enableModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(south.id),
        moduleKey: 'wallets',
        enabledBy: null,
      });
      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: south.id,
        membershipId: ann.id,
        roleId: roles.office_owner,
      });
      const body = { amountMinor: 500, purpose: 'Trip' };
      const ids = new Set<unknown>();
      for (const office of [base, `/api/v1/tenants/${tenant.id}/offices/${south.id}`]) {
        ids.add(
          (await created(await send(ann.cookie, `${office}/requisitions`, body, 'form-1'))).id,
        );
      }
      expect(ids.size).toBe(2);
    });

    it('keeps the same key apart between operations', async () => {
      const { post } = await seed();
      const before = await written();
      for (const operation of OPERATIONS) await created(await post(operation, 'form-1'));
      const after = await written();
      const added = Object.fromEntries(
        Object.entries(after).map(([name, count]) => [name, count - (before[name] ?? 0)]),
      );
      expect(added).toMatchObject({
        payments: 1,
        ledger_entries: 2,
        expenses: 1,
        requisitions: 1,
        wallet_transactions: 3,
      });
    });
  });

  describe('error cases', () => {
    it('gives no stored answer to someone who lost access', async () => {
      const { tenant, post, ben } = await seed();
      const { authzRepo, tenancyRepo } = harness.container;
      const operations = ['wallet settlement', 'wallet adjustment'] as const;
      for (const operation of operations) {
        await created(await post(operation, 'form-1', {}, ben.cookie));
      }
      const [office] = await tenancyRepo.listOfficesByTenant(tenant.id);
      if (!office) throw new Error('no office');
      const giveRole = async (key: string, permissions: string[]) => {
        const role = await authzRepo.insertCustomRole({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(office.id),
          scopeType: 'office',
          key,
          name: key,
          permissions,
        });
        await tenancyRepo.insertOfficeAssignment({
          tenantId: tenant.id,
          officeId: office.id,
          membershipId: ben.id,
          roleId: role.id,
        });
      };

      await giveRole('own-only', ['office.wallet.settle', 'office.wallet.adjust']);
      for (const operation of operations) {
        const answer = await errorOf(await post(operation, 'form-1', {}, ben.cookie));
        expect(answer).toMatchObject({ status: 404, code: 'WALLET_NOT_FOUND' });
      }
      await giveRole('nothing', []);
      for (const operation of operations) {
        expect((await post(operation, 'form-1', {}, ben.cookie)).status).toBe(403);
      }
    });

    it('refuses a key reused for another wallet', async () => {
      const { post, id, base, ann, ben } = await seed();
      await created(await post('wallet adjustment', 'form-1'));
      const other = await id('/wallets', { ownerMembershipId: ben.id, name: 'Ben' });
      const body = { amountMinor: 500, reason: 'Fix' };
      const res = await send(ann.cookie, `${base}/wallets/${other}/adjustments`, body, 'form-1');
      expect(await errorOf(res)).toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    });

    it.each(OPERATIONS)('refuses a %s that reuses a key with another amount', async (operation) => {
      const { post } = await seed();
      await created(await post(operation, 'form-1'));
      const once = await written();
      const reused = await errorOf(await post(operation, 'form-1', { amountMinor: 700 }));
      expect(reused).toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
      expect(await written()).toEqual(once);
    });

    it('refuses a key reused for another client', async () => {
      const { post, id, base, ann, clientId } = await seed();
      await created(await post('client adjustment', 'form-1'));
      const other = await id('/commerce/customers', { name: 'Other' });
      expect(other).not.toBe(clientId);
      const res = await send(
        ann.cookie,
        `${base}/finances/clients/${other}/adjustments`,
        { amountMinor: 500, reason: 'Fix' },
        'form-1',
      );
      expect(await errorOf(res)).toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    });

    it.each(OPERATIONS)("never answers a %s with another person's", async (operation) => {
      const { post, ben } = await seed();
      const anns = await created(await post(operation, 'form-1'));
      const bens = await created(await post(operation, 'form-1', {}, ben.cookie));
      expect(JSON.stringify(anns)).not.toContain(ben.id);
      expect(JSON.stringify(bens)).toContain(ben.id);
    });

    it('leaves the key free when the request fails', async () => {
      const { post } = await seed();
      const missing = { methodId: '019535d9-3df7-79fb-b466-fa907fa17f10' };
      expect((await post('client payment', 'form-1', missing)).status).toBe(404);
      expect((await post('client payment', 'form-1', { amountMinor: -1 })).status).toBe(422);
      await created(await post('client payment', 'form-1'));
    });

    it('refuses a payment dated tomorrow and accepts it again dated today', async () => {
      const { post } = await seed();
      const paidOn = addCalendarDays(getTodayDateString(), 1);
      const refused = await errorOf(await post('client payment', 'form-1', { paidOn }));
      expect(refused).toMatchObject({
        status: 422,
        details: [{ field: 'paidOn', code: 'date_in_future' }],
      });
      await created(await post('client payment', 'form-1'));
    });

    it('refuses a key with a space or over 255 characters', async () => {
      const { post } = await seed();
      for (const key of ['form 1', 'x'.repeat(256)]) {
        expect((await post('expense', key)).status).toBe(422);
      }
    });
  });
});
