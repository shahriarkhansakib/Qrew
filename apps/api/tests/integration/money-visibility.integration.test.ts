import { ApiErrorSchema, type WalletsControls } from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { generateId } from '../../src/shared/id.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const STAFF = [
  'office.wallet.read',
  'office.requisition.read',
  'office.requisition.create',
  'office.expense.read',
  'office.expense.create',
  'office.expense.receipt.read',
  'office.expense.receipt.upload',
  'office.expense.receipt.delete',
];
const READ_ALL = [
  'office.wallet.read_all',
  'office.requisition.read_all',
  'office.expense.read_all',
];
/** May act on money, but sees only their own. */
const ACTOR = [
  ...STAFF,
  'office.wallet.settle',
  'office.wallet.adjust',
  'office.expense.void',
  'office.role.create',
  'office.office_config.read',
  'office.office_config.update',
];
const APPROVER = [
  'office.requisition.read',
  'office.requisition.create',
  'office.requisition.approve',
  'office.requisition.disburse',
];
const PDF = Uint8Array.from('%PDF-1.7 a bill', (char) => char.charCodeAt(0));

interface Member {
  readonly id: string;
  readonly cookie: string;
}
interface Listed {
  items: Record<string, unknown>[];
  meta: { totalItems: number };
}

describe('Who sees whose money', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  beforeEach(async () => {
    await harness.resetDatabase();
    harness.privateStorage.objects.clear();
  });

  afterAll(async () => {
    await harness.close();
  });

  function request(member: Member, method: string, path: string, body?: unknown) {
    return harness.app.request(path, {
      method,
      headers: {
        cookie: member.cookie,
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function ok<T = Record<string, unknown>>(res: Response): Promise<T> {
    expect(res.ok, `${res.status} ${await res.clone().text()}`).toBe(true);
    return (await res.json()) as T;
  }

  async function errorOf(res: Response) {
    const { error } = ApiErrorSchema.parse(await res.json());
    return { status: res.status, code: error.code, message: error.message };
  }

  async function signInPlatformAdmin(): Promise<Member> {
    const { userDirectory, passwordHasher, bootstrapSuperAdmin, db } = harness.container;
    const email = 'admin@qrew.test';
    const password = 'Password#2026!';
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name: 'Admin',
      passwordHash: await passwordHasher.hash(password),
    });
    const res = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: harness.env.WEB_PUBLIC_ORIGIN },
      body: JSON.stringify({ email, password }),
    });
    const jar = new TestCookieJar();
    jar.ingest(res);
    await db.update(authUsers).set({ twoFactorEnabled: true }).where(eq(authUsers.id, user.id));
    await bootstrapSuperAdmin.execute({ email });
    return { id: user.id, cookie: jar.toHeader() };
  }

  async function seed() {
    const { authzRepo, tenancyRepo, officeModuleRepo } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: 'Acme', slug: 'acme' });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'North',
      slug: 'north',
    });
    const ref = { tenantId: asTenantId(tenant.id), officeId: asOfficeId(office.id) };
    for (const moduleKey of ['wallets', 'expenses', 'roles', 'office_config'] as const) {
      await officeModuleRepo.enableModule({ ...ref, moduleKey, enabledBy: null });
    }
    const base = `/api/v1/tenants/${tenant.id}/offices/${office.id}`;
    let platformAdmin: Member | undefined;

    async function officeRole(key: string, permissions: readonly string[]) {
      const role = await authzRepo.insertCustomRole({
        ...ref,
        scopeType: 'office',
        key,
        name: key,
        permissions,
      });
      return role.id;
    }

    async function member(name: string, permissions: readonly string[] | 'owner') {
      const tenantRole = await authzRepo.insertCustomRole({
        tenantId: ref.tenantId,
        officeId: null,
        scopeType: 'tenant',
        key: `${name}-tenant`,
        name: `${name}-tenant`,
        permissions: [],
      });
      const roleId =
        permissions === 'owner'
          ? roles.office_owner
          : await officeRole(`${name}-office`, permissions);
      const membership = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: `${name}@qrew.test`,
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
      return { id: membership.id, cookie: `qrew_member_session=${token}` } satisfies Member;
    }

    const owner = await member('owner', 'owner');
    const ann = await member('ann', STAFF);
    const ben = await member('ben', ACTOR);
    const category = await ok<{ id: string }>(
      await request(owner, 'POST', `${base}/expense-categories`, { name: 'Fuel', token: 'FUEL' }),
    );

    /** A requisition, and an expense with one receipt, all in the member's own wallet. */
    async function moneyOf(person: Member) {
      const requisition = await ok<{ id: string; walletId: string }>(
        await request(person, 'POST', `${base}/requisitions`, {
          amountMinor: 900,
          purpose: 'Trip',
        }),
      );
      const expense = await ok<{ id: string }>(
        await request(person, 'POST', `${base}/expenses`, {
          categoryId: category.id,
          amountMinor: 500,
          description: 'Diesel',
        }),
      );
      const receipts = `${base}/expenses/${expense.id}/receipts`;
      const { storageKey } = await ok<{ storageKey: string }>(
        await request(person, 'POST', `${receipts}/upload-url`, {
          contentType: 'application/pdf',
          bytes: PDF.length,
        }),
      );
      harness.privateStorage.put(
        storageKey,
        { contentType: 'application/pdf', bytes: PDF.length },
        PDF,
      );
      const receipt = await ok<{ id: string }>(
        await request(person, 'POST', receipts, { storageKey }),
      );
      return {
        walletId: requisition.walletId,
        requisitionId: requisition.id,
        expenseId: expense.id,
        receiptId: receipt.id,
      };
    }

    async function savePlatformConfig(config: object) {
      const path = `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules/wallets/config`;
      platformAdmin ??= await signInPlatformAdmin();
      const { version } = await ok<{ version: number }>(await request(platformAdmin, 'GET', path));
      const res = await request(platformAdmin, 'PUT', path, { expectedVersion: version, config });
      return ok<{ config: object }>(res);
    }

    const setControls = (controls: WalletsControls) => savePlatformConfig({ controls });

    async function counts(person: Member) {
      const result: Record<string, number> = {};
      for (const kind of ['wallets', 'expenses', 'requisitions']) {
        const { items, meta } = await ok<Listed>(await request(person, 'GET', `${base}/${kind}`));
        expect(items).toHaveLength(meta.totalItems);
        result[kind] = meta.totalItems;
      }
      return result;
    }

    async function decide(person: Member, id: string, action: string, body: object = {}) {
      return ok<Record<string, unknown>>(
        await request(person, 'POST', `${base}/requisitions/${id}/${action}`, body),
      );
    }

    return {
      tenant,
      ref,
      base,
      owner,
      ann,
      ben,
      category,
      member,
      moneyOf,
      setControls,
      savePlatformConfig,
      counts,
      decide,
    };
  }

  describe('happy paths', () => {
    it('shows staff their own money and nothing of a colleague', async () => {
      const s = await seed();
      const own = await s.moneyOf(s.ann);
      await s.moneyOf(s.ben);

      expect(await s.counts(s.ann)).toEqual({ wallets: 1, expenses: 1, requisitions: 1 });
      const wallet = await ok(await request(s.ann, 'GET', `${s.base}/wallets/${own.walletId}`));
      expect(wallet).toMatchObject({ ownerMembershipId: s.ann.id, balanceMinor: -500 });
      const expense = `${s.base}/expenses/${own.expenseId}/receipts`;
      for (const path of [
        `${s.base}/wallets/${own.walletId}/statement`,
        expense,
        `${expense}/${own.receiptId}/link`,
      ]) {
        expect((await request(s.ann, 'GET', path)).status, path).toBe(200);
      }
    });

    it("shows a manager with the read_all keys everyone's money", async () => {
      const s = await seed();
      const own = await s.moneyOf(s.ann);
      await s.moneyOf(s.ben);
      const manager = await s.member('manager', [...ACTOR, ...READ_ALL]);

      expect(await s.counts(manager)).toEqual({ wallets: 2, expenses: 2, requisitions: 2 });
      const settled = await request(
        manager,
        'POST',
        `${s.base}/wallets/${own.walletId}/settlements`,
        { kind: 'reimbursement', amountMinor: 500 },
      );
      expect(settled.status).toBe(201);
      const link = `${s.base}/expenses/${own.expenseId}/receipts/${own.receiptId}/link`;
      expect((await request(manager, 'GET', link)).status).toBe(200);
      const voided = await request(manager, 'POST', `${s.base}/expenses/${own.expenseId}/void`, {
        reason: 'Twice',
      });
      expect(voided.status).toBe(200);
    });

    it('flags a self-approval and an approval above the request while the switches are on', async () => {
      const s = await seed();
      await s.setControls({ flagSelfApproval: true, flagApprovalAboveRequest: true });
      const boss = await s.member('boss', APPROVER);
      const mine = await ok<{ id: string }>(
        await request(boss, 'POST', `${s.base}/requisitions`, { amountMinor: 100, purpose: 'Me' }),
      );
      const { requisitionId } = await s.moneyOf(s.ann);

      expect(await s.decide(boss, mine.id, 'approve', { approvedAmountMinor: 150 })).toMatchObject({
        decidedByRequester: true,
        approvedAboveRequest: true,
      });
      expect(await s.decide(boss, requisitionId, 'approve')).toMatchObject({
        decidedByRequester: false,
        approvedAboveRequest: false,
      });
      const { items } = await ok<Listed>(await request(boss, 'GET', `${s.base}/requisitions`));
      expect(items.map((r) => [r.id, r.decidedByRequester])).toEqual(
        expect.arrayContaining([
          [mine.id, true],
          [requisitionId, false],
        ]),
      );
    });

    it('flags a requester who only paid out their own request', async () => {
      const s = await seed();
      await s.setControls({ flagSelfApproval: true });
      const boss = await s.member('boss', APPROVER);
      const mine = await ok<{ id: string }>(
        await request(boss, 'POST', `${s.base}/requisitions`, { amountMinor: 100, purpose: 'Me' }),
      );
      expect(await s.decide(s.owner, mine.id, 'approve')).toMatchObject({
        decidedByRequester: false,
      });
      const paid = await s.decide(boss, mine.id, 'disburse');
      expect(paid).toMatchObject({ decidedByRequester: true });
      expect(paid).not.toHaveProperty('approvedAboveRequest');
    });
  });

  describe('edge cases', () => {
    it('leaves only the Office Owner seeing everyone while own money only is on', async () => {
      const s = await seed();
      const own = await s.moneyOf(s.ann);
      const manager = await s.member('manager', [...ACTOR, ...READ_ALL]);
      const boss = await s.member('boss', APPROVER);
      await s.moneyOf(manager);
      const grantsOf = async (person: Member) => {
        const { grants } = await ok<{
          grants: { scope: { type: string }; permissions: string[] }[];
        }>(await request(person, 'GET', '/api/v1/t/acme/me/access'));
        const office = grants.find((grant) => grant.scope.type === 'office');
        return READ_ALL.filter((key) => office?.permissions.includes(key));
      };
      expect(await grantsOf(manager)).toEqual(READ_ALL);

      await s.setControls({ ownMoneyOnly: true });

      expect(await s.counts(manager)).toEqual({ wallets: 1, expenses: 1, requisitions: 2 });
      expect(await s.counts(s.owner)).toEqual({ wallets: 2, expenses: 2, requisitions: 2 });
      const colleague = await request(manager, 'GET', `${s.base}/wallets/${own.walletId}`);
      expect(colleague.status).toBe(404);
      const receipts = `/expenses/${own.expenseId}/receipts`;
      for (const [method, path, body] of [
        ['POST', `/wallets/${own.walletId}/settlements`, { kind: 'return', amountMinor: 1 }],
        ['POST', `/expenses/${own.expenseId}/void`, { reason: 'x' }],
        ['GET', `${receipts}/${own.receiptId}/link`, undefined],
        ['DELETE', `${receipts}/${own.receiptId}`, undefined],
      ] as const) {
        expect((await request(manager, method, `${s.base}${path}`, body)).status, path).toBe(404);
      }
      const requests = await ok<Listed>(await request(boss, 'GET', `${s.base}/requisitions`));
      expect(requests.meta.totalItems).toBe(2);
      expect((await s.decide(boss, own.requisitionId, 'approve')).status).toBe('approved');
      expect(await grantsOf(manager)).toEqual(['office.requisition.read_all']);
      expect(await grantsOf(s.owner)).toEqual(READ_ALL);

      await s.setControls({ ownMoneyOnly: false });
      expect(await s.counts(manager)).toEqual({ wallets: 2, expenses: 2, requisitions: 2 });
    });

    it('leaves the flags out while the switches are off, and still audits the facts', async () => {
      const s = await seed();
      const boss = await s.member('boss', APPROVER);
      const mine = await ok<{ id: string }>(
        await request(boss, 'POST', `${s.base}/requisitions`, { amountMinor: 100, purpose: 'Me' }),
      );
      const approved = await s.decide(boss, mine.id, 'approve', { approvedAmountMinor: 150 });
      const paid = await s.decide(s.owner, mine.id, 'disburse');
      for (const dto of [approved, paid]) {
        expect(dto).not.toHaveProperty('decidedByRequester');
        expect(dto).not.toHaveProperty('approvedAboveRequest');
      }

      const log = await harness.container.authzRepo.listAuditLogs({ tenantId: s.ref.tenantId });
      const factsOf = (action: string) => log.find((e) => e.action === action)?.metadata;
      const amounts = { requestedAmountMinor: 100, approvedAmountMinor: 150 };
      expect(factsOf('office.requisition.approved')).toMatchObject({
        ...amounts,
        actorIsRequester: true,
      });
      expect(factsOf('office.requisition.disbursed')).toMatchObject({
        ...amounts,
        actorIsRequester: false,
      });
    });

    it('audits the asked amount as approved when the approver changed nothing', async () => {
      const s = await seed();
      const { requisitionId } = await s.moneyOf(s.ann);
      await s.decide(s.owner, requisitionId, 'approve');
      const log = await harness.container.authzRepo.listAuditLogs({ tenantId: s.ref.tenantId });
      expect(log.find((e) => e.action === 'office.requisition.approved')?.metadata).toMatchObject({
        requestedAmountMinor: 900,
        approvedAmountMinor: 900,
      });
    });

    it('audits who rejected a request, with no approved amount', async () => {
      const s = await seed();
      const { requisitionId } = await s.moneyOf(s.ann);
      await s.decide(s.owner, requisitionId, 'reject', { reason: 'No budget' });
      const log = await harness.container.authzRepo.listAuditLogs({ tenantId: s.ref.tenantId });
      expect(log.find((e) => e.action === 'office.requisition.rejected')?.metadata).toMatchObject({
        requestedAmountMinor: 900,
        approvedAmountMinor: null,
        actorIsRequester: false,
      });
    });

    it('keeps the switches when a platform save leaves them out', async () => {
      const s = await seed();
      await s.setControls({ ownMoneyOnly: true });
      const saved = await s.savePlatformConfig({ labels: { nav: 'Cash' } });
      expect(saved.config).toEqual({ labels: { nav: 'Cash' }, controls: { ownMoneyOnly: true } });
      expect((await s.savePlatformConfig({ controls: {} })).config).toEqual({ controls: {} });
    });

    it('answers empty lists for someone without a wallet', async () => {
      const s = await seed();
      await s.moneyOf(s.ann);
      expect(await s.counts(s.ben)).toEqual({ wallets: 0, expenses: 0, requisitions: 0 });
    });

    it("finds nothing when a list is filtered by a colleague's wallet", async () => {
      const s = await seed();
      const { walletId } = await s.moneyOf(s.ann);
      await s.moneyOf(s.ben);
      for (const kind of ['expenses', 'requisitions']) {
        const { meta } = await ok<Listed>(
          await request(s.ben, 'GET', `${s.base}/${kind}?walletId=${walletId}`),
        );
        expect(meta.totalItems, kind).toBe(0);
      }
    });
  });

  describe('error cases', () => {
    it("answers a colleague's record exactly like an unknown id, on every route", async () => {
      const s = await seed();
      const own = await s.moneyOf(s.ann);
      const routes = (ids: typeof own): [string, string, unknown?][] => {
        const wallet = `/wallets/${ids.walletId}`;
        const receipts = `/expenses/${ids.expenseId}/receipts`;
        return [
          ['GET', wallet],
          ['GET', `${wallet}/statement`],
          ['POST', `${wallet}/settlements`, { kind: 'return', amountMinor: 1 }],
          ['POST', `${wallet}/adjustments`, { amountMinor: 1, reason: 'x' }],
          ['POST', '/requisitions', { walletId: ids.walletId, amountMinor: 1, purpose: 'x' }],
          [
            'POST',
            '/expenses',
            {
              walletId: ids.walletId,
              categoryId: s.category.id,
              amountMinor: 1,
              description: 'x',
            },
          ],
          ['POST', `/expenses/${ids.expenseId}/void`, { reason: 'x' }],
          ['GET', receipts],
          ['GET', `${receipts}/${ids.receiptId}/link`],
          ['POST', `${receipts}/upload-url`, { contentType: 'application/pdf', bytes: 10 }],
          ['POST', receipts, { storageKey: 'uploads/x' }],
          ['DELETE', `${receipts}/${ids.receiptId}`],
        ];
      };
      const unknown = {
        walletId: generateId(),
        requisitionId: generateId(),
        expenseId: generateId(),
        receiptId: generateId(),
      };
      const unknownRoutes = routes(unknown);
      for (const [index, [method, path, body]] of routes(own).entries()) {
        const colleague = await errorOf(await request(s.ben, method, `${s.base}${path}`, body));
        const [, unknownPath, unknownBody] = unknownRoutes[index]!;
        const missing = await errorOf(
          await request(s.ben, method, `${s.base}${unknownPath}`, unknownBody),
        );
        expect(colleague.status, `${method} ${path}`).toBe(404);
        expect(colleague, `${method} ${path}`).toEqual(missing);
      }
      const balance = await ok(await request(s.ann, 'GET', `${s.base}/wallets/${own.walletId}`));
      expect(balance.balanceMinor).toBe(-500);
    });

    it('refuses granting a read_all key the granter does not hold', async () => {
      const s = await seed();
      for (const permission of READ_ALL) {
        const res = await request(s.ben, 'POST', `${s.base}/roles`, {
          key: 'nosy',
          name: 'Nosy',
          permissions: [permission],
        });
        expect(await errorOf(res)).toMatchObject({
          status: 403,
          code: 'DELEGATION_LIMIT_EXCEEDED',
        });
      }
    });

    it('keeps the switches out of reach of a client account', async () => {
      const s = await seed();
      await s.setControls({ ownMoneyOnly: true });
      const path = `${s.base}/modules/wallets/config`;
      const save = (expectedVersion: number, config: object) =>
        request(s.owner, 'PUT', path, { expectedVersion, config });

      expect(await errorOf(await save(2, { labels: {} }))).toMatchObject({
        status: 409,
        code: 'CONFIG_VERSION_CONFLICT',
      });
      for (const controls of [
        {},
        { ownMoneyOnly: false },
        { ownMoneyOnly: true, flagSelfApproval: true },
      ]) {
        expect(await errorOf(await save(1, { controls }))).toMatchObject({
          status: 403,
          code: 'SETTING_PLATFORM_ONLY',
        });
      }
      const labels = { nav: 'Cash' };
      const omitted = await ok<{ config: object }>(await save(1, { labels }));
      expect(omitted.config).toEqual({ labels, controls: { ownMoneyOnly: true } });
      const echoed = await ok<{ config: object }>(await save(2, omitted.config));
      expect(echoed.config).toEqual(omitted.config);
    });
  });
});
