import {
  ApiErrorSchema,
  ExpenseListDtoSchema,
  type GroupTotalDto,
  GroupTotalListDtoSchema,
  PaymentListDtoSchema,
  RequisitionListDtoSchema,
  WalletListDtoSchema,
} from '@qrew/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { asOfficeId, asTenantId, type TenantId } from '../../src/modules/authz/index.js';
import { customers, officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import { fileStages, opsFiles } from '../../src/modules/files/infrastructure/schema.js';
import { paymentMethods, payments } from '../../src/modules/finances/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import {
  expenseCategories,
  expenses,
  requisitions,
  wallets,
  walletTransactions,
} from '../../src/modules/wallets/infrastructure/schema.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

const STAFF = ['office.wallet.read', 'office.requisition.read', 'office.expense.read'];
const LISTS = ['expenses', 'requisitions', 'wallets', 'finances/payments'] as const;
const GROUPED = ['expenses', 'requisitions', 'finances/payments'] as const;

type List = (typeof LISTS)[number];
type Params = Record<string, string | number>;

/** Sorting, filtering and group totals over whole lists: expenses, requisitions, wallets, payments. */
describe('Money lists', () => {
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

  /** An office with an owner, Ann and Ben (own money only), two clients, two files, two categories. */
  async function seed(officeSlug = 'north', inTenant?: { readonly id: TenantId }) {
    const { authzRepo, tenancyRepo, officeModuleRepo, db } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant =
      inTenant ??
      (await tenancyRepo.insertTenant({ name: officeSlug, slug: `tenant-${officeSlug}` }));
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: officeSlug,
      slug: officeSlug,
    });
    const ref = { tenantId: asTenantId(tenant.id), officeId: asOfficeId(office.id) };
    await db.insert(officeSettings).values({ ...ref, currency: 'BDT' });
    for (const moduleKey of ['clients', 'finances', 'wallets', 'expenses'] as const) {
      await officeModuleRepo.enableModule({ ...ref, moduleKey, enabledBy: null });
    }
    const base = `/api/v1/tenants/${tenant.id}/offices/${office.id}`;
    const tenantRole = await authzRepo.insertCustomRole({
      tenantId: ref.tenantId,
      officeId: null,
      scopeType: 'tenant',
      key: `nobody-${officeSlug}`,
      name: `Nobody ${officeSlug}`,
      permissions: [],
    });
    const staffRole = await authzRepo.insertCustomRole({
      ...ref,
      scopeType: 'office',
      key: 'staff',
      name: 'Staff',
      permissions: STAFF,
    });

    async function member(name: string, roleId: string) {
      const membership = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: `${name}@${officeSlug}.test`,
        name,
        roleId: tenantRole.id,
      });
      await tenancyRepo.insertOfficeAssignment({ ...ref, membershipId: membership.id, roleId });
      const token = `token-${membership.id}`;
      await tenancyRepo.insertMemberSession({
        tenantId: tenant.id,
        membershipId: membership.id,
        tokenHash: hashMemberToken(token),
        expiresAt: new Date(Date.now() + 60_000),
      });
      const [wallet] = await db
        .insert(wallets)
        .values({ ...ref, ownerMembershipId: membership.id, name: `${name} wallet` })
        .returning();
      if (!wallet) throw new Error('wallet was not seeded');
      return { id: membership.id, walletId: wallet.id, cookie: `qrew_member_session=${token}` };
    }

    const owner = await member('Olga', roles.office_owner);
    const ann = await member('Ann', staffRole.id);
    const ben = await member('Ben', staffRole.id);
    const [zed, abe] = await db
      .insert(customers)
      .values([
        { ...ref, name: 'Zed Trading' },
        { ...ref, name: 'Abe 100% Cotton' },
      ])
      .returning();
    const [fuel, food] = await db
      .insert(expenseCategories)
      .values([
        { ...ref, name: 'Fuel', token: 'FUEL' },
        { ...ref, name: 'Food', token: 'FOOD' },
      ])
      .returning();
    const [stage] = await db
      .insert(fileStages)
      .values({ ...ref, key: 'open', name: 'Open', position: 0 })
      .returning();
    const [method] = await db
      .insert(paymentMethods)
      .values({ ...ref, name: 'Cash', sortOrder: 0 })
      .returning();
    if (!zed || !abe || !fuel || !food || !stage || !method) throw new Error('seed failed');
    const [file] = await db
      .insert(opsFiles)
      .values({ ...ref, number: 1, displayNumber: 'F-1', title: 'Visa', stageId: stage.id })
      .returning();
    if (!file) throw new Error('file was not seeded');

    let next = 0;
    const number = (prefix: string) => `${prefix}-${String(++next).padStart(4, '0')}`;
    const voided = { status: 'voided' as const, voidReason: 'Twice', voidedAt: new Date() };

    const addExpenses = (rows: Partial<typeof expenses.$inferInsert>[]) =>
      db
        .insert(expenses)
        .values(
          rows.map((row) => ({
            ...ref,
            number: number('EXP'),
            walletId: ann.walletId,
            categoryId: fuel.id,
            amountMinor: 100,
            description: 'Diesel',
            spentOn: '2026-03-10',
            ...row,
          })),
        )
        .returning();
    const addRequisitions = (rows: Partial<typeof requisitions.$inferInsert>[]) =>
      db
        .insert(requisitions)
        .values(
          rows.map((row) => ({
            ...ref,
            number: number('REQ'),
            walletId: ann.walletId,
            requestedBy: ann.id,
            requestedAmountMinor: 100,
            purpose: 'Trip',
            ...row,
          })),
        )
        .returning();
    const addPayments = (rows: Partial<typeof payments.$inferInsert>[]) =>
      db
        .insert(payments)
        .values(
          rows.map((row) => ({
            ...ref,
            number: number('MR'),
            clientId: zed.id,
            amountMinor: 100,
            paidOn: '2026-03-10',
            methodId: method.id,
            methodName: 'Cash',
            ...row,
          })),
        )
        .returning();
    const credit = (walletId: string, amountMinor: number) =>
      db.insert(walletTransactions).values({
        ...ref,
        walletId,
        kind: 'adjustment',
        amountMinor,
        balanceAfterMinor: amountMinor,
        reason: 'Seed',
      });

    return {
      tenant,
      ref,
      base,
      owner,
      ann,
      ben,
      zed,
      abe,
      fuel,
      food,
      file,
      method,
      voided,
      addExpenses,
      addRequisitions,
      addPayments,
      credit,
    };
  }
  type Seeded = Awaited<ReturnType<typeof seed>>;
  type Person = Seeded['owner'];

  function send(s: Seeded, person: Person, path: string, params: Params = {}) {
    const query = new URLSearchParams(
      Object.entries(params).map(([key, value]): [string, string] => [key, String(value)]),
    );
    return harness.app.request(`${s.base}/${path}?${query}`, {
      headers: { cookie: person.cookie },
    });
  }

  async function read<T extends z.ZodType>(schema: T, res: Response): Promise<z.output<T>> {
    expect(res.status, await res.clone().text()).toBe(200);
    return schema.parse(await res.json());
  }

  const SCHEMAS = {
    expenses: ExpenseListDtoSchema,
    requisitions: RequisitionListDtoSchema,
    wallets: WalletListDtoSchema,
    'finances/payments': PaymentListDtoSchema,
  } as const;

  async function ids(s: Seeded, person: Person, list: List, params: Params = {}) {
    const page = await read(SCHEMAS[list], await send(s, person, list, params));
    const items = page.items as readonly { readonly id: string }[];
    return { ids: items.map((item) => item.id), total: page.meta.totalItems };
  }

  async function groups(s: Seeded, person: Person, list: List, params: Params) {
    const res = await send(s, person, `${list}/group-totals`, params);
    return read(GroupTotalListDtoSchema, res);
  }

  /** `label: count, sums`, short enough to compare whole answers. */
  const brief = (items: readonly GroupTotalDto[]) =>
    items.map(
      ({ label, count, totals }) =>
        `${label}: ${count}, ${totals.map((t) => `${t.totalMinor} ${t.currency}`).join(' + ')}`,
    );

  const idsOf = (rows: readonly { readonly id: string }[]) => rows.map((row) => row.id);

  describe('happy paths', () => {
    it('finds the largest of 60 expenses on page 1', async () => {
      const s = await seed();
      const amounts = Array.from({ length: 60 }, (_, i) => ((i * 37) % 60) + 1);
      await s.addExpenses(amounts.map((amountMinor) => ({ amountMinor })));

      const res = await send(s, s.owner, 'expenses', { sort: 'amount', order: 'desc' });
      const page = await read(ExpenseListDtoSchema, res);
      expect(page.meta).toMatchObject({ totalItems: 60, pageSize: 25 });
      expect(page.items.map((item) => item.amountMinor)).toEqual(
        Array.from({ length: 25 }, (_, i) => 60 - i),
      );
    });

    it('keeps the order of today without the new parameters', async () => {
      const s = await seed();
      const spent = await s.addExpenses([{ spentOn: '2026-03-09' }, { spentOn: '2026-03-01' }]);
      const asked = await s.addRequisitions([{}, {}]);
      const [older, newer, sameDay] = idsOf(
        await s.addPayments([
          { paidOn: '2026-01-01' },
          { paidOn: '2026-02-01' },
          { paidOn: '2026-01-01' },
        ]),
      );

      expect((await ids(s, s.owner, 'expenses')).ids).toEqual(idsOf(spent).reverse());
      expect((await ids(s, s.owner, 'requisitions')).ids).toEqual(idsOf(asked).reverse());
      expect((await ids(s, s.owner, 'wallets')).ids).toEqual([
        s.owner.walletId,
        s.ann.walletId,
        s.ben.walletId,
      ]);
      expect((await ids(s, s.owner, 'finances/payments')).ids).toEqual([newer, sameDay, older]);
    });

    it('sorts every list by every column, both ways', async () => {
      const s = await seed();
      const [e1, e2] = idsOf(
        await s.addExpenses([
          { number: 'A', spentOn: '2026-01-01', amountMinor: 1, categoryId: s.food.id },
          { number: 'B', spentOn: '2026-01-02', amountMinor: 2, ...s.voided },
        ]),
      );
      const [r1, r2] = idsOf(
        await s.addRequisitions([
          { number: 'A', requestedAmountMinor: 1, status: 'approved' },
          { number: 'B', requestedAmountMinor: 2, status: 'pending' },
        ]),
      );
      const [p1, p2] = idsOf(
        await s.addPayments([
          { clientId: s.abe.id, amountMinor: 1, paidOn: '2026-01-01' },
          { clientId: s.zed.id, amountMinor: 2, paidOn: '2026-01-02' },
        ]),
      );
      await s.credit(s.ann.walletId, 50);
      await s.credit(s.ben.walletId, -50);
      const { owner, ann, ben } = s;

      const cases: [List, string, (string | undefined)[]][] = [
        ...['created', 'number', 'spentOn', 'amount', 'category', 'status'].map(
          (sort): [List, string, (string | undefined)[]] => ['expenses', sort, [e1, e2]],
        ),
        ...['created', 'number', 'amount', 'status'].map(
          (sort): [List, string, (string | undefined)[]] => ['requisitions', sort, [r1, r2]],
        ),
        ...['created', 'paidOn', 'amount', 'client'].map(
          (sort): [List, string, (string | undefined)[]] => ['finances/payments', sort, [p1, p2]],
        ),
        ['wallets', 'created', [owner.walletId, ann.walletId, ben.walletId]],
        ['wallets', 'name', [ann.walletId, ben.walletId, owner.walletId]],
        ['wallets', 'balance', [ben.walletId, owner.walletId, ann.walletId]],
      ];
      for (const [list, sort, ascending] of cases) {
        const up = await ids(s, owner, list, { sort, order: 'asc' });
        expect(up.ids, `${list} by ${sort}`).toEqual(ascending);
        const down = await ids(s, owner, list, { sort, order: 'desc' });
        expect(down.ids, `${list} by ${sort}, descending`).toEqual([...ascending].reverse());
      }
    });

    it('searches the number, the text and the names of a row', async () => {
      const s = await seed();
      const [e1, e2, e3] = idsOf(
        await s.addExpenses([
          { number: 'EXP-77', clientId: s.zed.id },
          { description: 'Lunch for 77 guests', walletId: s.ben.walletId },
          {},
        ]),
      );
      const [r1, r2] = idsOf(
        await s.addRequisitions([{ purpose: 'Embassy fee' }, { walletId: s.ben.walletId }]),
      );
      const [p1, p2, p3] = idsOf(
        await s.addPayments([
          { reference: 'TRX9' },
          { note: 'Second half' },
          { clientId: s.abe.id },
        ]),
      );
      const cases: [List, string, (string | undefined)[]][] = [
        ['expenses', '77', [e2, e1]],
        ['expenses', 'zed', [e1]],
        ['expenses', 'BEN WALL', [e2]],
        ['expenses', 'diesel', [e3, e1]],
        ['requisitions', 'embassy', [r1]],
        ['requisitions', 'ben', [r2]],
        ['finances/payments', 'trx9', [p1]],
        ['finances/payments', 'half', [p2]],
        ['finances/payments', 'abe', [p3]],
        ['wallets', 'ann', [s.ann.walletId]],
      ];
      for (const [list, search, expected] of cases) {
        const found = await ids(s, s.owner, list, { search });
        expect(found, `${list}: ${search}`).toEqual({ ids: expected, total: expected.length });
      }
    });

    it('groups expenses so the parts add up to the filtered list', async () => {
      const s = await seed();
      await s.addExpenses([
        { amountMinor: 100 },
        { amountMinor: 250, categoryId: s.food.id, clientId: s.zed.id, spentOn: '2026-04-01' },
        { amountMinor: 50, walletId: s.ben.walletId, fileId: s.file.id },
        { amountMinor: 9_000, spentOn: '2025-01-01' },
      ]);
      const filter = { from: '2026-01-01' };
      const by = async (groupBy: string) =>
        brief((await groups(s, s.owner, 'expenses', { ...filter, groupBy })).items);

      expect(await by('category')).toEqual(['Food: 1, 250 BDT', 'Fuel: 2, 150 BDT']);
      expect(await by('month')).toEqual(['2026-04: 1, 250 BDT', '2026-03: 2, 150 BDT']);
      expect(await by('wallet')).toEqual(['Ann wallet: 2, 350 BDT', 'Ben wallet: 1, 50 BDT']);
      expect(await by('client')).toEqual(['Zed Trading: 1, 250 BDT', 'null: 2, 150 BDT']);
      expect(await by('file')).toEqual(['F-1 Visa: 1, 50 BDT', 'null: 2, 350 BDT']);
      expect(await by('status')).toEqual(['recorded: 3, 400 BDT']);
    });

    it('groups requisitions by the requested amount, and payments', async () => {
      const s = await seed();
      await s.addRequisitions([
        { requestedAmountMinor: 100, approvedAmountMinor: 70, status: 'approved' },
        { requestedAmountMinor: 200, fileId: s.file.id, walletId: s.ben.walletId },
      ]);
      await s.addPayments([
        { amountMinor: 10, clientId: s.abe.id, fileId: s.file.id },
        { amountMinor: 20, paidOn: '2026-05-05' },
      ]);
      const by = async (list: List, groupBy: string) =>
        brief((await groups(s, s.owner, list, { groupBy })).items);

      expect(await by('requisitions', 'status')).toEqual([
        'approved: 1, 100 BDT',
        'pending: 1, 200 BDT',
      ]);
      expect(await by('requisitions', 'file')).toEqual([
        'F-1 Visa: 1, 200 BDT',
        'null: 1, 100 BDT',
      ]);
      expect(await by('requisitions', 'wallet')).toEqual([
        'Ann wallet: 1, 100 BDT',
        'Ben wallet: 1, 200 BDT',
      ]);
      expect(await by('finances/payments', 'client')).toEqual([
        'Abe 100% Cotton: 1, 10 BDT',
        'Zed Trading: 1, 20 BDT',
      ]);
      expect(await by('finances/payments', 'month')).toEqual([
        '2026-05: 1, 20 BDT',
        '2026-03: 1, 10 BDT',
      ]);
      expect(await by('finances/payments', 'file')).toEqual([
        'F-1 Visa: 1, 10 BDT',
        'null: 1, 20 BDT',
      ]);
    });
  });

  describe('edge cases', () => {
    it('pages through equal values in id order, every row once', async () => {
      const s = await seed();
      const seven = Array.from({ length: 7 }, () => ({}));
      const rows = {
        expenses: idsOf(await s.addExpenses(seven)),
        requisitions: idsOf(await s.addRequisitions(seven)),
        'finances/payments': idsOf(await s.addPayments(seven)),
      };
      for (const [list, sort] of [
        ['expenses', 'amount'],
        ['expenses', 'category'],
        ['requisitions', 'status'],
        ['finances/payments', 'client'],
        ['finances/payments', 'paidOn'],
      ] as const) {
        for (const order of ['asc', 'desc']) {
          const seen: string[] = [];
          for (const page of [1, 2, 3]) {
            seen.push(...(await ids(s, s.owner, list, { sort, order, page, pageSize: 3 })).ids);
          }
          const expected = order === 'asc' ? rows[list] : [...rows[list]].reverse();
          expect(seen, `${list} by ${sort} ${order}`).toEqual(expected);
        }
      }
      const balances: string[] = [];
      for (const page of [1, 2, 3]) {
        const params = { sort: 'balance', order: 'desc', page, pageSize: 1 };
        balances.push(...(await ids(s, s.owner, 'wallets', params)).ids);
      }
      expect(new Set(balances).size).toBe(3);
    });

    it('gives one sum per currency and never adds them together', async () => {
      const s = await seed();
      await s.addPayments([
        { amountMinor: 100 },
        { amountMinor: 5, currency: 'USD' },
        { amountMinor: 7, currency: 'USD', ...s.voided },
      ]);
      const byClient = await groups(s, s.owner, 'finances/payments', { groupBy: 'client' });
      expect(brief(byClient.items)).toEqual(['Zed Trading: 3, 100 BDT + 5 USD']);
      expect(byClient.meta.totalItems).toBe(1);

      const usd = { groupBy: 'client', currency: 'USD' };
      const onlyUsd = await groups(s, s.owner, 'finances/payments', usd);
      expect(brief(onlyUsd.items)).toEqual(['Zed Trading: 2, 5 USD']);
    });

    it('counts voided rows without summing them, like the payment totals', async () => {
      const s = await seed();
      await s.addExpenses([{ amountMinor: 100 }, { amountMinor: 900, ...s.voided }]);
      await s.addPayments([{ amountMinor: 100 }, { amountMinor: 900, ...s.voided }]);
      for (const list of ['expenses', 'finances/payments'] as const) {
        const { items } = await groups(s, s.owner, list, { groupBy: 'status' });
        expect(brief(items), list).toEqual(['recorded: 1, 100 BDT', 'voided: 1, 0 BDT']);
      }
      const res = await send(s, s.owner, 'finances/payments');
      expect((await read(PaymentListDtoSchema, res)).totals).toEqual([
        { currency: 'BDT', totalMinor: 100 },
      ]);
    });

    it('pages through groups and keeps two clients with one name apart', async () => {
      const s = await seed();
      const [twin] = await harness.container.db
        .insert(customers)
        .values({ ...s.ref, name: 'Zed Trading' })
        .returning();
      await s.addExpenses([{ clientId: s.zed.id }, { clientId: twin?.id }, {}]);
      const seen: (string | null)[] = [];
      for (const page of [1, 2, 3]) {
        const answer = await groups(s, s.owner, 'expenses', {
          groupBy: 'client',
          page,
          pageSize: 1,
        });
        expect(answer.meta).toEqual({ page, pageSize: 1, totalItems: 3, totalPages: 3 });
        seen.push(...answer.items.map((item) => item.key));
      }
      expect(new Set(seen.slice(0, 2))).toEqual(new Set([s.zed.id, twin?.id]));
      expect(seen[2]).toBeNull();
      const past = await groups(s, s.owner, 'expenses', { groupBy: 'client', page: 9 });
      expect(past).toMatchObject({ items: [], meta: { totalItems: 3 } });
    });

    it('answers no groups for an empty list', async () => {
      const s = await seed();
      for (const list of GROUPED) {
        const answer = await groups(s, s.owner, list, { groupBy: 'month' });
        expect(answer, list).toMatchObject({ items: [], meta: { totalItems: 0, totalPages: 0 } });
      }
    });

    it('filters by amount and balance, both ends included', async () => {
      const s = await seed();
      const [, e2, e3] = idsOf(
        await s.addExpenses([{ amountMinor: 1 }, { amountMinor: 2 }, { amountMinor: 3 }]),
      );
      const range = { minAmountMinor: 2, maxAmountMinor: 3 };
      expect(await ids(s, s.owner, 'expenses', range)).toEqual({ ids: [e3, e2], total: 2 });
      expect((await ids(s, s.owner, 'expenses', { minAmountMinor: 3 })).ids).toEqual([e3]);

      await s.credit(s.ann.walletId, -50);
      await s.credit(s.ben.walletId, 20);
      const negative = await ids(s, s.owner, 'wallets', { maxBalanceMinor: -1 });
      expect(negative).toEqual({ ids: [s.ann.walletId], total: 1 });
      const empty = await ids(s, s.owner, 'wallets', { minBalanceMinor: 0, maxBalanceMinor: 0 });
      expect(empty).toEqual({ ids: [s.owner.walletId], total: 1 });
    });

    it('reads the day and month of creation in office time', async () => {
      const s = await seed();
      // 18:00 UTC is midnight in Dhaka.
      const [march, april] = idsOf(
        await s.addRequisitions([
          { createdAt: new Date('2026-03-31T17:59:59Z') },
          { createdAt: new Date('2026-03-31T18:00:00Z') },
        ]),
      );
      const on = (day: string) =>
        ids(s, s.owner, 'requisitions', { createdFrom: day, createdTo: day });
      expect((await on('2026-03-31')).ids).toEqual([march]);
      expect((await on('2026-04-01')).ids).toEqual([april]);
      const { items } = await groups(s, s.owner, 'requisitions', { groupBy: 'month' });
      expect(brief(items)).toEqual(['2026-04: 1, 100 BDT', '2026-03: 1, 100 BDT']);
    });

    it('reads wildcards in a search as plain text', async () => {
      const s = await seed();
      const [, percent] = idsOf(await s.addPayments([{}, { clientId: s.abe.id }]));
      expect((await ids(s, s.owner, 'finances/payments', { search: '0%' })).ids).toEqual([percent]);
      expect((await ids(s, s.owner, 'finances/payments', { search: '_' })).ids).toEqual([]);
    });
  });

  describe('error cases', () => {
    it('shows a person limited to their own records only their own rows and totals', async () => {
      const s = await seed();
      const [mine] = idsOf(
        await s.addExpenses([{ amountMinor: 1 }, { amountMinor: 900, walletId: s.ben.walletId }]),
      );
      const [asked] = idsOf(
        await s.addRequisitions([
          { requestedAmountMinor: 2 },
          // Paid into Ann's wallet, but Ben asked for it.
          { requestedAmountMinor: 900, requestedBy: s.ben.id },
        ]),
      );
      const own = { expenses: [mine, '1'], requisitions: [asked, '2'] } as const;
      for (const list of ['expenses', 'requisitions'] as const) {
        const [id, sum] = own[list];
        const sorted = await ids(s, s.ann, list, { sort: 'amount', order: 'desc' });
        expect(sorted, list).toEqual({ ids: [id], total: 1 });
        const all = list === 'expenses' ? ['category', 'client', 'file'] : ['file'];
        for (const groupBy of [...all, 'month', 'status', 'wallet']) {
          const { items, meta } = await groups(s, s.ann, list, { groupBy });
          expect(meta.totalItems, `${list} by ${groupBy}`).toBe(1);
          expect(items[0], `${list} by ${groupBy}`).toMatchObject({
            count: 1,
            totals: [{ currency: 'BDT', totalMinor: Number(sum) }],
          });
        }
        // Neither the colleague's wallet id nor a search for their name opens a way around it.
        const attempts: Params[] = [{ walletId: s.ben.walletId }, { search: 'Ben' }];
        for (const params of attempts) {
          expect((await ids(s, s.ann, list, params)).total).toBe(0);
          const answer = await groups(s, s.ann, list, { ...params, groupBy: 'wallet' });
          expect(answer.items).toEqual([]);
        }
      }
      const wallet = await ids(s, s.ann, 'wallets', { sort: 'balance', minBalanceMinor: -9_999 });
      expect(wallet).toEqual({ ids: [s.ann.walletId], total: 1 });
    });

    it('returns nothing for the ids or names of another office', async () => {
      const s = await seed();
      // One office of the same tenant, one of another tenant.
      for (const other of [await seed('south', s.tenant), await seed('elsewhere')]) {
        await other.addExpenses([{ clientId: other.zed.id, fileId: other.file.id }]);
        await other.addRequisitions([{ fileId: other.file.id }]);
        await other.addPayments([{ fileId: other.file.id }]);
        await other.credit(other.ann.walletId, 5);
        const attempts: Params[] = [{ fileId: other.file.id }, { search: 'zed' }, {}];
        for (const list of GROUPED) {
          for (const params of attempts) {
            expect((await ids(s, s.owner, list, params)).total, list).toBe(0);
            const answer = await groups(s, s.owner, list, { ...params, groupBy: 'month' });
            expect(answer.items, list).toEqual([]);
          }
        }
        expect((await ids(s, s.owner, 'wallets', { sort: 'balance' })).total).toBe(3);
        for (const path of [...LISTS, ...GROUPED.map((list) => `${list}/group-totals`)]) {
          const res = await send(other, s.owner, path, { groupBy: 'month' });
          expect([401, 403, 404], `${path}: ${res.status}`).toContain(res.status);
        }
      }
    });

    it('refuses an unknown sort, order or group, and a range the wrong way round', async () => {
      const s = await seed();
      const lists = LISTS.flatMap((list): [string, Params][] => [
        [list, { sort: 'secret' }],
        [list, { sort: 'created', order: 'up' }],
        [list, { createdFrom: '2026-02-02', createdTo: '2026-02-01' }],
        [list, { createdFrom: '2026-02-31' }],
      ]);
      const grouped = GROUPED.flatMap((list): [string, Params][] => [
        [`${list}/group-totals`, {}],
        [`${list}/group-totals`, { groupBy: 'secret' }],
        [`${list}/group-totals`, { groupBy: 'month', minAmountMinor: 2, maxAmountMinor: 1 }],
        [list, { minAmountMinor: 'lots' }],
      ]);
      const more: [string, Params][] = [
        ['wallets', { minBalanceMinor: 5, maxBalanceMinor: -5 }],
        ['expenses/group-totals', { groupBy: 'month', from: '2026-02-02', to: '2026-02-01' }],
        ['requisitions/group-totals', { groupBy: 'client' }],
      ];
      for (const [path, params] of [...lists, ...grouped, ...more]) {
        const res = await send(s, s.owner, path, params);
        expect(res.status, `${path} ${JSON.stringify(params)}`).toBe(422);
        expect(ApiErrorSchema.parse(await res.json()).error.code).toBe('VALIDATION_ERROR');
      }
    });

    it('needs the permission of the list for its group totals', async () => {
      const s = await seed();
      const res = await send(s, s.ann, 'finances/payments/group-totals', { groupBy: 'client' });
      expect(res.status).toBe(403);
      const signedOut = { ...s.ann, cookie: '' };
      for (const list of GROUPED) {
        const answer = await send(s, signedOut, `${list}/group-totals`, { groupBy: 'month' });
        expect(answer.status, list).toBe(401);
      }
    });
  });
});
