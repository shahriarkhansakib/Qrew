import {
  ApiErrorSchema,
  ExpenseCategoryDtoSchema,
  ExpenseDtoSchema,
  ExpenseListDtoSchema,
  ExpenseTotalsDtoSchema,
  RequisitionDtoSchema,
  WalletDtoSchema,
  WalletStatementDtoSchema,
  WalletTransactionDtoSchema,
} from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { generateId } from '../../src/shared/id.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

type Method = 'GET' | 'POST' | 'PATCH';

const FILE_ID = '01900000-0000-7000-8000-0000000000f1';
const OTHER_FILE_ID = '01900000-0000-7000-8000-0000000000f2';

const ALL_PERMISSIONS = [
  'office.wallet.read',
  'office.wallet.create',
  'office.wallet.settle',
  'office.wallet.adjust',
  'office.requisition.read',
  'office.requisition.create',
  'office.requisition.approve',
  'office.requisition.reject',
  'office.requisition.disburse',
  'office.expense.read',
  'office.expense.create',
  'office.expense.void',
  'office.expense_category.read',
  'office.expense_category.manage',
];

describe('Wallets and expenses', () => {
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
  }

  /** An office with both modules on, plus `/t/{slug}` members holding the given permissions. */
  async function seedOffice(slug: string) {
    const { authzRepo, tenancyRepo, officeModuleRepo } = harness.container;
    await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: slug, slug });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'North',
      slug: 'north',
    });
    for (const moduleKey of ['wallets', 'expenses'] as const) {
      await officeModuleRepo.enableModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(office.id),
        moduleKey,
        enabledBy: null,
      });
    }
    const base = `/api/v1/tenants/${tenant.id}/offices/${office.id}`;

    async function member(name: string, permissions: readonly string[]) {
      const tenantRole = await authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: null,
        scopeType: 'tenant',
        key: `${name}-tenant`,
        name: `${name}-tenant`,
        permissions: [],
      });
      const officeRole = await authzRepo.insertCustomRole({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(office.id),
        scopeType: 'office',
        key: `${name}-office`,
        name: `${name}-office`,
        permissions,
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
        roleId: officeRole.id,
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

    const admin = await member('admin', ALL_PERMISSIONS);
    const staff = await member('staff', [
      'office.wallet.read',
      'office.requisition.create',
      'office.requisition.read',
      'office.expense.create',
      'office.expense.read',
      'office.expense_category.read',
    ]);

    async function openWallet(owner: { id: string }, name = 'Wallet') {
      const res = await request(admin.cookie, 'POST', `${base}/wallets`, {
        ownerMembershipId: owner.id,
        name,
      });
      expect(res.status).toBe(201);
      return WalletDtoSchema.parse(await res.json());
    }

    async function createCategory(token: string, name = token) {
      const res = await request(admin.cookie, 'POST', `${base}/expense-categories`, {
        name,
        token,
      });
      expect(res.status).toBe(201);
      return ExpenseCategoryDtoSchema.parse(await res.json());
    }

    /** Requisition → approve → disburse, leaving `amountMinor` in the wallet. */
    async function fund(wallet: { id: string }, owner: { cookie: string }, amountMinor: number) {
      const created = await request(owner.cookie, 'POST', `${base}/requisitions`, {
        walletId: wallet.id,
        amountMinor,
        purpose: 'Field work',
      });
      expect(created.status).toBe(201);
      const requisition = RequisitionDtoSchema.parse(await created.json());
      expect(
        (await request(admin.cookie, 'POST', `${base}/requisitions/${requisition.id}/approve`, {}))
          .status,
      ).toBe(200);
      const disbursed = await request(
        admin.cookie,
        'POST',
        `${base}/requisitions/${requisition.id}/disburse`,
      );
      expect(disbursed.status).toBe(200);
      return RequisitionDtoSchema.parse(await disbursed.json());
    }

    async function balance(walletId: string) {
      const res = await request(admin.cookie, 'GET', `${base}/wallets/${walletId}`);
      expect(res.status).toBe(200);
      return WalletDtoSchema.parse(await res.json()).balanceMinor;
    }

    async function spend(
      owner: { cookie: string },
      body: Record<string, unknown>,
    ): Promise<Response> {
      return request(owner.cookie, 'POST', `${base}/expenses`, body);
    }

    async function statement(walletId: string) {
      const res = await request(admin.cookie, 'GET', `${base}/wallets/${walletId}/statement`);
      expect(res.status).toBe(200);
      return WalletStatementDtoSchema.parse(await res.json());
    }

    return {
      tenant,
      office,
      base,
      admin,
      staff,
      member,
      openWallet,
      createCategory,
      fund,
      balance,
      spend,
      statement,
    };
  }

  describe('happy paths', () => {
    it('credits a wallet on requisition → approve → disburse and debits it for an expense', async () => {
      const s = await seedOffice('happy');
      const wallet = await s.openWallet(s.staff);
      expect(wallet.balanceMinor).toBe(0);
      const fuel = await s.createCategory('FUEL');

      const requisition = await s.fund(wallet, s.staff, 50_000);
      expect(requisition.status).toBe('disbursed');
      expect(requisition.decisions.map((d) => d.decision)).toEqual(['approve']);
      expect(await s.balance(wallet.id)).toBe(50_000);

      const res = await s.spend(s.staff, {
        walletId: wallet.id,
        categoryId: fuel.id,
        amountMinor: 12_000,
        description: 'Diesel',
        fileId: FILE_ID,
      });
      expect(res.status).toBe(201);
      const expense = ExpenseDtoSchema.parse(await res.json());
      expect(expense).toMatchObject({ categoryToken: 'FUEL', status: 'recorded', fileId: FILE_ID });
      expect(await s.balance(wallet.id)).toBe(38_000);

      const log = await harness.container.authzRepo.listAuditLogs({
        tenantId: asTenantId(s.tenant.id),
      });
      const actions = log.map((entry) => entry.action);
      expect(actions).toEqual(
        expect.arrayContaining([
          'office.wallet.created',
          'office.requisition.created',
          'office.requisition.approved',
          'office.requisition.disbursed',
          'office.expense.created',
        ]),
      );
    });

    it('lists wallets with their balances', async () => {
      const s = await seedOffice('list');
      const funded = await s.openWallet(s.staff);
      await s.openWallet(s.admin);
      await s.fund(funded, s.staff, 3_000);
      const res = await request(s.admin.cookie, 'GET', `${s.base}/wallets`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { items: { id: string; balanceMinor: number }[] };
      expect(body.items.map((w) => w.balanceMinor).sort()).toEqual([0, 3_000]);
    });

    it('settles a wallet with a return and a reimbursement', async () => {
      const s = await seedOffice('settle');
      const wallet = await s.openWallet(s.staff);
      await s.fund(wallet, s.staff, 10_000);

      const returned = await request(
        s.admin.cookie,
        'POST',
        `${s.base}/wallets/${wallet.id}/settlements`,
        { kind: 'return', amountMinor: 4_000, note: 'Cash back' },
      );
      expect(returned.status).toBe(201);
      expect(WalletTransactionDtoSchema.parse(await returned.json())).toMatchObject({
        kind: 'return',
        amountMinor: -4_000,
        balanceAfterMinor: 6_000,
      });

      const reimbursed = await request(
        s.admin.cookie,
        'POST',
        `${s.base}/wallets/${wallet.id}/settlements`,
        { kind: 'reimbursement', amountMinor: 1_500 },
      );
      expect(reimbursed.status).toBe(201);
      expect(await s.balance(wallet.id)).toBe(7_500);
    });

    it('totals expenses per category for a file and lists them by filter', async () => {
      const s = await seedOffice('totals');
      const wallet = await s.openWallet(s.staff);
      const fuel = await s.createCategory('FUEL');
      const food = await s.createCategory('FOOD');
      await s.fund(wallet, s.staff, 100_000);
      for (const [category, amountMinor, fileId] of [
        [fuel, 1_000, FILE_ID],
        [fuel, 2_500, FILE_ID],
        [food, 700, FILE_ID],
        [fuel, 9_999, OTHER_FILE_ID],
      ] as const) {
        const res = await s.spend(s.staff, {
          walletId: wallet.id,
          categoryId: category.id,
          amountMinor,
          description: 'Cost',
          fileId,
        });
        expect(res.status).toBe(201);
      }

      const totals = await request(
        s.admin.cookie,
        'GET',
        `${s.base}/expenses/totals?fileId=${FILE_ID}`,
      );
      expect(totals.status).toBe(200);
      const body = ExpenseTotalsDtoSchema.parse(await totals.json());
      expect(body.categories.map((c) => [c.token, c.totalMinor])).toEqual([
        ['FOOD', 700],
        ['FUEL', 3_500],
      ]);

      const list = await request(
        s.admin.cookie,
        'GET',
        `${s.base}/expenses?categoryId=${fuel.id}&fileId=${FILE_ID}`,
      );
      expect(ExpenseListDtoSchema.parse(await list.json()).meta.totalItems).toBe(2);
    });

    it('links an expense to a client', async () => {
      const s = await seedOffice('client');
      const wallet = await s.openWallet(s.staff);
      const fuel = await s.createCategory('FUEL');
      const clientId = generateId();
      // A client row, as the commerce module would write it.
      await harness.container.db.execute(
        sql`insert into customers (id, tenant_id, office_id, name)
          values (${clientId}, ${s.tenant.id}, ${s.office.id}, 'Acme')`,
      );
      const res = await s.spend(s.staff, {
        walletId: wallet.id,
        categoryId: fuel.id,
        amountMinor: 100,
        description: 'Visit',
        clientId,
      });
      expect(res.status).toBe(201);
      const list = await request(s.admin.cookie, 'GET', `${s.base}/expenses?clientId=${clientId}`);
      expect(ExpenseListDtoSchema.parse(await list.json()).items).toHaveLength(1);
    });
  });

  describe('edge cases', () => {
    it('lets a wallet go negative and its statement still balances', async () => {
      const s = await seedOffice('negative');
      const wallet = await s.openWallet(s.staff);
      const fuel = await s.createCategory('FUEL');
      await s.fund(wallet, s.staff, 1_000);
      expect(
        (
          await s.spend(s.staff, {
            walletId: wallet.id,
            categoryId: fuel.id,
            amountMinor: 1_800,
            description: 'Overspent',
          })
        ).status,
      ).toBe(201);
      expect(await s.balance(wallet.id)).toBe(-800);

      const reimbursed = await request(
        s.admin.cookie,
        'POST',
        `${s.base}/wallets/${wallet.id}/settlements`,
        { kind: 'reimbursement', amountMinor: 800 },
      );
      expect(reimbursed.status).toBe(201);

      const statement = await s.statement(wallet.id);
      expect(statement.balanceMinor).toBe(0);
      const sum = statement.items.reduce((total, entry) => total + entry.amountMinor, 0);
      expect(sum).toBe(statement.balanceMinor);
      // Newest first: each entry's balance is the one after it, minus its own amount.
      const [latest] = statement.items;
      expect(latest?.balanceAfterMinor).toBe(0);
      expect(statement.items.map((entry) => entry.balanceAfterMinor)).toEqual([0, -800, 1_000]);
    });

    it('reverses a voided expense with its own entry and does not void twice', async () => {
      const s = await seedOffice('void');
      const wallet = await s.openWallet(s.staff);
      const fuel = await s.createCategory('FUEL');
      await s.fund(wallet, s.staff, 5_000);
      const expense = ExpenseDtoSchema.parse(
        await (
          await s.spend(s.staff, {
            walletId: wallet.id,
            categoryId: fuel.id,
            amountMinor: 2_000,
            description: 'Mistake',
            fileId: FILE_ID,
          })
        ).json(),
      );
      expect(await s.balance(wallet.id)).toBe(3_000);

      const voided = await request(
        s.admin.cookie,
        'POST',
        `${s.base}/expenses/${expense.id}/void`,
        {
          reason: 'Wrong file',
        },
      );
      expect(voided.status).toBe(200);
      expect(ExpenseDtoSchema.parse(await voided.json())).toMatchObject({
        status: 'voided',
        voidReason: 'Wrong file',
      });
      expect(await s.balance(wallet.id)).toBe(5_000);

      const statement = await s.statement(wallet.id);
      expect(statement.items.map((entry) => entry.kind)).toEqual([
        'expense_void',
        'expense',
        'disbursement',
      ]);

      const again = await request(s.admin.cookie, 'POST', `${s.base}/expenses/${expense.id}/void`, {
        reason: 'Again',
      });
      await expectError(again, 409, 'EXPENSE_ALREADY_VOIDED');
      expect(await s.balance(wallet.id)).toBe(5_000);

      // A voided expense no longer counts toward the file's totals.
      const totals = await request(
        s.admin.cookie,
        'GET',
        `${s.base}/expenses/totals?fileId=${FILE_ID}`,
      );
      expect(ExpenseTotalsDtoSchema.parse(await totals.json()).categories).toEqual([]);
    });

    it('keeps expense history when a category token is renamed', async () => {
      const s = await seedOffice('rename');
      const wallet = await s.openWallet(s.staff);
      const fuel = await s.createCategory('FUEL');
      await s.fund(wallet, s.staff, 5_000);
      await s.spend(s.staff, {
        walletId: wallet.id,
        categoryId: fuel.id,
        amountMinor: 500,
        description: 'Diesel',
        fileId: FILE_ID,
      });

      const renamed = await request(
        s.admin.cookie,
        'PATCH',
        `${s.base}/expense-categories/${fuel.id}`,
        { token: 'diesel', name: 'Diesel' },
      );
      expect(renamed.status).toBe(200);
      expect(ExpenseCategoryDtoSchema.parse(await renamed.json()).token).toBe('DIESEL');

      const totals = await request(
        s.admin.cookie,
        'GET',
        `${s.base}/expenses/totals?fileId=${FILE_ID}`,
      );
      expect(ExpenseTotalsDtoSchema.parse(await totals.json()).categories).toEqual([
        { categoryId: fuel.id, token: 'DIESEL', name: 'Diesel', totalMinor: 500 },
      ]);
    });

    it('archives a category: old expenses stay, new ones are refused', async () => {
      const s = await seedOffice('archive');
      const wallet = await s.openWallet(s.staff);
      const fuel = await s.createCategory('FUEL');
      for (let i = 0; i < 2; i++) {
        const res = await request(
          s.admin.cookie,
          'POST',
          `${s.base}/expense-categories/${fuel.id}/archive`,
        );
        expect(res.status).toBe(200);
      }
      const res = await s.spend(s.staff, {
        walletId: wallet.id,
        categoryId: fuel.id,
        amountMinor: 1,
        description: 'x',
      });
      await expectError(res, 409, 'CATEGORY_ARCHIVED');
      const log = await harness.container.authzRepo.listAuditLogs({
        tenantId: asTenantId(s.tenant.id),
      });
      expect(log.filter((e) => e.action === 'office.expense_category.archived')).toHaveLength(1);
    });

    it('rejects a requisition and cannot disburse it afterwards', async () => {
      const s = await seedOffice('reject');
      const wallet = await s.openWallet(s.staff);
      const created = await request(s.staff.cookie, 'POST', `${s.base}/requisitions`, {
        walletId: wallet.id,
        amountMinor: 900,
        purpose: 'Trip',
      });
      const requisition = RequisitionDtoSchema.parse(await created.json());
      const rejected = await request(
        s.admin.cookie,
        'POST',
        `${s.base}/requisitions/${requisition.id}/reject`,
        { reason: 'Too much' },
      );
      expect(rejected.status).toBe(200);
      expect(RequisitionDtoSchema.parse(await rejected.json()).status).toBe('rejected');
      const disburse = await request(
        s.admin.cookie,
        'POST',
        `${s.base}/requisitions/${requisition.id}/disburse`,
      );
      await expectError(disburse, 409, 'REQUISITION_STATE_CONFLICT');
      expect(await s.balance(wallet.id)).toBe(0);
    });

    it('disburses a requisition only once', async () => {
      const s = await seedOffice('twice');
      const wallet = await s.openWallet(s.staff);
      const requisition = await s.fund(wallet, s.staff, 2_000);
      const again = await request(
        s.admin.cookie,
        'POST',
        `${s.base}/requisitions/${requisition.id}/disburse`,
      );
      await expectError(again, 409, 'REQUISITION_STATE_CONFLICT');
      expect(await s.balance(wallet.id)).toBe(2_000);
    });

    it('serializes parallel expenses on one wallet', async () => {
      const s = await seedOffice('parallel');
      const wallet = await s.openWallet(s.staff);
      const fuel = await s.createCategory('FUEL');
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          s.spend(s.staff, {
            walletId: wallet.id,
            categoryId: fuel.id,
            amountMinor: 100,
            description: `Cost ${i}`,
          }),
        ),
      );
      expect(results.map((r) => r.status)).toEqual(Array(8).fill(201));
      expect(await s.balance(wallet.id)).toBe(-800);
      const statement = await s.statement(wallet.id);
      expect(statement.items.map((e) => e.balanceAfterMinor)).toEqual([
        -800, -700, -600, -500, -400, -300, -200, -100,
      ]);
    });
  });

  describe('error cases', () => {
    it('answers 409 when disbursing an unapproved requisition', async () => {
      const s = await seedOffice('unapproved');
      const wallet = await s.openWallet(s.staff);
      const created = await request(s.staff.cookie, 'POST', `${s.base}/requisitions`, {
        walletId: wallet.id,
        amountMinor: 500,
        purpose: 'Trip',
      });
      const requisition = RequisitionDtoSchema.parse(await created.json());
      const res = await request(
        s.admin.cookie,
        'POST',
        `${s.base}/requisitions/${requisition.id}/disburse`,
      );
      await expectError(res, 409, 'REQUISITION_STATE_CONFLICT');
    });

    it('answers 403 without the approve, reject or disburse permission', async () => {
      const s = await seedOffice('forbidden');
      const wallet = await s.openWallet(s.staff);
      const created = await request(s.staff.cookie, 'POST', `${s.base}/requisitions`, {
        walletId: wallet.id,
        amountMinor: 500,
        purpose: 'Trip',
      });
      const requisition = RequisitionDtoSchema.parse(await created.json());
      for (const [action, body] of [
        ['approve', {}],
        ['reject', { reason: 'no' }],
        ['disburse', undefined],
      ] as const) {
        const res = await request(
          s.staff.cookie,
          'POST',
          `${s.base}/requisitions/${requisition.id}/${action}`,
          body,
        );
        expect(res.status).toBe(403);
      }

      // Approve and disburse are separate permissions.
      const approver = await s.member('approver', ['office.requisition.approve']);
      const disburser = await s.member('disburser', ['office.requisition.disburse']);
      const path = `${s.base}/requisitions/${requisition.id}`;
      expect((await request(approver.cookie, 'POST', `${path}/disburse`)).status).toBe(403);
      expect((await request(approver.cookie, 'POST', `${path}/approve`, {})).status).toBe(200);
      expect((await request(approver.cookie, 'POST', `${path}/disburse`)).status).toBe(403);
      expect((await request(disburser.cookie, 'POST', `${path}/approve`, {})).status).toBe(403);
      expect((await request(disburser.cookie, 'POST', `${path}/disburse`)).status).toBe(200);
      expect(await s.balance(wallet.id)).toBe(500);
    });

    it('answers 422 for an adjustment without a reason', async () => {
      const s = await seedOffice('reason');
      const wallet = await s.openWallet(s.staff);
      const missing = await request(
        s.admin.cookie,
        'POST',
        `${s.base}/wallets/${wallet.id}/adjustments`,
        { amountMinor: 500 },
      );
      await expectError(missing, 422, 'VALIDATION_ERROR');
      const blank = await request(
        s.admin.cookie,
        'POST',
        `${s.base}/wallets/${wallet.id}/adjustments`,
        { amountMinor: 500, reason: '   ' },
      );
      expect(blank.status).toBe(422);
      expect(await s.balance(wallet.id)).toBe(0);

      const ok = await request(
        s.admin.cookie,
        'POST',
        `${s.base}/wallets/${wallet.id}/adjustments`,
        { amountMinor: -500, reason: 'Counting error' },
      );
      expect(ok.status).toBe(201);
      expect(await s.balance(wallet.id)).toBe(-500);
    });

    it('answers 409 for a duplicate category token, ignoring case', async () => {
      const s = await seedOffice('dup');
      await s.createCategory('FUEL');
      const res = await request(s.admin.cookie, 'POST', `${s.base}/expense-categories`, {
        name: 'Fuel again',
        token: 'fuel',
      });
      await expectError(res, 409, 'CATEGORY_TOKEN_TAKEN');
      const other = await s.createCategory('FOOD');
      const clash = await request(
        s.admin.cookie,
        'PATCH',
        `${s.base}/expense-categories/${other.id}`,
        { token: 'FUEL' },
      );
      await expectError(clash, 409, 'CATEGORY_TOKEN_TAKEN');
    });

    it("refuses to use another member's wallet", async () => {
      const s = await seedOffice('ownwallet');
      const adminWallet = await s.openWallet(s.admin);
      const fuel = await s.createCategory('FUEL');
      const requisition = await request(s.staff.cookie, 'POST', `${s.base}/requisitions`, {
        walletId: adminWallet.id,
        amountMinor: 100,
        purpose: 'Sneaky',
      });
      await expectError(requisition, 403, 'NOT_WALLET_OWNER');
      const expense = await s.spend(s.staff, {
        walletId: adminWallet.id,
        categoryId: fuel.id,
        amountMinor: 100,
        description: 'Sneaky',
      });
      await expectError(expense, 403, 'NOT_WALLET_OWNER');
    });

    it('rejects a second wallet for one member, a non-member owner and unknown ids', async () => {
      const s = await seedOffice('walletcreate');
      await s.openWallet(s.staff);
      const dup = await request(s.admin.cookie, 'POST', `${s.base}/wallets`, {
        ownerMembershipId: s.staff.id,
      });
      await expectError(dup, 409, 'WALLET_EXISTS');
      const stranger = await request(s.admin.cookie, 'POST', `${s.base}/wallets`, {
        ownerMembershipId: '01900000-0000-7000-8000-000000000abc',
      });
      expect(stranger.status).toBe(422);
      const missing = await request(
        s.admin.cookie,
        'GET',
        `${s.base}/wallets/01900000-0000-7000-8000-000000000abc`,
      );
      await expectError(missing, 404, 'WALLET_NOT_FOUND');
    });

    it("does not show another office's wallet and needs the module", async () => {
      const s = await seedOffice('scope');
      const wallet = await s.openWallet(s.staff);
      const other = await harness.container.tenancyRepo.insertOffice({
        tenantId: s.tenant.id,
        name: 'South',
        slug: 'south',
      });
      // Not enabled in South: the permission check comes first, then the module gate.
      const southBase = `/api/v1/tenants/${s.tenant.id}/offices/${other.id}`;
      const res = await request(s.admin.cookie, 'GET', `${southBase}/wallets/${wallet.id}`);
      expect(res.status).toBe(403);

      await harness.container.officeModuleRepo.disableModule(
        { tenantId: asTenantId(s.tenant.id), officeId: asOfficeId(s.office.id) },
        'expenses',
      );
      const off = await request(s.admin.cookie, 'GET', `${s.base}/expense-categories`);
      await expectError(off, 403, 'MODULE_NOT_ENABLED');
    });
  });
});
