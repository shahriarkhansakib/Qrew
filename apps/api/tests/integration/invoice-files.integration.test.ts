import {
  ApiErrorSchema,
  type InvoiceDocument,
  type InvoiceDto,
  InvoiceDtoSchema,
  InvoiceListDtoSchema,
  InvoicePreviewDtoSchema,
  InvoiceRevisionPreviewDtoSchema,
  type InvoiceTemplateDto,
} from '@qrew/contracts';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asOfficeId, asTenantId, type Permission } from '../../src/modules/authz/index.js';
import {
  fieldDefinitions,
  officeSettings,
} from '../../src/modules/commerce/infrastructure/schema.js';
import { opsFiles } from '../../src/modules/files/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { officeModules } from '../../src/modules/tenancy/infrastructure/schema.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [DESCRIPTION, AMOUNT, SECTION, BASE, TOTAL, ROW] = [1, 2, 3, 4, 5, 6].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
];
const [FEE_CELL, TITLE_CELL, CLIENT_CELL] = [20, 21, 22].map(id) as [string, string, string];

const headerCell = (cellId: string, rowNo: number, field: string) => ({
  id: cellId,
  row: rowNo,
  col: 0,
  rowspan: 1,
  colspan: 1,
  label: field,
  source: { kind: 'file' as const, field },
});

/** One row: the file's `service_fee` plus its filing expenses. */
function fileDocument(): InvoiceDocument {
  return {
    header: {
      cols: 1,
      rows: 3,
      cells: [
        headerCell(FEE_CELL, 0, 'service_fee'),
        headerCell(TITLE_CELL, 1, 'title'),
        headerCell(CLIENT_CELL, 2, 'client_name'),
      ],
    },
    constants: [],
    columns: [
      {
        id: DESCRIPTION,
        label: 'Description',
        type: 'text',
        role: 'description',
        align: 'left',
        width: null,
        options: [],
        formula: null,
        totaled: false,
        decimals: null,
      },
      {
        id: AMOUNT,
        label: 'Amount',
        type: 'number',
        role: 'amount',
        align: 'right',
        width: null,
        options: [],
        formula: null,
        totaled: false,
        decimals: null,
      },
    ],
    sections: [
      {
        id: SECTION,
        title: 'Charges',
        rows: [
          {
            id: ROW,
            origin: 'template',
            locked: false,
            cells: { [DESCRIPTION]: 'Service' },
            formula: `{{$tok:${FEE_CELL}}}+{{$tok:EXP_FILING}}`,
          },
        ],
        charges: [],
        baseId: BASE,
        subtotal: { label: 'Subtotal', formula: null },
      },
    ],
    reservedRows: [],
    grandTotal: { id: TOTAL, label: 'Total', formula: null },
  };
}

const SHARED_KEYS = [
  'office.invoice.read',
  'office.invoice.export',
  'office.invoice_template.read',
  'office.invoice_template.create',
  'office.invoice_template.header_fields',
  'office.invoice_template.rows',
  'office.invoice_template.reserved_items',
  'office.invoice_template.layout',
  'office.invoice_template.publish',
  'office.invoice_template.numbering',
  'office.invoice.structure.formulas',
] as const satisfies readonly Permission[];

const FILE_KEYS = [
  ...SHARED_KEYS,
  'office.invoice.file.create',
  'office.invoice.file.update',
  'office.invoice.file.issue',
  'office.invoice.file.revise.values',
  'office.invoice.file.void',
  'office.invoice.rows.reserved',
  'office.finance.ledger.record_payment',
  'office.finance.payment_methods.manage',
  'office.ops.file.create',
  'office.ops.file.stages.configure',
  'office.client.create',
  'office.wallet.create',
  'office.wallet.adjust',
  'office.expense_category.manage',
  'office.expense.create',
  'office.expense.void',
] as const satisfies readonly Permission[];

const GENERAL_KEYS = [
  ...SHARED_KEYS,
  'office.invoice.general.create',
  'office.invoice.general.update',
  'office.invoice.general.issue',
] as const satisfies readonly Permission[];

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';

describe('invoices of a file', () => {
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

  const db = () => harness.container.db;

  function request(cookie: string, method: Method, path: string, body?: unknown) {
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

  async function ok<T>(res: Response | Promise<Response>, status = 200): Promise<T> {
    const response = await res;
    const json = (await response.json()) as { error?: unknown };
    expect({ status: response.status, error: json.error }).toEqual({ status });
    return json as T;
  }

  async function expectError(res: Response, status: number, code: string) {
    const { error } = ApiErrorSchema.parse(await res.json());
    expect({ status: res.status, code: error.code }).toEqual({ status, code });
    return error;
  }

  async function seed() {
    const { authzRepo, tenancyRepo, officeModuleRepo } = harness.container;
    await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: 'acme', slug: 'acme' });
    const tenantId = asTenantId(tenant.id);
    const offices: string[] = [];
    const modules = [
      'ops_files',
      'clients',
      'wallets',
      'expenses',
      'office_config',
      'invoices',
      'invoice_templates',
      'finances',
    ] as const;
    for (const slug of ['north', 'south']) {
      const office = await tenancyRepo.insertOffice({ tenantId: tenant.id, name: slug, slug });
      await db()
        .insert(officeSettings)
        .values({ tenantId: tenant.id, officeId: office.id, currency: 'BDT' });
      for (const moduleKey of modules) {
        await officeModuleRepo.enableModule({
          tenantId,
          officeId: asOfficeId(office.id),
          moduleKey,
          enabledBy: null,
        });
      }
      offices.push(office.id);
    }
    const [north, south] = offices as [string, string];

    async function member(key: string, permissions: readonly Permission[]) {
      const membership = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: `${key}@acme.test`,
        name: key,
        roleId: null,
      });
      for (const officeId of offices) {
        const role = await authzRepo.insertCustomRole({
          tenantId,
          officeId: asOfficeId(officeId),
          scopeType: 'office',
          key: `${key}-${officeId}`,
          name: key,
          permissions: [...permissions],
        });
        await tenancyRepo.insertOfficeAssignment({
          tenantId,
          officeId: asOfficeId(officeId),
          membershipId: membership.id,
          roleId: role.id,
        });
      }
      const token = `token-${membership.id}`;
      await tenancyRepo.insertMemberSession({
        tenantId: tenant.id,
        membershipId: membership.id,
        tokenHash: hashMemberToken(token),
        expiresAt: new Date(Date.now() + 60_000),
      });
      return { cookie: `qrew_member_session=${token}`, membershipId: membership.id };
    }

    const filer = await member('filer', FILE_KEYS);
    const general = await member('general', GENERAL_KEYS);
    const cookie = filer.cookie;
    const base = (officeId: string) => `/api/v1/tenants/${tenant.id}/offices/${officeId}`;
    const url = base(north);
    const post = <T>(path: string, body: unknown, status = 201) =>
      ok<T>(request(cookie, 'POST', path, body), status);

    for (const officeId of offices) {
      await post(`${base(officeId)}/modules/ops_files/stages`, { key: 'open', name: 'Open' });
    }
    await db().insert(fieldDefinitions).values({
      tenantId: tenant.id,
      officeId: north,
      entity: 'file',
      key: 'service_fee',
      label: 'Service fee',
      type: 'number',
    });
    const client = await post<{ id: string }>(`${url}/commerce/customers`, { name: 'Rahim' });
    const other = await post<{ id: string }>(`${url}/commerce/customers`, { name: 'Karim' });
    const file = async (path: string, body: unknown) =>
      (await post<{ id: string }>(`${path}/files`, body)).id;
    const fileId = await file(url, {
      title: 'Import permit',
      clientId: client.id,
      fields: { service_fee: 100 },
    });
    const looseFileId = await file(url, { title: 'No client', fields: { service_fee: 100 } });
    const southFileId = await file(base(south), { title: 'South' });

    const wallet = await post<{ id: string }>(`${url}/wallets`, {
      ownerMembershipId: filer.membershipId,
    });
    await post(`${url}/wallets/${wallet.id}/adjustments`, {
      amountMinor: 1_000_000,
      reason: 'Float',
    });
    const category = await post<{ id: string }>(`${url}/expense-categories`, {
      token: 'FILING',
      name: 'Filing',
    });
    const spend = (amountMinor: number) =>
      post<{ id: string }>(`${url}/expenses`, {
        walletId: wallet.id,
        categoryId: category.id,
        amountMinor,
        description: 'Fee',
        fileId,
      });

    const templates = `${url}/invoice-templates`;
    /** Creates, saves and publishes a template of this kind with the document. */
    async function publish(kind: 'file' | 'general', code: string, document: InvoiceDocument) {
      const created = await post<InvoiceTemplateDto>(templates, { kind, name: code, code });
      const saved = await ok<InvoiceTemplateDto>(
        request(cookie, 'PUT', `${templates}/${created.id}/draft`, {
          lockVersion: created.lockVersion,
          document,
        }),
      );
      expect(saved.problems).toEqual([]);
      await post(`${templates}/${created.id}/publish`, { lockVersion: saved.lockVersion });
      return created.id;
    }
    const templateId = await publish('file', 'FIL', fileDocument());

    return {
      cookie,
      generalCookie: general.cookie,
      url,
      invoices: `${url}/invoices`,
      templates,
      templateId,
      publish,
      tenantId: tenant.id,
      officeId: north,
      fileId,
      looseFileId,
      southFileId,
      clientId: client.id,
      otherClientId: other.id,
      walletUrl: `${url}/expenses`,
      spend,
    };
  }

  type World = Awaited<ReturnType<typeof seed>>;

  const create = (world: World, extra: Record<string, unknown> = {}, cookie = world.cookie) =>
    request(cookie, 'POST', world.invoices, {
      templateId: world.templateId,
      fileId: world.fileId,
      ...extra,
    });

  const parsed = async (res: Response | Promise<Response>, status = 200): Promise<InvoiceDto> =>
    InvoiceDtoSchema.parse(await ok(res, status));

  const draft = (world: World, extra: Record<string, unknown> = {}) =>
    parsed(create(world, extra), 201);

  const read = (world: World, invoiceId: string) =>
    parsed(request(world.cookie, 'GET', `${world.invoices}/${invoiceId}`));

  const listOf = async (world: World, fileId: string) =>
    InvoiceListDtoSchema.parse(
      await ok(request(world.cookie, 'GET', `${world.invoices}?fileId=${fileId}&order=asc`)),
    ).items;

  const bodyOf = (invoice: InvoiceDto) =>
    structuredClone({
      lockVersion: invoice.lockVersion,
      document: invoice.document,
      headerValues: invoice.headerValues,
      clientId: invoice.clientId,
      recipientName: invoice.recipientName,
      issueDate: invoice.issueDate,
      dueDate: invoice.dueDate,
      paymentTerms: invoice.paymentTerms,
      exchangeRate: invoice.exchangeRate,
    });

  const revisionOf = (invoice: InvoiceDto, refreshHeader: boolean) => {
    const { clientId: _client, issueDate: _date, ...body } = bodyOf(invoice);
    return { ...body, refreshHeader, reason: 'Correction' };
  };

  const issue = (world: World, invoice: InvoiceDto) =>
    request(world.cookie, 'POST', `${world.invoices}/${invoice.id}/issue`, {
      lockVersion: invoice.lockVersion,
    });

  const setFields = (fileId: string, fields: Record<string, unknown>) =>
    db().update(opsFiles).set({ fields }).where(eq(opsFiles.id, fileId));

  const headerOf = (invoice: InvoiceDto) =>
    invoice.computed?.header.cells.map((cell) => cell.value);

  describe('happy paths', () => {
    it('totals the file field and its expenses, and follows both while a draft', async () => {
      const world = await seed();
      await world.spend(5_000);
      const created = await draft(world);

      expect(created).toMatchObject({
        kind: 'file',
        fileId: world.fileId,
        fileNumber: 'FILE-0001',
        clientId: world.clientId,
        billedTo: 'Rahim',
        totalMinor: 15_000,
        problems: [],
      });
      expect(headerOf(created)).toEqual(['100', 'Import permit', 'Rahim']);
      expect(created.computed?.expenseValues).toEqual({ EXP_FILING: '50.00' });

      await setFields(world.fileId, { service_fee: 200 });
      await world.spend(1_000);
      expect((await read(world, created.id)).totalMinor).toBe(26_000);
      expect((await listOf(world, world.fileId)).map((item) => item.totalMinor)).toEqual([26_000]);
    });

    it('leaves a voided expense out', async () => {
      const world = await seed();
      const expense = await world.spend(5_000);
      const created = await draft(world);
      await ok(
        request(world.cookie, 'POST', `${world.walletUrl}/${expense.id}/void`, { reason: 'Twice' }),
      );
      expect((await read(world, created.id)).totalMinor).toBe(10_000);
    });

    it('freezes the values on issue, numbers by the file and lists every invoice of it', async () => {
      const world = await seed();
      await ok(
        request(world.cookie, 'PUT', `${world.templates}/${world.templateId}/numbering`, {
          draft: { format: 'D-{FILE_NO}-{SEQ}', resetPeriod: 'never' },
          issued: { format: '{FILE_NO}-{SEQ:2}', resetPeriod: 'never' },
        }),
      );
      await world.spend(5_000);
      const first = await draft(world);
      expect(first.draftNumber).toBe('D-FILE-0001-1');
      const issued = await parsed(issue(world, first));
      expect(issued).toMatchObject({ issuedNumber: 'FILE-0001-01', totalMinor: 15_000 });

      await setFields(world.fileId, { service_fee: 900 });
      await world.spend(1_000);
      const after = await read(world, first.id);
      expect(after.totalMinor).toBe(15_000);
      expect(headerOf(after)).toEqual(['100', 'Import permit', 'Rahim']);

      const second = await draft(world);
      expect((await listOf(world, world.fileId)).map((item) => [item.id, item.totalMinor])).toEqual(
        [
          [first.id, 15_000],
          [second.id, 96_000],
        ],
      );
    });
  });

  describe('edge cases', () => {
    it('keeps file values through a revision until they are refreshed, showing what changes', async () => {
      const world = await seed();
      await world.spend(5_000);
      const issued = await parsed(issue(world, await draft(world)));
      await setFields(world.fileId, { service_fee: 200 });
      await world.spend(1_000);
      const revisions = `${world.invoices}/${issued.id}/revisions`;

      const preview = async (refresh: boolean) =>
        InvoiceRevisionPreviewDtoSchema.parse(
          await ok(
            request(world.cookie, 'POST', `${revisions}/preview`, revisionOf(issued, refresh)),
          ),
        );
      const kept = await preview(false);
      expect(kept.computed?.totalMinor).toBe(15_000);
      expect(kept.differences).toEqual([]);
      await expectError(
        await request(world.cookie, 'POST', revisions, revisionOf(issued, false)),
        409,
        'INVOICE_REVISION_NO_CHANGES',
      );

      const fresh = await preview(true);
      expect(fresh.computed?.totalMinor).toBe(26_000);
      expect(fresh.differences).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ target: 'header', before: '100', after: '200' }),
          expect.objectContaining({ label: 'EXP_FILING', before: '50.00', after: '60.00' }),
        ]),
      );
      const revised = await parsed(
        request(world.cookie, 'POST', revisions, revisionOf(issued, true)),
        201,
      );
      expect(revised).toMatchObject({ totalMinor: 26_000, revisionNo: 1 });
    });

    it('takes a typed recipient for a file without a client', async () => {
      const world = await seed();
      const created = await draft(world, {
        fileId: world.looseFileId,
        recipientName: 'Walk-in',
      });
      expect(created).toMatchObject({ clientId: null, billedTo: 'Walk-in', totalMinor: 10_000 });
      expect(headerOf(created)).toEqual(['100', 'No client', '']);
    });

    it('shows a problem on the cell of a removed or non-numeric field', async () => {
      const world = await seed();
      const created = await draft(world);
      for (const [fields, code] of [
        [{}, 'FILE_VALUE_MISSING'],
        [{ service_fee: 'soon' }, 'FILE_VALUE_NOT_NUMERIC'],
      ] as const) {
        await setFields(world.fileId, fields);
        const broken = await read(world, created.id);
        expect(broken.computed).toBeNull();
        expect(broken.totalMinor).toBe(0);
        expect(broken.problems).toEqual([
          expect.objectContaining({ code, location: { kind: 'header', cellId: FEE_CELL } }),
        ]);
      }
      await expectError(await issue(world, created), 422, 'INVOICE_FORMULA_ERROR');
    });

    it('lets a reader preview the draft but not a file field it does not show', async () => {
      const world = await seed();
      const created = await draft(world);
      const preview = (body: ReturnType<typeof bodyOf>) =>
        request(world.generalCookie, 'POST', `${world.invoices}/${created.id}/preview`, body);

      const same = InvoicePreviewDtoSchema.parse(await ok(preview(bodyOf(created))));
      expect(same.computed?.totalMinor).toBe(10_000);

      const peeking = bodyOf(created);
      const cell = peeking.document.header.cells[1];
      if (cell) cell.source = { kind: 'file', field: 'stage' };
      await expectError(await preview(peeking), 403, 'FORBIDDEN');
    });

    it('previews an inserted catalog row with an expense token the invoice did not read', async () => {
      const world = await seed();
      await world.spend(5_000);
      const document = fileDocument();
      const row = document.sections[0]?.rows[0];
      if (row) row.formula = '1';
      document.reservedRows.push({
        id: id(30),
        origin: 'reserved',
        locked: false,
        cells: { [DESCRIPTION]: 'Filing' },
        formula: '{{$tok:EXP_FILING}}',
      });
      const templateId = await world.publish('file', 'CAT', document);
      const created = await draft(world, { templateId });
      const body = bodyOf(created);
      body.document.sections[0]?.rows.push({
        id: id(31),
        origin: 'reserved',
        locked: false,
        cells: { [DESCRIPTION]: 'Filing' },
        formula: '{{$tok:EXP_FILING}}',
      });
      const preview = InvoicePreviewDtoSchema.parse(
        await ok(request(world.cookie, 'POST', `${world.invoices}/${created.id}/preview`, body)),
      );
      expect(preview.computed?.totalMinor).toBe(5_100);
    });

    it('records payments on a file while its invoice is saved, without a deadlock', async () => {
      const world = await seed();
      const method = await ok<{ id: string }>(
        request(world.cookie, 'POST', `${world.url}/finances/payment-methods`, {
          name: 'Courier cheque',
        }),
        201,
      );
      let invoice = await draft(world);
      for (let round = 0; round < 15; round += 1) {
        const [payment, saved] = await Promise.all([
          request(
            world.cookie,
            'POST',
            `${world.url}/finances/clients/${world.clientId}/payments`,
            {
              amountMinor: 100,
              paidOn: '2026-01-01',
              methodId: method.id,
              fileId: world.fileId,
            },
          ),
          request(world.cookie, 'PUT', `${world.invoices}/${invoice.id}`, bodyOf(invoice)),
        ]);
        expect([payment.status, saved.status]).toEqual([201, 200]);
        invoice = InvoiceDtoSchema.parse(await saved.json());
      }
    });
  });

  describe('error cases', () => {
    it('does not issue once the file has moved to another client', async () => {
      const world = await seed();
      const created = await draft(world);
      await db()
        .update(opsFiles)
        .set({ clientId: world.otherClientId })
        .where(eq(opsFiles.id, world.fileId));
      await expectError(await issue(world, created), 422, 'FILE_CLIENT_MISMATCH');
    });

    it('needs the ops_files module for a new file invoice', async () => {
      const world = await seed();
      await db()
        .delete(officeModules)
        .where(
          and(eq(officeModules.officeId, world.officeId), eq(officeModules.moduleKey, 'ops_files')),
        );
      await expectError(await create(world), 403, 'MODULE_NOT_ENABLED');
    });

    it('refuses file values in a general template and a general invoice', async () => {
      const world = await seed();
      const created = await ok<InvoiceTemplateDto>(
        request(world.cookie, 'POST', world.templates, {
          kind: 'general',
          name: 'G',
          code: 'GEN',
        }),
        201,
      );
      await expectError(
        await request(world.cookie, 'PUT', `${world.templates}/${created.id}/draft`, {
          lockVersion: created.lockVersion,
          document: fileDocument(),
        }),
        422,
        'VALIDATION_ERROR',
      );
      await expectError(
        await request(world.cookie, 'POST', world.templates, {
          kind: 'general',
          name: 'Copy',
          code: 'CPY',
          sourceTemplateId: world.templateId,
        }),
        422,
        'VALIDATION_ERROR',
      );

      const plain = fileDocument();
      plain.header = { cols: 1, rows: 1, cells: [] };
      const row = plain.sections[0]?.rows[0];
      if (row) row.formula = '1';
      const generalId = await world.publish('general', 'PLN', plain);
      const invoice = await parsed(
        request(world.generalCookie, 'POST', world.invoices, { templateId: generalId }),
        201,
      );
      const body = bodyOf(invoice);
      const changed = body.document.sections[0]?.rows[0];
      if (changed) changed.formula = '{{$tok:EXP_FILING}}';
      await expectError(
        await request(world.generalCookie, 'PUT', `${world.invoices}/${invoice.id}`, body),
        422,
        'VALIDATION_ERROR',
      );
    });

    it('refuses a missing, foreign, cancelled or archived file, and a client that is not its own', async () => {
      const world = await seed();
      await expectError(await create(world, { fileId: undefined }), 422, 'VALIDATION_ERROR');
      await expectError(await create(world, { fileId: world.southFileId }), 404, 'FILE_NOT_FOUND');
      await expectError(
        await create(world, { clientId: world.otherClientId }),
        422,
        'FILE_CLIENT_MISMATCH',
      );
      const created = await draft(world);
      await expectError(
        await request(world.cookie, 'PUT', `${world.invoices}/${created.id}`, {
          ...bodyOf(created),
          clientId: world.otherClientId,
        }),
        422,
        'FILE_CLIENT_MISMATCH',
      );

      const file = eq(opsFiles.id, world.fileId);
      await db().update(opsFiles).set({ lifecycle: 'cancelled' }).where(file);
      await expectError(await create(world), 409, 'FILE_CANCELLED');
      await db()
        .update(opsFiles)
        .set({ lifecycle: 'completed', archivedAt: new Date() })
        .where(file);
      await expectError(await create(world), 409, 'RECORD_ARCHIVED');
    });

    it('needs the file keys for a file invoice, and the general keys do not give them', async () => {
      const world = await seed();
      await expectError(await create(world, {}, world.generalCookie), 403, 'FORBIDDEN');
      const created = await draft(world);
      const invoice = `${world.invoices}/${created.id}`;
      const cookie = world.generalCookie;
      await expectError(await request(cookie, 'PUT', invoice, bodyOf(created)), 403, 'FORBIDDEN');
      for (const [method, path] of [
        ['GET', 'template-upgrade'],
        ['POST', 'revisions'],
        ['POST', 'revisions/preview'],
      ] as const) {
        const body = method === 'GET' ? undefined : revisionOf(created, false);
        await expectError(
          await request(cookie, method, `${invoice}/${path}`, body),
          403,
          'FORBIDDEN',
        );
      }
      for (const action of ['issue', 'void']) {
        const body = {
          lockVersion: created.lockVersion,
          ...(action === 'void' && { reason: 'x' }),
        };
        await expectError(
          await request(cookie, 'POST', `${invoice}/${action}`, body),
          403,
          'FORBIDDEN',
        );
      }
    });
  });
});
