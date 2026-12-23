import { ApiErrorSchema, FileDtoSchema, FileStageDtoSchema } from '@qrew/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

describe('File links from wallets, expenses, and payments', () => {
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

  async function seedOffice(slug: string) {
    const { authzRepo, tenancyRepo, officeModuleRepo } = harness.container;
    await authzRepo.ensureSystemRolesSeeded();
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

    const modules = ['ops_files', 'clients', 'wallets', 'expenses', 'finances'] as const;
    for (const { id } of [north, south]) {
      for (const moduleKey of modules) {
        await officeModuleRepo.enableModule({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(id),
          moduleKey,
          enabledBy: null,
        });
      }
    }

    const staffMember = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: null,
      email: `staff@${slug}.test`,
      name: 'Staff',
      roleId: null,
    });
    const officeRole = await authzRepo.insertCustomRole({
      tenantId: asTenantId(tenant.id),
      officeId: asOfficeId(north.id),
      scopeType: 'office',
      key: 'full-office-ops',
      name: 'Full Office Ops',
      permissions: [
        'office.wallet.read',
        'office.wallet.create',
        'office.wallet.adjust',
        'office.requisition.read',
        'office.requisition.create',
        'office.expense.read',
        'office.expense.create',
        'office.expense_category.read',
        'office.expense_category.manage',
        'office.finance.ledger.read',
        'office.finance.ledger.record_payment',
        'office.finance.payment_methods.manage',
        'office.ops.file.read',
        'office.ops.file.create',
        'office.ops.file.stages.configure',
        'office.client.read',
        'office.client.create',
      ],
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: tenant.id,
      officeId: north.id,
      membershipId: staffMember.id,
      roleId: officeRole.id,
    });
    const southOfficeRole = await authzRepo.insertCustomRole({
      tenantId: asTenantId(tenant.id),
      officeId: asOfficeId(south.id),
      scopeType: 'office',
      key: 'full-south-office-ops',
      name: 'Full South Office Ops',
      permissions: ['office.ops.file.stages.configure', 'office.ops.file.create'],
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: tenant.id,
      officeId: south.id,
      membershipId: staffMember.id,
      roleId: southOfficeRole.id,
    });
    const staffToken = `staff-${staffMember.id}`;
    await tenancyRepo.insertMemberSession({
      tenantId: tenant.id,
      membershipId: staffMember.id,
      tokenHash: hashMemberToken(staffToken),
      expiresAt: new Date(Date.now() + 60_000),
    });
    const cookie = `qrew_member_session=${staffToken}`;

    const base = (officeId: string) => `/api/v1/tenants/${tenant.id}/offices/${officeId}`;
    const northBase = base(north.id);
    const southBase = base(south.id);

    const walletRes = await request(cookie, 'POST', `${northBase}/wallets`, {
      ownerMembershipId: staffMember.id,
    });
    expect(walletRes.status).toBe(201);
    const wallet = (await walletRes.json()) as { id: string };
    const adjRes = await request(cookie, 'POST', `${northBase}/wallets/${wallet.id}/adjustments`, {
      amountMinor: 100_000,
      reason: 'Opening float',
    });
    expect(adjRes.status).toBe(201);

    const catRes = await request(cookie, 'POST', `${northBase}/expense-categories`, {
      token: 'FILING',
      name: 'Filing Fees',
    });
    expect(catRes.status).toBe(201);
    const category = (await catRes.json()) as { id: string };

    const methodRes = await request(cookie, 'POST', `${northBase}/finances/payment-methods`, {
      name: 'Wire Transfer',
    });
    expect(methodRes.status).toBe(201);
    const paymentMethod = (await methodRes.json()) as { id: string };

    const cARes = await request(cookie, 'POST', `${northBase}/commerce/customers`, {
      name: 'Client A',
    });
    const clientA = (await cARes.json()) as { id: string };
    const cBRes = await request(cookie, 'POST', `${northBase}/commerce/customers`, {
      name: 'Client B',
    });
    const clientB = (await cBRes.json()) as { id: string };

    const stageNorthRes = await request(cookie, 'POST', `${northBase}/modules/ops_files/stages`, {
      key: 'open',
      name: 'Open',
    });
    expect(stageNorthRes.status).toBe(201);
    FileStageDtoSchema.parse(await stageNorthRes.json());

    const stageSouthRes = await request(cookie, 'POST', `${southBase}/modules/ops_files/stages`, {
      key: 'open',
      name: 'Open',
    });
    expect(stageSouthRes.status).toBe(201);

    const fileARes = await request(cookie, 'POST', `${northBase}/files`, {
      title: 'File for Client A',
      clientId: clientA.id,
    });
    const fileA = FileDtoSchema.parse(await fileARes.json());

    const fileBRes = await request(cookie, 'POST', `${northBase}/files`, {
      title: 'File for Client B',
      clientId: clientB.id,
    });
    const fileB = FileDtoSchema.parse(await fileBRes.json());

    const fileUnlinkedRes = await request(cookie, 'POST', `${northBase}/files`, {
      title: 'Internal File',
    });
    const fileUnlinked = FileDtoSchema.parse(await fileUnlinkedRes.json());

    const southFileRes = await request(cookie, 'POST', `${southBase}/files`, {
      title: 'South Office File',
    });
    const southFile = FileDtoSchema.parse(await southFileRes.json());

    return {
      cookie,
      northBase,
      southBase,
      wallet,
      category,
      paymentMethod,
      clientA,
      clientB,
      fileA,
      fileB,
      fileUnlinked,
      southFile,
    };
  }

  describe('happy paths', () => {
    it('links a requisition, an expense (matching clientId), and a payment (same client) to an office file', async () => {
      const s = await seedOffice('file-links-happy');

      const reqRes = await request(s.cookie, 'POST', `${s.northBase}/requisitions`, {
        walletId: s.wallet.id,
        amountMinor: 5000,
        purpose: 'Court stamps',
        fileId: s.fileA.id,
      });
      expect(reqRes.status).toBe(201);
      expect(((await reqRes.json()) as { fileId: string | null }).fileId).toBe(s.fileA.id);

      const expRes = await request(s.cookie, 'POST', `${s.northBase}/expenses`, {
        walletId: s.wallet.id,
        categoryId: s.category.id,
        amountMinor: 2500,
        description: 'Stamp duty',
        fileId: s.fileA.id,
        clientId: s.clientA.id,
      });
      expect(expRes.status).toBe(201);
      expect(((await expRes.json()) as { fileId: string | null }).fileId).toBe(s.fileA.id);

      const payRes = await request(
        s.cookie,
        'POST',
        `${s.northBase}/finances/clients/${s.clientA.id}/payments`,
        {
          amountMinor: 10000,
          paidOn: '2026-03-10',
          methodId: s.paymentMethod.id,
          fileId: s.fileA.id,
        },
      );
      expect(payRes.status).toBe(201);
      const payBody = (await payRes.json()) as { payment: { fileId: string | null } };
      expect(payBody.payment.fileId).toBe(s.fileA.id);
    });
  });

  describe('edge cases', () => {
    it('allows an expense with fileId and no clientId, and allows a requisition on an unlinked file', async () => {
      const s = await seedOffice('file-links-edge-1');

      const expOnClientFile = await request(s.cookie, 'POST', `${s.northBase}/expenses`, {
        walletId: s.wallet.id,
        categoryId: s.category.id,
        amountMinor: 1000,
        description: 'Courier without explicit clientId',
        fileId: s.fileA.id,
      });
      expect(expOnClientFile.status).toBe(201);

      const reqOnUnlinked = await request(s.cookie, 'POST', `${s.northBase}/requisitions`, {
        walletId: s.wallet.id,
        amountMinor: 1500,
        purpose: 'Internal supplies',
        fileId: s.fileUnlinked.id,
      });
      expect(reqOnUnlinked.status).toBe(201);
    });

    it('rejects a payment or client-scoped expense linked to a file that has no client (422 FILE_CLIENT_MISMATCH)', async () => {
      const s = await seedOffice('file-links-edge-2');

      const payRes = await request(
        s.cookie,
        'POST',
        `${s.northBase}/finances/clients/${s.clientA.id}/payments`,
        {
          amountMinor: 5000,
          paidOn: '2026-03-10',
          methodId: s.paymentMethod.id,
          fileId: s.fileUnlinked.id,
        },
      );
      await expectError(payRes, 422, 'FILE_CLIENT_MISMATCH');

      const expRes = await request(s.cookie, 'POST', `${s.northBase}/expenses`, {
        walletId: s.wallet.id,
        categoryId: s.category.id,
        amountMinor: 1000,
        description: 'Client A cost on unlinked file',
        fileId: s.fileUnlinked.id,
        clientId: s.clientA.id,
      });
      await expectError(expRes, 422, 'FILE_CLIENT_MISMATCH');
    });
  });

  describe('error cases', () => {
    it('returns 404 FILE_NOT_FOUND for missing or other-office fileId on requisitions, expenses, and payments', async () => {
      const s = await seedOffice('file-links-err-1');
      const missingId = '01950000-0000-7000-8000-000000000099';

      for (const badFileId of [missingId, s.southFile.id]) {
        const reqRes = await request(s.cookie, 'POST', `${s.northBase}/requisitions`, {
          walletId: s.wallet.id,
          amountMinor: 1000,
          purpose: 'Bad file',
          fileId: badFileId,
        });
        await expectError(reqRes, 404, 'FILE_NOT_FOUND');

        const expRes = await request(s.cookie, 'POST', `${s.northBase}/expenses`, {
          walletId: s.wallet.id,
          categoryId: s.category.id,
          amountMinor: 1000,
          description: 'Bad file',
          fileId: badFileId,
        });
        await expectError(expRes, 404, 'FILE_NOT_FOUND');

        const payRes = await request(
          s.cookie,
          'POST',
          `${s.northBase}/finances/clients/${s.clientA.id}/payments`,
          {
            amountMinor: 1000,
            paidOn: '2026-03-10',
            methodId: s.paymentMethod.id,
            fileId: badFileId,
          },
        );
        await expectError(payRes, 404, 'FILE_NOT_FOUND');
      }
    });

    it('returns 422 FILE_CLIENT_MISMATCH when expense or payment clientId differs from the linked file client', async () => {
      const s = await seedOffice('file-links-err-2');

      const expRes = await request(s.cookie, 'POST', `${s.northBase}/expenses`, {
        walletId: s.wallet.id,
        categoryId: s.category.id,
        amountMinor: 1000,
        description: 'Wrong client',
        fileId: s.fileB.id,
        clientId: s.clientA.id,
      });
      await expectError(expRes, 422, 'FILE_CLIENT_MISMATCH');

      const payRes = await request(
        s.cookie,
        'POST',
        `${s.northBase}/finances/clients/${s.clientA.id}/payments`,
        {
          amountMinor: 1000,
          paidOn: '2026-03-10',
          methodId: s.paymentMethod.id,
          fileId: s.fileB.id,
        },
      );
      await expectError(payRes, 422, 'FILE_CLIENT_MISMATCH');
    });
  });
});
