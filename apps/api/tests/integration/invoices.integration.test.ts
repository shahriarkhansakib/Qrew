import {
  ApiErrorSchema,
  DEFAULT_INVOICE_NUMBERING,
  type InvoiceDocument,
  type InvoiceDto,
  InvoiceDtoSchema,
  InvoiceListDtoSchema,
  InvoicePreviewDtoSchema,
  InvoiceTemplateUpgradeDtoSchema,
} from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asOfficeId, asTenantId, type Permission } from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
import { customers, officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import {
  invoices,
  invoiceTemplates,
  invoiceTemplateVersions,
} from '../../src/modules/invoices/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [DESCRIPTION, QTY, RATE, AMOUNT, SECTION, BASE, TOTAL, VAT] = [1, 2, 3, 4, 5, 6, 7, 8].map(
  id,
) as [string, string, string, string, string, string, string, string];
const [FREIGHT, DUTY, HANDLING, NAME_CELL, REF_CELL, PICKED, ONE_OFF] = [
  20, 21, 22, 30, 31, 40, 41,
].map(id) as [string, string, string, string, string, string, string];

type Row = InvoiceDocument['reservedRows'][number];

function row(rowId: string, description: string, qty: string, rate: string): Row {
  return {
    id: rowId,
    origin: 'template',
    locked: false,
    cells: { [DESCRIPTION]: description, [QTY]: qty, [RATE]: rate },
    formula: null,
  };
}

function column(
  columnId: string,
  label: string,
  role: 'description' | 'amount' | null,
  formula: string | null = null,
) {
  return {
    id: columnId,
    label,
    type: role === 'description' ? ('text' as const) : ('number' as const),
    role,
    align: 'left' as const,
    width: null,
    options: [],
    formula,
    totaled: false,
    decimals: null,
  };
}

function cell(
  cellId: string,
  col: number,
  source: InvoiceDocument['header']['cells'][number]['source'],
) {
  return { id: cellId, row: 0, col, rowspan: 1, colspan: 1, label: 'Cell', source };
}

/** Freight (editable) and Duty (locked, 200), 10% VAT, and Handling in the catalog. */
function templateDocument(): InvoiceDocument {
  return {
    header: {
      cols: 2,
      rows: 1,
      cells: [
        cell(NAME_CELL, 0, { kind: 'client', field: 'name' }),
        cell(REF_CELL, 1, { kind: 'input', type: 'text', defaultValue: '' }),
      ],
    },
    constants: [],
    columns: [
      column(DESCRIPTION, 'Description', 'description'),
      column(QTY, 'Qty', null),
      column(RATE, 'Rate', null),
      column(AMOUNT, 'Amount', 'amount', `{{$tok:${QTY}}}*{{$tok:${RATE}}}`),
    ],
    sections: [
      {
        id: SECTION,
        title: 'Items',
        rows: [
          row(FREIGHT, 'Freight', '', '100'),
          { ...row(DUTY, 'Duty', '1', '200'), locked: true },
        ],
        charges: [{ id: VAT, label: 'VAT', formula: `{{$tok:${BASE}}}*0.1` }],
        baseId: BASE,
        subtotal: { label: 'Subtotal', formula: null },
      },
    ],
    reservedRows: [{ ...row(HANDLING, 'Handling', '', '50'), origin: 'reserved' }],
    grandTotal: { id: TOTAL, label: 'Total', formula: null },
  };
}

const rowsOf = (document: InvoiceDocument) => document.sections[0]?.rows as Row[];
const rowOf = (document: InvoiceDocument, rowId: string) =>
  rowsOf(document).find((r) => r.id === rowId) as Row;

/** The `PUT` body that would leave an invoice as it is. */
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

const KEYS = [
  'office.invoice.read',
  'office.invoice.general.create',
  'office.invoice.general.update',
  'office.invoice.rows.reserved',
  'office.invoice.rows.custom',
  'office.invoice.rows.arrange',
  'office.invoice.structure.formulas',
] as const satisfies readonly Permission[];

describe('draft invoices API', () => {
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

  async function seed() {
    const { authzRepo, tenancyRepo, officeModuleRepo } = harness.container;
    await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: 'acme', slug: 'acme' });
    const tenantId = asTenantId(tenant.id);
    const offices: string[] = [];
    for (const slug of ['north', 'south', 'closed']) {
      const office = await tenancyRepo.insertOffice({ tenantId: tenant.id, name: slug, slug });
      await harness.container.db
        .insert(officeSettings)
        .values({ tenantId: tenant.id, officeId: office.id, currency: 'BDT' });
      offices.push(office.id);
      if (slug !== 'closed') {
        await officeModuleRepo.enableModule({
          tenantId,
          officeId: asOfficeId(office.id),
          moduleKey: 'invoices',
          enabledBy: null,
        });
      }
    }
    const [north, south, closed] = offices as [string, string, string];

    async function member(key: string, permissions: readonly Permission[]): Promise<string> {
      const role = await authzRepo.insertCustomRole({
        tenantId,
        officeId: null,
        scopeType: 'tenant',
        key,
        name: key,
        permissions: [...permissions],
      });
      const membership = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: `${key}@acme.test`,
        name: key,
        roleId: role.id,
      });
      for (const officeId of offices) {
        const officeRole = await authzRepo.insertCustomRole({
          tenantId,
          officeId: asOfficeId(officeId),
          scopeType: 'office',
          key: `${key}-${officeId}`,
          name: key,
          permissions: [],
        });
        await tenancyRepo.insertOfficeAssignment({
          tenantId,
          officeId: asOfficeId(officeId),
          membershipId: membership.id,
          roleId: officeRole.id,
        });
      }
      const token = `token-${membership.id}`;
      await tenancyRepo.insertMemberSession({
        tenantId: tenant.id,
        membershipId: membership.id,
        tokenHash: hashMemberToken(token),
        expiresAt: new Date(Date.now() + 60_000),
      });
      return `qrew_member_session=${token}`;
    }

    const editor = await member('editor', KEYS);
    const typist = await member('typist', ['office.invoice.read', 'office.invoice.general.update']);

    const reader = await member('reader', ['office.invoice.read']);

    const client = async (officeId: string, name: string) => {
      const [created] = await db()
        .insert(customers)
        .values({ tenantId: tenant.id, officeId, name })
        .returning();
      return created?.id as string;
    };
    const scope = { tenantId: tenant.id, officeId: north };
    const template = async (code: string, published: boolean) => {
      const [created] = await db()
        .insert(invoiceTemplates)
        .values({
          ...scope,
          kind: 'general',
          name: code,
          code,
          document: templateDocument(),
          numbering: DEFAULT_INVOICE_NUMBERING,
          defaultDueDays: 7,
          defaultPaymentTerms: 'Net 7',
          latestVersionNo: published ? 1 : 0,
        })
        .returning();
      const templateId = created?.id as string;
      if (published) await publish(templateId, 1, templateDocument());
      return templateId;
    };
    const publish = async (templateId: string, versionNo: number, document: InvoiceDocument) => {
      await db()
        .insert(invoiceTemplateVersions)
        .values({ ...scope, templateId, versionNo, document });
    };

    const base = (officeId: string) => `/api/v1/tenants/${tenant.id}/offices/${officeId}/invoices`;
    return {
      editor,
      typist,
      reader,
      url: base(north),
      southUrl: base(south),
      closedUrl: base(closed),
      clientId: await client(north, 'Rahim Traders'),
      southClientId: await client(south, 'South Client'),
      templateId: await template('INV', true),
      draftTemplateId: await template('NEW', false),
      publish,
    };
  }

  function request(cookie: string, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) {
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

  async function invoiceFrom(res: Response, status = 200): Promise<InvoiceDto> {
    const json = await res.json();
    expect({ status: res.status, error: (json as { error?: unknown }).error }).toEqual({ status });
    return InvoiceDtoSchema.parse(json);
  }

  type Seed = Awaited<ReturnType<typeof seed>>;

  const create = async (world: Seed, extra: Record<string, unknown> = {}) =>
    invoiceFrom(
      await request(world.editor, 'POST', world.url, { templateId: world.templateId, ...extra }),
      201,
    );

  const save = async (world: Seed, invoiceId: string, body: unknown) =>
    invoiceFrom(await request(world.editor, 'PUT', `${world.url}/${invoiceId}`, body));

  describe('happy paths', () => {
    it('creates for a client, adds rows, and stores the total the preview showed', async () => {
      const world = await seed();
      const draft = await create(world, { clientId: world.clientId });
      expect(draft).toMatchObject({
        status: 'draft',
        draftNumber: 'DRAFT-INV-0001',
        currency: 'BDT',
        templateVersionNo: 1,
        billedTo: 'Rahim Traders',
        paymentTerms: 'Net 7',
        totalMinor: 22_000,
      });
      expect(draft.dueDate).not.toBeNull();

      const body = bodyOf(draft);
      rowOf(body.document, FREIGHT).cells[QTY] = '3';
      rowsOf(body.document).push(
        row(PICKED, 'Handling', '2', '50'),
        row(ONE_OFF, 'Porter', '1', '25'),
      );
      const previewRes = await request(
        world.editor,
        'POST',
        `${world.url}/${draft.id}/preview`,
        body,
      );
      const preview = InvoicePreviewDtoSchema.parse(await previewRes.json());
      /* (300 + 200 + 100 + 25) * 1.1 */
      expect(preview.computed?.totalMinor).toBe(68_750);
      const untouched = await invoiceFrom(
        await request(world.editor, 'GET', `${world.url}/${draft.id}`),
      );
      expect(untouched.totalMinor).toBe(22_000);

      const saved = await save(world, draft.id, body);
      expect(saved).toMatchObject({ totalMinor: 68_750, lockVersion: 1 });
      expect(rowOf(saved.document, PICKED).origin).toBe('reserved');
      expect(rowOf(saved.document, ONE_OFF).origin).toBe('custom');

      const log = await db().select().from(auditLogs).where(eq(auditLogs.targetId, draft.id));
      expect(log.map((entry) => entry.action).sort()).toEqual([
        'office.invoice.create',
        'office.invoice.update',
      ]);
    });

    it('takes a typed recipient, and lists and finds it', async () => {
      const world = await seed();
      const free = await create(world, { recipientName: 'Walk-in Karim' });
      await create(world, { clientId: world.clientId });
      expect(free.computed?.header.cells[0]?.value).toBe('Walk-in Karim');

      const find = async (query: string) => {
        const res = await request(world.editor, 'GET', `${world.url}?${query}`);
        return InvoiceListDtoSchema.parse(await res.json()).items.map((item) => item.billedTo);
      };
      expect(await find('search=karim')).toEqual(['Walk-in Karim']);
      expect(await find('search=rahim')).toEqual(['Rahim Traders']);
      expect(await find(`clientId=${world.clientId}&status=draft`)).toEqual(['Rahim Traders']);
      expect(await find('sort=number&order=asc')).toEqual(['Walk-in Karim', 'Rahim Traders']);
      expect(await find('from=2000-01-01')).toEqual([]);
    });
  });

  describe('edge cases', () => {
    it('skips a draft number that a changed code or reset period prints again', async () => {
      const world = await seed();
      const first = await create(world);
      expect(first.draftNumber).toBe('DRAFT-INV-0001');

      const change = (templateId: string, set: Partial<typeof invoiceTemplates.$inferInsert>) =>
        db().update(invoiceTemplates).set(set).where(eq(invoiceTemplates.id, templateId));

      /* Another template takes over the code; its own counter starts at 1. */
      await change(world.templateId, { code: 'OLD' });
      await change(world.draftTemplateId, { code: 'INV', latestVersionNo: 1 });
      await world.publish(world.draftTemplateId, 1, templateDocument());
      const reused = await create(world, { templateId: world.draftTemplateId });
      expect(reused.draftNumber).toBe('DRAFT-INV-0002');

      /* The same format under a new reset period starts a new counter. */
      const draft = { format: 'D-{YYYY}-{SEQ:4}', resetPeriod: 'never' as const };
      const { issued } = DEFAULT_INVOICE_NUMBERING;
      await change(world.templateId, { numbering: { draft, issued } });
      const before = [(await create(world)).draftNumber, (await create(world)).draftNumber];
      await change(world.templateId, {
        numbering: { draft: { ...draft, resetPeriod: 'yearly' }, issued },
      });
      const after = [(await create(world)).draftNumber, (await create(world)).draftNumber];
      expect(new Set([...before, ...after]).size).toBe(4);
    });

    it('reads the live client, saves formula errors, and keeps totals when rows move', async () => {
      const world = await seed();
      const draft = await create(world, { clientId: world.clientId });
      await db()
        .update(customers)
        .set({ name: 'Rahim & Sons' })
        .where(eq(customers.id, world.clientId));
      const renamed = await invoiceFrom(
        await request(world.editor, 'GET', `${world.url}/${draft.id}`),
      );
      expect(renamed.computed?.header.cells[0]?.value).toBe('Rahim & Sons');

      const moved = bodyOf(draft);
      rowsOf(moved.document).reverse();
      expect((await save(world, draft.id, moved)).totalMinor).toBe(draft.totalMinor);

      const broken = { ...bodyOf(draft), lockVersion: 1 };
      rowOf(broken.document, FREIGHT).formula = '1/0';
      const saved = await save(world, draft.id, broken);
      expect(saved.computed).toBeNull();
      expect(saved.problems.map((problem) => problem.code)).toContain('DIVISION_BY_ZERO');
    });

    it('leaves a draft alone on publish and lists what an upgrade drops', async () => {
      const world = await seed();
      let draft = await create(world);
      const body = bodyOf(draft);
      rowOf(body.document, FREIGHT).cells[QTY] = '3';
      body.headerValues = { [REF_CELL]: 'PO-7' };
      rowsOf(body.document).push(row(ONE_OFF, 'Porter', '1', '25'));
      draft = await save(world, draft.id, body);

      const next = templateDocument();
      rowsOf(next).pop(); // Duty is gone.
      rowOf(next, FREIGHT).cells[RATE] = '120';
      await world.publish(world.templateId, 2, next);

      const before = await invoiceFrom(
        await request(world.editor, 'GET', `${world.url}/${draft.id}`),
      );
      expect(before).toMatchObject({ templateVersionNo: 1, totalMinor: draft.totalMinor });

      const path = `${world.url}/${draft.id}/template-upgrade`;
      const upgrade = InvoiceTemplateUpgradeDtoSchema.parse(
        await (await request(world.editor, 'GET', path)).json(),
      );
      expect(upgrade.versionNo).toBe(2);
      const dropped = upgrade.differences.find((d) => d.target === 'row' && d.kind === 'removed');
      expect(dropped).toMatchObject({ id: DUTY, label: 'Duty', after: null });
      expect(dropped?.before).toContain('Amount: 200');

      const applied = await invoiceFrom(
        await request(world.editor, 'POST', path, { lockVersion: draft.lockVersion }),
      );
      expect(applied.templateVersionNo).toBe(2);
      expect(applied.headerValues).toEqual({ [REF_CELL]: 'PO-7' });
      expect(rowsOf(applied.document).map((r) => r.id)).toEqual([FREIGHT, ONE_OFF]);
      /* Quantity and rate are the invoice's: (300 + 25) * 1.1. */
      expect(applied.totalMinor).toBe(35_750);

      await expectError(
        await request(world.editor, 'POST', path, { lockVersion: applied.lockVersion }),
        409,
        'INVOICE_TEMPLATE_UP_TO_DATE',
      );
    });
  });

  describe('error cases', () => {
    it('refuses an unpublished template, both recipients, and foreign records', async () => {
      const world = await seed();
      const post = (url: string, body: unknown) => request(world.editor, 'POST', url, body);
      const templateId = world.templateId;

      await expectError(
        await post(world.url, { templateId: world.draftTemplateId }),
        409,
        'INVOICE_TEMPLATE_NOT_PUBLISHED',
      );
      await expectError(
        await post(world.url, { templateId, clientId: world.clientId, recipientName: 'X' }),
        422,
        'VALIDATION_ERROR',
      );
      await expectError(
        await post(world.url, { templateId, clientId: world.southClientId }),
        404,
        'CLIENT_NOT_FOUND',
      );
      await expectError(
        await post(world.southUrl, { templateId }),
        404,
        'INVOICE_TEMPLATE_NOT_FOUND',
      );
      await expectError(await post(world.closedUrl, { templateId }), 403, 'MODULE_NOT_ENABLED');

      const draft = await create(world);
      await expectError(
        await request(world.editor, 'GET', `${world.southUrl}/${draft.id}`),
        404,
        'INVOICE_NOT_FOUND',
      );
      await expectError(
        await request(world.editor, 'PUT', `${world.url}/${draft.id}`, {
          ...bodyOf(draft),
          clientId: world.southClientId,
        }),
        404,
        'CLIENT_NOT_FOUND',
      );
      await expectError(
        await request(world.typist, 'POST', world.url, { templateId }),
        403,
        'FORBIDDEN',
      );
    });

    it('does not let a reader preview another client', async () => {
      const world = await seed();
      const draft = await create(world);
      const preview = (cookie: string, body: unknown) =>
        request(cookie, 'POST', `${world.url}/${draft.id}/preview`, body);

      expect((await preview(world.reader, bodyOf(draft))).status).toBe(200);
      await expectError(
        await preview(world.reader, { ...bodyOf(draft), clientId: world.clientId }),
        403,
        'FORBIDDEN',
      );
      const exposed = bodyOf(draft);
      const header = exposed.document.header.cells[1] as { source: unknown };
      header.source = { kind: 'client', field: 'phone' };
      await expectError(await preview(world.typist, exposed), 403, 'FORBIDDEN');
    });

    it('lets one of two parallel writes win and refuses an oversized upgrade', async () => {
      const world = await seed();
      const draft = await create(world);
      const path = `${world.url}/${draft.id}`;
      const statuses = async (send: () => Response | Promise<Response>) =>
        (await Promise.all([send(), send()])).map((res) => res.status).sort();

      await world.publish(world.templateId, 2, templateDocument());
      const upgrade = () =>
        request(world.editor, 'POST', `${path}/template-upgrade`, { lockVersion: 0 });
      expect(await statuses(upgrade)).toEqual([200, 409]);

      const body = { ...bodyOf(draft), lockVersion: 1 };
      rowsOf(body.document).push(row(ONE_OFF, 'Porter', '1', '25'));
      expect(await statuses(() => request(world.editor, 'PUT', path, body))).toEqual([200, 409]);

      const full = templateDocument();
      rowsOf(full).push(
        ...Array.from({ length: 497 }, (_, i) => row(id(1000 + i), 'Line', '', '')),
      );
      await world.publish(world.templateId, 3, full);
      await expectError(
        await request(world.editor, 'GET', `${path}/template-upgrade`),
        409,
        'INVOICE_UPGRADE_INVALID',
      );

      const elsewhere = path.replace(/tenants\/[^/]+/, `tenants/${id(999)}`);
      expect([401, 403, 404]).toContain((await request(world.editor, 'GET', elsewhere)).status);
    });

    it('names the missing key, guards locked rows, stale saves and non-drafts', async () => {
      const world = await seed();
      const draft = await create(world);
      const path = `${world.url}/${draft.id}`;
      const put = (cookie: string, body: unknown) => request(cookie, 'PUT', path, body);

      const added = bodyOf(draft);
      rowsOf(added.document).push(row(ONE_OFF, 'Porter', '1', '25'));
      const denied = await expectError(await put(world.typist, added), 403, 'FORBIDDEN');
      expect(denied.message).toContain('office.invoice.rows.custom');

      const locked = bodyOf(draft);
      rowOf(locked.document, DUTY).cells[RATE] = '1';
      await expectError(await put(world.editor, locked), 422, 'INVOICE_ROW_LOCKED');

      const stored = await invoiceFrom(await request(world.editor, 'GET', path));
      expect(stored).toMatchObject({ lockVersion: 0, document: draft.document });

      const values = bodyOf(draft);
      rowOf(values.document, FREIGHT).cells[QTY] = '1';
      await invoiceFrom(await put(world.typist, values));
      await expectError(await put(world.typist, values), 409, 'INVOICE_VERSION_CONFLICT');

      await db()
        .update(invoices)
        .set({ status: 'void', voidReason: 'test', voidedAt: new Date() })
        .where(eq(invoices.id, draft.id));
      await expectError(
        await put(world.editor, { ...values, lockVersion: 1 }),
        409,
        'INVOICE_NOT_DRAFT',
      );
    });
  });
});
