import {
  ApiErrorSchema,
  PaymentResultDtoSchema,
  WalletDtoSchema,
  WalletListDtoSchema,
  WalletStatementDtoSchema,
  WalletTransactionDtoSchema,
} from '@qrew/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import { fileStages, opsFiles } from '../../src/modules/files/infrastructure/schema.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

describe('Cash payments collected by staff into wallets (#115)', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  }, 60_000);

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness?.close();
  });

  async function request(
    cookie: string,
    method: 'GET' | 'POST' | 'PATCH',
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

  async function seedShop(slug: string, options: { readonly enableWallets?: boolean } = {}) {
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
    const ownerMembership = await tenancyRepo.insertMembership({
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
        membershipId: ownerMembership.id,
        roleId: roles.office_owner,
      });
    }

    const staff = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: null,
      email: `staff@${slug}.test`,
      name: 'Staff Collector',
      roleId: null,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: tenant.id,
      officeId: north.id,
      membershipId: staff.id,
      roleId: null,
    });

    const southOnlyStaff = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: null,
      email: `south-staff@${slug}.test`,
      name: 'South Staff',
      roleId: null,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: tenant.id,
      officeId: south.id,
      membershipId: southOnlyStaff.id,
      roleId: null,
    });

    const signIn = await request('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    expect(signIn.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(signIn);
    const cookie = jar.toHeader();

    const modules = [
      'clients',
      'finances',
      'office_config',
      ...(options.enableWallets === false ? [] : (['wallets'] as const)),
    ] as const;
    for (const moduleKey of modules) {
      await harness.container.officeModuleRepo.enableModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(north.id),
        moduleKey,
        enabledBy: null,
      });
    }

    const officeBase = `/api/v1/tenants/${tenant.id}/offices/${north.id}`;
    const clientRes = await request(cookie, 'POST', `${officeBase}/commerce/customers`, {
      name: 'Acme Client',
      phone: '01700000001',
    });
    expect(clientRes.status).toBe(201);
    const client = (await clientRes.json()) as { id: string };

    const methodsRes = await request(cookie, 'GET', `${officeBase}/finances/payment-methods`);
    expect(methodsRes.status).toBe(200);
    const { items: methods } = (await methodsRes.json()) as {
      items: Array<{ id: string; name: string }>;
    };
    const cashMethod = methods.find((m) => m.name.toLowerCase() === 'cash') ?? methods[0];
    if (!cashMethod) throw new Error('payment method missing');

    return {
      cookie,
      officeBase,
      tenantId: tenant.id,
      officeId: north.id,
      ownerMembership,
      client,
      cashMethod,
      staff,
      southOnlyStaff,
    };
  }

  describe('happy paths', () => {
    it('credits the collecting member wallet and settles back to zero with return', async () => {
      const { cookie, officeBase, client, cashMethod, staff } = await seedShop('happy-col');

      // Pre-create the staff wallet
      const walletRes = await request(cookie, 'POST', `${officeBase}/wallets`, {
        ownerMembershipId: staff.id,
        name: 'Collector Wallet',
      });
      expect(walletRes.status).toBe(201);
      const wallet = WalletDtoSchema.parse(await walletRes.json());

      const payRes = await request(
        cookie,
        'POST',
        `${officeBase}/finances/clients/${client.id}/payments`,
        {
          amountMinor: 50_000,
          paidOn: '2026-12-22',
          methodId: cashMethod.id,
          receivedBy: staff.id,
          note: 'Cash collected at client site',
        },
      );
      expect(payRes.status).toBe(201);
      const { payment } = PaymentResultDtoSchema.parse(await payRes.json());
      expect(payment.receivedBy).toBe(staff.id);

      const stmtRes = await request(cookie, 'GET', `${officeBase}/wallets/${wallet.id}/statement`);
      expect(stmtRes.status).toBe(200);
      const stmt = WalletStatementDtoSchema.parse(await stmtRes.json());
      expect(stmt.balanceMinor).toBe(50_000);
      expect(stmt.items[0]).toMatchObject({
        kind: 'collection',
        amountMinor: 50_000,
        balanceAfterMinor: 50_000,
        paymentId: payment.id,
      });

      // Return settlement brings balance back to 0
      const settleRes = await request(
        cookie,
        'POST',
        `${officeBase}/wallets/${wallet.id}/settlements`,
        { kind: 'return', amountMinor: 50_000, note: 'Handed cash to office' },
      );
      expect(settleRes.status).toBe(201);
      const settledTx = WalletTransactionDtoSchema.parse(await settleRes.json());
      expect(settledTx.balanceAfterMinor).toBe(0);
    });
  });

  describe('edge cases', () => {
    it('creates the staff wallet on first collection and reverses it when the payment is voided', async () => {
      const { cookie, officeBase, client, cashMethod, staff } = await seedShop('edge-col');

      const payRes = await request(
        cookie,
        'POST',
        `${officeBase}/finances/clients/${client.id}/payments`,
        {
          amountMinor: 35_000,
          paidOn: '2026-12-22',
          methodId: cashMethod.id,
          receivedBy: staff.id,
        },
      );
      expect(payRes.status).toBe(201);
      const { payment } = PaymentResultDtoSchema.parse(await payRes.json());

      const walletsRes = await request(cookie, 'GET', `${officeBase}/wallets`);
      expect(walletsRes.status).toBe(200);
      const { items: wallets } = WalletListDtoSchema.parse(await walletsRes.json());
      const staffWallet = wallets.find((w) => w.ownerMembershipId === staff.id);
      expect(staffWallet?.balanceMinor).toBe(35_000);

      // Void the payment -> posts collection_reversal in the same transaction
      const voidRes = await request(
        cookie,
        'POST',
        `${officeBase}/finances/payments/${payment.id}/void`,
        { reason: 'Entered twice' },
      );
      expect(voidRes.status).toBe(200);

      const stmtRes = await request(
        cookie,
        'GET',
        `${officeBase}/wallets/${staffWallet!.id}/statement`,
      );
      expect(stmtRes.status).toBe(200);
      const stmt = WalletStatementDtoSchema.parse(await stmtRes.json());
      expect(stmt.balanceMinor).toBe(0);
      expect(stmt.items.map((item) => item.kind)).toEqual(['collection_reversal', 'collection']);
      expect(stmt.items[0]?.paymentId).toBe(payment.id);
    });
  });

  describe('error cases', () => {
    it('returns 422 when receivedBy is not an active member of the office', async () => {
      const { cookie, officeBase, client, cashMethod, southOnlyStaff } =
        await seedShop('err-member');

      const res = await request(
        cookie,
        'POST',
        `${officeBase}/finances/clients/${client.id}/payments`,
        {
          amountMinor: 10_000,
          paidOn: '2026-12-22',
          methodId: cashMethod.id,
          receivedBy: southOnlyStaff.id,
        },
      );
      await expectError(res, 422, 'VALIDATION_ERROR');
    });

    it('returns 409 when the wallets module is not enabled for the office', async () => {
      const { cookie, officeBase, client, cashMethod, staff } = await seedShop('err-mod', {
        enableWallets: false,
      });

      const res = await request(
        cookie,
        'POST',
        `${officeBase}/finances/clients/${client.id}/payments`,
        {
          amountMinor: 10_000,
          paidOn: '2026-12-22',
          methodId: cashMethod.id,
          receivedBy: staff.id,
        },
      );
      await expectError(res, 409, 'WALLETS_MODULE_DISABLED');
    });

    it('does not deadlock on concurrent void and return settlement', async () => {
      const { cookie, officeBase, client, cashMethod, staff } = await seedShop('err-race');

      const payRes = await request(
        cookie,
        'POST',
        `${officeBase}/finances/clients/${client.id}/payments`,
        {
          amountMinor: 20_000,
          paidOn: '2026-12-22',
          methodId: cashMethod.id,
          receivedBy: staff.id,
        },
      );
      expect(payRes.status).toBe(201);
      const { payment } = PaymentResultDtoSchema.parse(await payRes.json());

      const walletsRes = await request(cookie, 'GET', `${officeBase}/wallets`);
      const { items: wallets } = WalletListDtoSchema.parse(await walletsRes.json());
      const walletId = wallets.find((w) => w.ownerMembershipId === staff.id)!.id;

      const [voidRes, settleRes] = await Promise.all([
        request(cookie, 'POST', `${officeBase}/finances/payments/${payment.id}/void`, {
          reason: 'Void during settlement',
        }),
        request(cookie, 'POST', `${officeBase}/wallets/${walletId}/settlements`, {
          kind: 'return',
          amountMinor: 20_000,
        }),
      ]);
      expect(voidRes.status).toBe(200);
      expect(settleRes.status).toBe(201);

      const stmtRes = await request(cookie, 'GET', `${officeBase}/wallets/${walletId}/statement`);
      expect(stmtRes.status).toBe(200);
      const stmt = WalletStatementDtoSchema.parse(await stmtRes.json());
      // +20_000 collection - 20_000 collection_reversal - 20_000 return = -20_000
      expect(stmt.balanceMinor).toBe(-20_000);
    });

    it('returns 422 when receivedBy is set on a payment in a non-office currency', async () => {
      const { cookie, officeBase, client, cashMethod, staff } = await seedShop('err-curr');

      const res = await request(
        cookie,
        'POST',
        `${officeBase}/finances/clients/${client.id}/payments`,
        {
          amountMinor: 10_000,
          currency: 'USD',
          paidOn: '2026-12-22',
          methodId: cashMethod.id,
          receivedBy: staff.id,
        },
      );
      await expectError(res, 422, 'VALIDATION_ERROR');
    });

    it('does not deadlock on concurrent payment collection and expense creation sharing a file and wallet', async () => {
      const { cookie, officeBase, tenantId, officeId, ownerMembership, client, cashMethod } =
        await seedShop('err-file-race');

      for (const moduleKey of ['ops_files', 'expenses'] as const) {
        await harness.container.officeModuleRepo.enableModule({
          tenantId: asTenantId(tenantId),
          officeId: asOfficeId(officeId),
          moduleKey,
          enabledBy: null,
        });
      }

      const [stage] = await harness.container.db
        .insert(fileStages)
        .values({
          tenantId,
          officeId,
          name: 'Open',
          key: 'open',
          position: 0,
        })
        .returning();
      const [file] = await harness.container.db
        .insert(opsFiles)
        .values({
          tenantId,
          officeId,
          number: 1,
          displayNumber: 'FILE-0001',
          title: 'Shared File',
          clientId: client.id,
          stageId: stage!.id,
        })
        .returning();

      const walletRes = await request(cookie, 'POST', `${officeBase}/wallets`, {
        ownerMembershipId: ownerMembership.id,
        name: 'Owner Wallet',
      });
      expect(walletRes.status).toBe(201);
      const wallet = WalletDtoSchema.parse(await walletRes.json());

      const catRes = await request(cookie, 'POST', `${officeBase}/expense-categories`, {
        name: 'Travel',
        token: 'TRAVEL',
      });
      expect(catRes.status).toBe(201);
      const category = (await catRes.json()) as { id: string };

      const [payRes, expRes] = await Promise.all([
        request(cookie, 'POST', `${officeBase}/finances/clients/${client.id}/payments`, {
          amountMinor: 25_000,
          paidOn: '2026-12-22',
          methodId: cashMethod.id,
          fileId: file!.id,
          receivedBy: ownerMembership.id,
        }),
        request(cookie, 'POST', `${officeBase}/expenses`, {
          walletId: wallet.id,
          categoryId: category.id,
          amountMinor: 5_000,
          description: 'Courier',
          fileId: file!.id,
        }),
      ]);
      expect(payRes.status).toBe(201);
      expect(expRes.status).toBe(201);

      const stmtRes = await request(cookie, 'GET', `${officeBase}/wallets/${wallet.id}/statement`);
      expect(stmtRes.status).toBe(200);
      const stmt = WalletStatementDtoSchema.parse(await stmtRes.json());
      // +25_000 collection - 5_000 expense = 20_000
      expect(stmt.balanceMinor).toBe(20_000);
    });
  });
});
