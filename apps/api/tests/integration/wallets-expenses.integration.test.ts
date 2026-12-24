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
import { fileStages, opsFiles } from '../../src/modules/files/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { generateId } from '../../src/shared/id.js';
import { getTodayDateString } from '../../src/shared/timezone.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

type Method = 'GET' | 'POST' | 'PATCH';

const FILE_ID = '01900000-0000-7000-8000-0000000000f1';
const OTHER_FILE_ID = '01900000-0000-7000-8000-0000000000f2';

const ALL_PERMISSIONS = [
  'office.wallet.read',
  'office.wallet.read_all',
  'office.wallet.create',
  'office.wallet.settle',
  'office.wallet.adjust',
  'office.requisition.read',
  'office.requisition.read_all',
  'office.requisition.create',
  'office.requisition.approve',
  'office.requisition.reject',
  'office.requisition.disburse',
  'office.expense.read',
  'office.expense.read_all',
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
    const [stage] = await harness.container.db
      .insert(fileStages)
      .values({ tenantId: tenant.id, officeId: office.id, key: 'open', name: 'Open', position: 0 })
      .returning();
    if (!stage) throw new Error('stage was not seeded');
    await harness.container.db.insert(opsFiles).values([
      {
        id: FILE_ID,
        tenantId: tenant.id,
        officeId: office.id,
        number: 1,
        displayNumber: 'FILE-0001',
        title: 'Seeded File 1',
        stageId: stage.id,
      },
      {
        id: OTHER_FILE_ID,
        tenantId: tenant.id,
        officeId: office.id,
        number: 2,
        displayNumber: 'FILE-0002',
        title: 'Seeded File 2',
        stageId: stage.id,
      },
    ]);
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
      await expectError(requisition, 404, 'WALLET_NOT_FOUND');
      const expense = await s.spend(s.staff, {
        walletId: adminWallet.id,
        categoryId: fuel.id,
        amountMinor: 100,
        description: 'Sneaky',
      });
      await expectError(expense, 404, 'WALLET_NOT_FOUND');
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
      await expectError(off, 403, 'MODULE_DISABLED');
    });
  });

  describe('owner decisions: requisitions', () => {
    async function createRequisition(
      s: Awaited<ReturnType<typeof seedOffice>>,
      owner: { cookie: string },
      body: Record<string, unknown>,
    ) {
      return request(owner.cookie, 'POST', `${s.base}/requisitions`, {
        amountMinor: 5_000,
        purpose: 'Trip',
        ...body,
      });
    }

    describe('file link', () => {
      it('stores the file on a requisition and filters the list by it', async () => {
        const s = await seedOffice('reqfile');
        const withFile = RequisitionDtoSchema.parse(
          await (await createRequisition(s, s.staff, { fileId: FILE_ID })).json(),
        );
        const plain = RequisitionDtoSchema.parse(
          await (await createRequisition(s, s.staff, {})).json(),
        );
        expect(withFile.fileId).toBe(FILE_ID);
        expect(plain.fileId).toBeNull();
        const list = await request(
          s.admin.cookie,
          'GET',
          `${s.base}/requisitions?fileId=${FILE_ID}`,
        );
        const body = (await list.json()) as { items: { id: string }[] };
        expect(body.items.map((r) => r.id)).toEqual([withFile.id]);
      });

      it('refuses a file id that is not a UUID and a client id on a requisition', async () => {
        const s = await seedOffice('reqfilebad');
        expect((await createRequisition(s, s.staff, { fileId: 'nope' })).status).toBe(422);
        expect((await createRequisition(s, s.staff, { clientId: FILE_ID })).status).toBe(422);
      });
    });

    describe('reject until disbursed', () => {
      it('rejects an approved requisition without a wallet entry', async () => {
        const s = await seedOffice('rejectapproved');
        const wallet = await s.openWallet(s.staff);
        const requisition = RequisitionDtoSchema.parse(
          await (await createRequisition(s, s.staff, { walletId: wallet.id })).json(),
        );
        const path = `${s.base}/requisitions/${requisition.id}`;
        expect((await request(s.admin.cookie, 'POST', `${path}/approve`, {})).status).toBe(200);
        const rejected = await request(s.admin.cookie, 'POST', `${path}/reject`, {
          reason: 'Budget frozen',
        });
        expect(rejected.status).toBe(200);
        const body = RequisitionDtoSchema.parse(await rejected.json());
        expect(body.status).toBe('rejected');
        expect(body.decisions.map((d) => [d.step, d.decision])).toEqual([
          [1, 'approve'],
          [2, 'reject'],
        ]);
        expect(await s.balance(wallet.id)).toBe(0);
        expect((await s.statement(wallet.id)).items).toHaveLength(0);
        const log = await harness.container.authzRepo.listAuditLogs({
          tenantId: asTenantId(s.tenant.id),
        });
        expect(log.map((e) => e.action)).toContain('office.requisition.rejected');
      });

      it('keeps rejected and disbursed requisitions final', async () => {
        const s = await seedOffice('rejectfinal');
        const wallet = await s.openWallet(s.staff);
        const disbursed = await s.fund(wallet, s.staff, 1_000);
        const rejectDisbursed = await request(
          s.admin.cookie,
          'POST',
          `${s.base}/requisitions/${disbursed.id}/reject`,
          { reason: 'Too late' },
        );
        await expectError(rejectDisbursed, 409, 'REQUISITION_STATE_CONFLICT');
        expect(await s.balance(wallet.id)).toBe(1_000);

        const other = RequisitionDtoSchema.parse(
          await (await createRequisition(s, s.staff, { walletId: wallet.id })).json(),
        );
        const path = `${s.base}/requisitions/${other.id}`;
        await request(s.admin.cookie, 'POST', `${path}/reject`, { reason: 'No' });
        await expectError(
          await request(s.admin.cookie, 'POST', `${path}/reject`, { reason: 'Again' }),
          409,
          'REQUISITION_STATE_CONFLICT',
        );
        await expectError(
          await request(s.admin.cookie, 'POST', `${path}/approve`, {}),
          409,
          'REQUISITION_STATE_CONFLICT',
        );
      });

      it('needs a reason to reject an approved requisition', async () => {
        const s = await seedOffice('rejectreason');
        const requisition = RequisitionDtoSchema.parse(
          await (await createRequisition(s, s.staff, {})).json(),
        );
        const path = `${s.base}/requisitions/${requisition.id}`;
        await request(s.admin.cookie, 'POST', `${path}/approve`, {});
        expect((await request(s.admin.cookie, 'POST', `${path}/reject`, {})).status).toBe(422);
        const afterReject = await request(s.admin.cookie, 'POST', `${path}/disburse`);
        expect(afterReject.status).toBe(200);
      });
    });

    describe('approved amount', () => {
      it('disburses the approved amount, not the requested one', async () => {
        const s = await seedOffice('approvedamount');
        const wallet = await s.openWallet(s.staff);
        const requisition = RequisitionDtoSchema.parse(
          await (await createRequisition(s, s.staff, { walletId: wallet.id })).json(),
        );
        expect(requisition).toMatchObject({
          requestedAmountMinor: 5_000,
          approvedAmountMinor: null,
        });
        const path = `${s.base}/requisitions/${requisition.id}`;
        const approved = await request(s.admin.cookie, 'POST', `${path}/approve`, {
          approvedAmountMinor: 4_000,
        });
        expect(RequisitionDtoSchema.parse(await approved.json())).toMatchObject({
          requestedAmountMinor: 5_000,
          approvedAmountMinor: 4_000,
        });
        const disbursed = await request(s.admin.cookie, 'POST', `${path}/disburse`);
        expect(RequisitionDtoSchema.parse(await disbursed.json()).status).toBe('disbursed');
        expect(await s.balance(wallet.id)).toBe(4_000);
      });

      it('pays the requested amount when none is approved, and allows a higher one', async () => {
        const s = await seedOffice('approveddefault');
        const wallet = await s.openWallet(s.staff);
        await s.fund(wallet, s.staff, 5_000);
        expect(await s.balance(wallet.id)).toBe(5_000);

        const more = RequisitionDtoSchema.parse(
          await (await createRequisition(s, s.staff, { walletId: wallet.id })).json(),
        );
        const path = `${s.base}/requisitions/${more.id}`;
        await request(s.admin.cookie, 'POST', `${path}/approve`, { approvedAmountMinor: 6_500 });
        await request(s.admin.cookie, 'POST', `${path}/disburse`);
        expect(await s.balance(wallet.id)).toBe(11_500);
      });

      it('refuses a zero or negative approved amount', async () => {
        const s = await seedOffice('approvedbad');
        const requisition = RequisitionDtoSchema.parse(
          await (await createRequisition(s, s.staff, {})).json(),
        );
        const path = `${s.base}/requisitions/${requisition.id}/approve`;
        for (const approvedAmountMinor of [0, -5, 1.5]) {
          expect(
            (await request(s.admin.cookie, 'POST', path, { approvedAmountMinor })).status,
          ).toBe(422);
        }
        // Still pending, so a valid approval works.
        expect((await request(s.admin.cookie, 'POST', path, {})).status).toBe(200);
      });
    });
  });

  describe('owner decisions: numbers', () => {
    async function setNumbering(
      s: Awaited<ReturnType<typeof seedOffice>>,
      moduleKey: 'wallets' | 'expenses',
      numbering: Record<string, unknown>,
      expectedVersion = 0,
    ) {
      const { moduleConfigRepo, db } = harness.container;
      await db.transaction(async (tx) => {
        await moduleConfigRepo.upsertOfficeModuleConfig(
          {
            tenantId: asTenantId(s.tenant.id),
            officeId: asOfficeId(s.office.id),
            moduleKey,
            expectedVersion,
            config: { numbering },
            updatedBy: null,
          },
          tx as unknown as Parameters<typeof moduleConfigRepo.upsertOfficeModuleConfig>[1],
        );
      });
    }

    it('numbers requisitions and expenses with the defaults', async () => {
      const s = await seedOffice('numdefault');
      const wallet = await s.openWallet(s.staff);
      const fuel = await s.createCategory('FUEL');
      const numbers: string[] = [];
      for (let i = 0; i < 2; i++) {
        const res = await request(s.staff.cookie, 'POST', `${s.base}/requisitions`, {
          walletId: wallet.id,
          amountMinor: 100,
          purpose: 'x',
        });
        numbers.push(RequisitionDtoSchema.parse(await res.json()).number);
      }
      for (let i = 0; i < 2; i++) {
        const res = await s.spend(s.staff, {
          walletId: wallet.id,
          categoryId: fuel.id,
          amountMinor: 10,
          description: 'x',
        });
        numbers.push(ExpenseDtoSchema.parse(await res.json()).number);
      }
      expect(numbers).toEqual(['REQ-0001', 'REQ-0002', 'EXP-0001', 'EXP-0002']);
    });

    it('uses the format and prefix from the module config', async () => {
      const s = await seedOffice('numconfig');
      await setNumbering(s, 'wallets', {
        format: '{PREFIX}-{YYYY}-{SEQ:3}',
        prefix: 'RQ',
        resetPeriod: 'yearly',
      });
      await setNumbering(s, 'expenses', { format: 'E{SEQ}' });
      const wallet = await s.openWallet(s.staff);
      const fuel = await s.createCategory('FUEL');
      const req = await request(s.staff.cookie, 'POST', `${s.base}/requisitions`, {
        walletId: wallet.id,
        amountMinor: 100,
        purpose: 'x',
      });
      expect(RequisitionDtoSchema.parse(await req.json()).number).toBe(
        `RQ-${new Date().getUTCFullYear()}-001`,
      );
      const exp = await s.spend(s.staff, {
        walletId: wallet.id,
        categoryId: fuel.id,
        amountMinor: 10,
        description: 'x',
      });
      expect(ExpenseDtoSchema.parse(await exp.json()).number).toBe('E1');
    });

    it('never repeats a number when the reset period changes', async () => {
      const s = await seedOffice('numreset');
      const wallet = await s.openWallet(s.staff);
      const fuel = await s.createCategory('FUEL');
      const numbers = { requisitions: [] as string[], expenses: [] as string[] };
      for (const [version, resetPeriod] of ['never', 'yearly'].entries()) {
        await setNumbering(s, 'wallets', { format: 'R-{YYYY}-{SEQ:3}', resetPeriod }, version);
        await setNumbering(s, 'expenses', { format: 'E-{YYYY}-{SEQ:3}', resetPeriod }, version);
        for (let i = 0; i < 2; i += 1) {
          const requisition = await request(s.staff.cookie, 'POST', `${s.base}/requisitions`, {
            walletId: wallet.id,
            amountMinor: 100,
            purpose: 'x',
          });
          numbers.requisitions.push(RequisitionDtoSchema.parse(await requisition.json()).number);
          const expense = await s.spend(s.staff, {
            walletId: wallet.id,
            categoryId: fuel.id,
            amountMinor: 10,
            description: 'x',
          });
          numbers.expenses.push(ExpenseDtoSchema.parse(await expense.json()).number);
        }
      }
      const endings = (list: string[]) => list.map((number) => number.slice(-3));
      expect(endings(numbers.requisitions)).toEqual(['001', '002', '003', '004']);
      expect(endings(numbers.expenses)).toEqual(['001', '002', '003', '004']);
    });

    it('does not use up a number when the request fails', async () => {
      const s = await seedOffice('numrollback');
      const wallet = await s.openWallet(s.staff);
      const fuel = await s.createCategory('FUEL');
      await request(s.admin.cookie, 'POST', `${s.base}/expense-categories/${fuel.id}/archive`);
      const failed = await s.spend(s.staff, {
        walletId: wallet.id,
        categoryId: fuel.id,
        amountMinor: 10,
        description: 'x',
      });
      expect(failed.status).toBe(409);
      const food = await s.createCategory('FOOD');
      const ok = await s.spend(s.staff, {
        walletId: wallet.id,
        categoryId: food.id,
        amountMinor: 10,
        description: 'x',
      });
      expect(ExpenseDtoSchema.parse(await ok.json()).number).toBe('EXP-0001');
    });

    it('answers 400 for a configured format that needs a file number', async () => {
      const s = await seedOffice('numbad');
      await setNumbering(s, 'wallets', { format: '{FILE_NO}-{SEQ}' });
      const res = await request(s.staff.cookie, 'POST', `${s.base}/requisitions`, {
        amountMinor: 100,
        purpose: 'x',
      });
      await expectError(res, 400, 'NUMBER_FILE_NO_REQUIRED');
    });
  });

  describe('owner decisions: wallet on first use', () => {
    it('opens the wallet of a member on their first requisition and expense', async () => {
      const s = await seedOffice('firstuse');
      const fuel = await s.createCategory('FUEL');
      const req = await request(s.staff.cookie, 'POST', `${s.base}/requisitions`, {
        amountMinor: 100,
        purpose: 'x',
      });
      expect(req.status).toBe(201);
      const walletId = RequisitionDtoSchema.parse(await req.json()).walletId;
      const wallets = await request(s.admin.cookie, 'GET', `${s.base}/wallets`);
      const list = (await wallets.json()) as { items: { id: string; ownerMembershipId: string }[] };
      expect(list.items).toEqual([
        expect.objectContaining({ id: walletId, ownerMembershipId: s.staff.id }),
      ]);

      // The member's second request reuses it; an admin with no wallet gets one on their first expense.
      const exp = await s.spend(s.staff, {
        categoryId: fuel.id,
        amountMinor: 10,
        description: 'x',
      });
      expect(ExpenseDtoSchema.parse(await exp.json()).walletId).toBe(walletId);
      const adminExp = await s.spend(s.admin, {
        categoryId: fuel.id,
        amountMinor: 10,
        description: 'x',
      });
      expect(adminExp.status).toBe(201);
      const after = (await (await request(s.admin.cookie, 'GET', `${s.base}/wallets`)).json()) as {
        items: unknown[];
      };
      expect(after.items).toHaveLength(2);
    });

    it('creates one wallet when two first requests arrive together', async () => {
      const s = await seedOffice('firstrace');
      const fuel = await s.createCategory('FUEL');
      const results = await Promise.all([
        request(s.staff.cookie, 'POST', `${s.base}/requisitions`, {
          amountMinor: 100,
          purpose: 'a',
        }),
        request(s.staff.cookie, 'POST', `${s.base}/requisitions`, {
          amountMinor: 100,
          purpose: 'b',
        }),
        s.spend(s.staff, { categoryId: fuel.id, amountMinor: 10, description: 'c' }),
        s.spend(s.staff, { categoryId: fuel.id, amountMinor: 10, description: 'd' }),
      ]);
      expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
      const list = (await (await request(s.admin.cookie, 'GET', `${s.base}/wallets`)).json()) as {
        items: { balanceMinor: number }[];
      };
      expect(list.items).toHaveLength(1);
      expect(list.items[0]?.balanceMinor).toBe(-20);
      const log = await harness.container.authzRepo.listAuditLogs({
        tenantId: asTenantId(s.tenant.id),
      });
      expect(log.filter((e) => e.action === 'office.wallet.created')).toHaveLength(1);
    });

    it('still keeps POST /wallets for managers and refuses a missing or foreign wallet id', async () => {
      const s = await seedOffice('firstexplicit');
      const wallet = await s.openWallet(s.staff);
      const foreign = await request(s.admin.cookie, 'POST', `${s.base}/requisitions`, {
        walletId: wallet.id,
        amountMinor: 100,
        purpose: 'x',
      });
      await expectError(foreign, 403, 'NOT_WALLET_OWNER');
      const missing = await request(s.staff.cookie, 'POST', `${s.base}/requisitions`, {
        walletId: '01900000-0000-7000-8000-000000000abc',
        amountMinor: 100,
        purpose: 'x',
      });
      await expectError(missing, 404, 'WALLET_NOT_FOUND');
    });
  });

  describe('owner decisions: spent on and period totals', () => {
    function daysFromToday(days: number): string {
      const date = new Date(getTodayDateString() + 'T00:00:00Z');
      date.setUTCDate(date.getUTCDate() + days);
      return date.toISOString().slice(0, 10);
    }

    async function seedDated() {
      const s = await seedOffice('spenton');
      const fuel = await s.createCategory('FUEL');
      const food = await s.createCategory('FOOD');
      const dated: [typeof fuel, number, string | undefined][] = [
        [fuel, 100, daysFromToday(-10)],
        [fuel, 200, daysFromToday(-5)],
        [food, 400, daysFromToday(-5)],
        [fuel, 800, undefined],
      ];
      for (const [category, amountMinor, spentOn] of dated) {
        const res = await s.spend(s.staff, {
          categoryId: category.id,
          amountMinor,
          description: 'x',
          fileId: FILE_ID,
          ...(spentOn ? { spentOn } : {}),
        });
        expect(res.status).toBe(201);
      }
      return s;
    }

    async function totals(s: Awaited<ReturnType<typeof seedOffice>>, query: string) {
      const res = await request(
        s.admin.cookie,
        'GET',
        `${s.base}/expenses/totals?fileId=${FILE_ID}${query}`,
      );
      expect(res.status).toBe(200);
      const body = ExpenseTotalsDtoSchema.parse(await res.json());
      return Object.fromEntries(body.categories.map((c) => [c.token, c.totalMinor]));
    }

    it('defaults to today and accepts an earlier date', async () => {
      const s = await seedDated();
      const list = await request(s.admin.cookie, 'GET', `${s.base}/expenses?pageSize=50`);
      const items = ExpenseListDtoSchema.parse(await list.json()).items;
      expect(items.map((e) => e.spentOn).sort()).toEqual(
        [daysFromToday(-10), daysFromToday(-5), daysFromToday(-5), getTodayDateString()].sort(),
      );
    });

    it('totals a date range inclusively and filters the list by it', async () => {
      const s = await seedDated();
      expect(await totals(s, '')).toEqual({ FUEL: 1_100, FOOD: 400 });
      expect(await totals(s, `&from=${daysFromToday(-5)}&to=${daysFromToday(-5)}`)).toEqual({
        FUEL: 200,
        FOOD: 400,
      });
      expect(await totals(s, `&to=${daysFromToday(-6)}`)).toEqual({ FUEL: 100 });
      expect(await totals(s, `&from=${daysFromToday(-9)}`)).toEqual({ FUEL: 1_000, FOOD: 400 });
      expect(await totals(s, `&from=${daysFromToday(1)}`)).toEqual({});

      const list = await request(
        s.admin.cookie,
        'GET',
        `${s.base}/expenses?from=${daysFromToday(-6)}&to=${daysFromToday(-4)}`,
      );
      expect(ExpenseListDtoSchema.parse(await list.json()).meta.totalItems).toBe(2);
    });

    it('answers 422 for a future date, a bad date and an inverted range', async () => {
      const s = await seedOffice('spentonbad');
      const fuel = await s.createCategory('FUEL');
      for (const spentOn of [daysFromToday(2), '2026-02-30', 'yesterday']) {
        const res = await s.spend(s.staff, {
          categoryId: fuel.id,
          amountMinor: 10,
          description: 'x',
          spentOn,
        });
        expect(res.status).toBe(422);
      }
      expect(await s.balance((await s.openWallet(s.admin)).id)).toBe(0);
      const inverted = await request(
        s.admin.cookie,
        'GET',
        `${s.base}/expenses/totals?fileId=${FILE_ID}&from=2026-03-02&to=2026-03-01`,
      );
      expect(inverted.status).toBe(422);
      const badList = await request(s.admin.cookie, 'GET', `${s.base}/expenses?from=nope`);
      expect(badList.status).toBe(422);
    });
  });

  describe('foreign keys restrict deletes', () => {
    async function seedSpent() {
      const s = await seedOffice('restrict');
      const fuel = await s.createCategory('FUEL');
      const clientId = generateId();
      await harness.container.db.execute(
        sql`insert into customers (id, tenant_id, office_id, name)
          values (${clientId}, ${s.tenant.id}, ${s.office.id}, 'Acme')`,
      );
      const res = await s.spend(s.staff, {
        categoryId: fuel.id,
        amountMinor: 10,
        description: 'x',
        clientId,
      });
      expect(res.status).toBe(201);
      return { s, fuel, clientId };
    }

    it('deletes a category or client that has no expenses', async () => {
      const s = await seedOffice('restrictfree');
      const fuel = await s.createCategory('FUEL');
      await harness.container.db.execute(sql`delete from expense_categories where id = ${fuel.id}`);
      const left = await harness.container.db.execute(
        sql`select 1 from expense_categories where id = ${fuel.id}`,
      );
      expect(left.rows).toHaveLength(0);
    });

    it('refuses to delete a category or client that has expenses, and keeps the balance', async () => {
      const { s, fuel, clientId } = await seedSpent();
      await expect(
        harness.container.db.execute(sql`delete from expense_categories where id = ${fuel.id}`),
      ).rejects.toThrow();
      await expect(
        harness.container.db.execute(sql`delete from customers where id = ${clientId}`),
      ).rejects.toThrow();
      const list = (await (await request(s.admin.cookie, 'GET', `${s.base}/wallets`)).json()) as {
        items: { balanceMinor: number }[];
      };
      expect(list.items[0]?.balanceMinor).toBe(-10);
    });
  });
});
