import {
  ApiErrorSchema,
  ExpenseCategoryDtoSchema,
  ExpenseDtoSchema,
  MAX_EXPENSE_RECEIPTS,
  MAX_RECEIPT_BYTES,
  ReceiptDtoSchema,
  ReceiptLinkDtoSchema,
  ReceiptListDtoSchema,
  ReceiptUploadDtoSchema,
} from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

type Method = 'GET' | 'POST' | 'DELETE';

const PERMISSIONS = [
  'office.expense.read',
  'office.expense.create',
  'office.expense.void',
  'office.expense_category.manage',
  'office.expense.receipt.upload',
  'office.expense.receipt.read',
  'office.expense.receipt.delete',
];

const bytesOf = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const JPEG = bytesOf('\xff\xd8\xff\xe0 a photo');
const PDF = bytesOf('%PDF-1.7 a bill');

describe('Expense receipts', () => {
  let harness: TestHarness;
  let bare: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
    bare = await createTestHarness({ privateStorage: null });
  });

  beforeEach(async () => {
    await harness.resetDatabase();
    harness.privateStorage.objects.clear();
  });

  afterAll(async () => {
    await bare.close();
    await harness.close();
  });

  function request(
    cookie: string,
    method: Method,
    path: string,
    body?: unknown,
    target: TestHarness = harness,
  ) {
    return target.app.request(path, {
      method,
      headers: {
        cookie,
        origin: target.env.WEB_PUBLIC_ORIGIN,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function expectError(res: Response, status: number, code: string) {
    const { error } = ApiErrorSchema.parse(await res.json());
    expect({ status: res.status, code: error.code }).toEqual({ status, code });
  }

  /** An office with the expenses module, one expense, and members holding the given permissions. */
  async function seed(slug = 'acme') {
    const { authzRepo, tenancyRepo, officeModuleRepo } = harness.container;
    await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: slug, slug });

    async function addOffice(name: string) {
      const office = await tenancyRepo.insertOffice({
        tenantId: tenant.id,
        name,
        slug: name,
      });
      await officeModuleRepo.enableModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(office.id),
        moduleKey: 'expenses',
        enabledBy: null,
      });
      return { id: office.id, base: `/api/v1/tenants/${tenant.id}/offices/${office.id}` };
    }

    async function member(
      office: { id: string },
      name: string,
      permissions: readonly string[] = PERMISSIONS,
    ) {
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
        officeId: asOfficeId(office.id),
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

    const north = await addOffice('north');
    const admin = await member(north, 'admin');

    const category = ExpenseCategoryDtoSchema.parse(
      await (
        await request(admin.cookie, 'POST', `${north.base}/expense-categories`, {
          name: 'Fuel',
          token: 'FUEL',
        })
      ).json(),
    );
    const created = await request(admin.cookie, 'POST', `${north.base}/expenses`, {
      categoryId: category.id,
      amountMinor: 500,
      description: 'Diesel',
    });
    expect(created.status).toBe(201);
    const expense = ExpenseDtoSchema.parse(await created.json());
    const receipts = `${north.base}/expenses/${expense.id}/receipts`;

    function requestUpload(contentType: string, bytes: number, cookie = admin.cookie) {
      return request(cookie, 'POST', `${receipts}/upload-url`, { contentType, bytes });
    }

    /** Asks for an upload URL and stands in for the browser's `PUT`. */
    async function upload(contentType: string, content: Uint8Array) {
      const res = await requestUpload(contentType, content.length);
      expect(res.status).toBe(200);
      const issued = ReceiptUploadDtoSchema.parse(await res.json());
      harness.privateStorage.put(
        issued.storageKey,
        { contentType, bytes: content.length },
        content,
      );
      return issued.storageKey;
    }

    const confirm = (storageKey: string, cookie = admin.cookie) =>
      request(cookie, 'POST', receipts, { storageKey });

    async function attach(contentType = 'image/jpeg', content = JPEG) {
      const res = await confirm(await upload(contentType, content));
      expect(res.status).toBe(201);
      return ReceiptDtoSchema.parse(await res.json());
    }

    async function list() {
      const res = await request(admin.cookie, 'GET', receipts);
      expect(res.status).toBe(200);
      return ReceiptListDtoSchema.parse(await res.json()).items;
    }

    const voidExpense = () =>
      request(admin.cookie, 'POST', `${north.base}/expenses/${expense.id}/void`, {
        reason: 'Entered twice',
      });

    return {
      tenant,
      north,
      admin,
      expense,
      receipts,
      addOffice,
      member,
      requestUpload,
      upload,
      confirm,
      attach,
      list,
      voidExpense,
    };
  }

  const keys = () => [...harness.privateStorage.objects.keys()];

  async function auditActions() {
    const result = await harness.container.db.execute(
      sql`select action from audit_logs where action like 'office.expense.receipt.%' order by id`,
    );
    return result.rows.map((row) => row.action);
  }

  describe('happy paths', () => {
    it('attaches a JPEG and a PDF, lists them and gives a working signed link', async () => {
      const office = await seed();
      const photo = await office.attach('image/jpeg', JPEG);
      const bill = await office.attach('application/pdf', PDF);

      expect(await office.list()).toEqual([photo, bill]);
      expect(photo).toMatchObject({ contentType: 'image/jpeg', bytes: JPEG.length });
      expect(photo.uploadedBy).toBe(office.admin.id);

      const res = await request(office.admin.cookie, 'GET', `${office.receipts}/${bill.id}/link`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const link = ReceiptLinkDtoSchema.parse(await res.json());
      expect(harness.privateStorage.openSignedUrl(link.url)).toEqual(PDF);
      // Only the checked copies are left, and nothing went to the public bucket.
      expect(keys().every((key) => key.startsWith('receipts/'))).toBe(true);
      expect(harness.objectStorage.objects.size).toBe(0);
    });

    it('deletes a receipt and its file, and audits both actions', async () => {
      const office = await seed();
      const receipt = await office.attach();

      const res = await request(office.admin.cookie, 'DELETE', `${office.receipts}/${receipt.id}`);

      expect(res.status).toBe(204);
      expect(await office.list()).toEqual([]);
      expect(keys()).toEqual([]);
      expect(await auditActions()).toEqual([
        'office.expense.receipt.added',
        'office.expense.receipt.deleted',
      ]);
    });
  });

  describe('edge cases', () => {
    it('keeps the receipts of a voided expense and freezes them', async () => {
      const office = await seed();
      const receipt = await office.attach();
      const pending = await office.upload('image/jpeg', JPEG);
      expect((await office.voidExpense()).status).toBe(200);

      expect(await office.list()).toEqual([receipt]);
      await expectError(await office.requestUpload('image/jpeg', 10), 409, 'EXPENSE_VOIDED');
      await expectError(await office.confirm(pending), 409, 'EXPENSE_VOIDED');
      await expectError(
        await request(office.admin.cookie, 'DELETE', `${office.receipts}/${receipt.id}`),
        409,
        'EXPENSE_VOIDED',
      );
    });

    it('no longer opens an expired link', async () => {
      const office = await seed();
      const receipt = await office.attach();
      const link = ReceiptLinkDtoSchema.parse(
        await (
          await request(office.admin.cookie, 'GET', `${office.receipts}/${receipt.id}/link`)
        ).json(),
      );
      const afterExpiry = Date.parse(link.expiresAt) + 1000;

      expect(harness.privateStorage.openSignedUrl(link.url, afterExpiry)).toBeNull();
    });

    it('is not changed by writing to the upload URL again', async () => {
      const office = await seed();
      const storageKey = await office.upload('image/jpeg', JPEG);
      const receipt = ReceiptDtoSchema.parse(await (await office.confirm(storageKey)).json());
      const swapped = bytesOf('\xff\xd8\xff\xe0 another');
      harness.privateStorage.put(
        storageKey,
        { contentType: 'image/jpeg', bytes: swapped.length },
        swapped,
      );

      await expectError(await office.confirm(storageKey), 409, 'RECEIPT_ALREADY_ADDED');

      const link = ReceiptLinkDtoSchema.parse(
        await (
          await request(office.admin.cookie, 'GET', `${office.receipts}/${receipt.id}/link`)
        ).json(),
      );
      expect(harness.privateStorage.openSignedUrl(link.url)).toEqual(JPEG);
    });

    it('stores one receipt when an upload is confirmed twice at once', async () => {
      const office = await seed();
      const storageKey = await office.upload('image/jpeg', JPEG);

      const responses = await Promise.all([office.confirm(storageKey), office.confirm(storageKey)]);

      expect(responses.map((res) => res.status).sort()).toEqual([201, 409]);
      expect(await office.list()).toHaveLength(1);
      expect(keys().filter((key) => key.startsWith('receipts/'))).toHaveLength(1);
    });

    it(`stops at ${MAX_EXPENSE_RECEIPTS} receipts`, async () => {
      const office = await seed();
      const extra = await office.upload('image/jpeg', JPEG);
      for (let count = 0; count < MAX_EXPENSE_RECEIPTS; count += 1) {
        await office.attach();
      }

      await expectError(await office.requestUpload('image/jpeg', 10), 409, 'RECEIPT_LIMIT_REACHED');
      await expectError(await office.confirm(extra), 409, 'RECEIPT_LIMIT_REACHED');
    });
  });

  describe('concurrency', () => {
    it('lets only one of two uploads take the last place', async () => {
      const office = await seed();
      for (let count = 1; count < MAX_EXPENSE_RECEIPTS; count += 1) {
        await office.attach();
      }
      const uploads = [
        await office.upload('image/jpeg', JPEG),
        await office.upload('application/pdf', PDF),
      ];

      const responses = await Promise.all(uploads.map((key) => office.confirm(key)));

      expect(responses.map((res) => res.status).sort()).toEqual([201, 409]);
      expect(await office.list()).toHaveLength(MAX_EXPENSE_RECEIPTS);
    });

    it('answers a retry whose upload was removed meanwhile with 409', async () => {
      const office = await seed();
      const storageKey = await office.upload('image/jpeg', JPEG);
      const copy = harness.privateStorage.copy.bind(harness.privateStorage);
      // The other request runs to the end between this one's checks and its copy.
      const spy = vi
        .spyOn(harness.privateStorage, 'copy')
        .mockImplementationOnce(async (from, to, contentType) => {
          expect((await office.confirm(storageKey)).status).toBe(201);
          await copy(from, to, contentType);
        });

      await expectError(await office.confirm(storageKey), 409, 'RECEIPT_ALREADY_ADDED');
      spy.mockRestore();
      expect(await office.list()).toHaveLength(1);
    });
  });

  describe('error cases', () => {
    it('hides receipts from another tenant', async () => {
      const acme = await seed('acme');
      const receipt = await acme.attach();
      const beta = await seed('beta');
      const own = beta.receipts;
      const foreign = `${beta.north.base}/expenses/${acme.expense.id}/receipts`;

      await expectError(
        await request(beta.admin.cookie, 'GET', `${own}/${receipt.id}/link`),
        404,
        'RECEIPT_NOT_FOUND',
      );
      await expectError(await request(beta.admin.cookie, 'GET', foreign), 404, 'EXPENSE_NOT_FOUND');
      for (const [method, path] of [
        ['GET', acme.receipts],
        ['GET', `${acme.receipts}/${receipt.id}/link`],
        ['DELETE', `${acme.receipts}/${receipt.id}`],
      ] as const) {
        const res = await request(beta.admin.cookie, method, path);
        expect([401, 403, 404]).toContain(res.status);
      }
      expect(await acme.list()).toEqual([receipt]);
    });

    it('refuses a type that is not accepted', async () => {
      const office = await seed();

      await expectError(
        await office.requestUpload('image/gif', 10),
        415,
        'RECEIPT_TYPE_UNSUPPORTED',
      );
    });

    it('refuses a file that only claims its type, and removes it', async () => {
      const office = await seed();
      const storageKey = await office.upload('application/pdf', JPEG);

      await expectError(await office.confirm(storageKey), 422, 'RECEIPT_CONTENT_MISMATCH');
      expect(await office.list()).toEqual([]);
      expect(keys()).toEqual([storageKey]);
    });

    it('refuses a file that is too large, asked for or uploaded', async () => {
      const office = await seed();
      await expectError(
        await office.requestUpload('image/jpeg', MAX_RECEIPT_BYTES + 1),
        413,
        'PAYLOAD_TOO_LARGE',
      );

      const storageKey = await office.upload('image/jpeg', JPEG);
      harness.privateStorage.put(
        storageKey,
        { contentType: 'image/jpeg', bytes: MAX_RECEIPT_BYTES + 1 },
        JPEG,
      );
      await expectError(await office.confirm(storageKey), 413, 'PAYLOAD_TOO_LARGE');
    });

    it('refuses a key that was not uploaded or not issued for the expense', async () => {
      const office = await seed();
      const res = await office.requestUpload('image/jpeg', 10);
      const { storageKey } = ReceiptUploadDtoSchema.parse(await res.json());

      await expectError(await office.confirm(storageKey), 422, 'RECEIPT_NOT_UPLOADED');
      await expectError(
        await office.confirm(storageKey.replace('uploads/', 'receipts/')),
        422,
        'RECEIPT_KEY_INVALID',
      );
    });

    it('needs each permission, and expense read to read a receipt', async () => {
      const office = await seed();
      const receipt = await office.attach();
      const link = `${office.receipts}/${receipt.id}/link`;
      const noReceiptRead = await office.member(office.north, 'clerk', ['office.expense.read']);
      const noExpenseRead = await office.member(office.north, 'filer', [
        'office.expense.receipt.read',
      ]);

      for (const { cookie } of [noReceiptRead, noExpenseRead]) {
        await expectError(await request(cookie, 'GET', office.receipts), 403, 'FORBIDDEN');
        await expectError(await request(cookie, 'GET', link), 403, 'FORBIDDEN');
      }
      await expectError(
        await office.requestUpload('image/jpeg', 10, noReceiptRead.cookie),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await request(noReceiptRead.cookie, 'DELETE', `${office.receipts}/${receipt.id}`),
        403,
        'FORBIDDEN',
      );
    });

    it('hides receipts from another office', async () => {
      const office = await seed();
      const receipt = await office.attach();
      const south = await office.addOffice('south');
      const outsider = await office.member(south, 'outsider');
      const path = `${south.base}/expenses/${office.expense.id}/receipts`;

      await expectError(await request(outsider.cookie, 'GET', office.receipts), 403, 'FORBIDDEN');
      await expectError(await request(outsider.cookie, 'GET', path), 404, 'EXPENSE_NOT_FOUND');
      await expectError(
        await request(outsider.cookie, 'GET', `${path}/${receipt.id}/link`),
        404,
        'EXPENSE_NOT_FOUND',
      );
      await expectError(
        await request(outsider.cookie, 'DELETE', `${path}/${receipt.id}`),
        404,
        'EXPENSE_NOT_FOUND',
      );
    });

    it('answers 503 on every route without private storage', async () => {
      const office = await seed();
      const receipt = await office.attach();
      const one = `${office.receipts}/${receipt.id}`;
      const calls: [Method, string, unknown?][] = [
        ['POST', `${office.receipts}/upload-url`, { contentType: 'image/jpeg', bytes: 10 }],
        ['POST', office.receipts, { storageKey: 'uploads/x' }],
        ['GET', office.receipts],
        ['GET', `${one}/link`],
        ['DELETE', one],
      ];

      for (const [method, path, body] of calls) {
        await expectError(
          await request(office.admin.cookie, method, path, body, bare),
          503,
          'RECEIPTS_NOT_CONFIGURED',
        );
      }
    });
  });
});
