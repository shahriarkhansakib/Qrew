import {
  ApiErrorSchema,
  DEFAULT_INVOICE_NUMBERING,
  type InvoiceDocument,
  type InvoiceDto,
  InvoiceDtoSchema,
  InvoiceListDtoSchema,
  InvoicePreviewDtoSchema,
  InvoiceRevisionDtoSchema,
  InvoiceRevisionListDtoSchema,
  InvoiceRevisionPreviewDtoSchema,
  IssuedInvoiceDtoSchema,
} from '@qrew/contracts';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asOfficeId, asTenantId, type Permission } from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
import { customers, officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import { ledgerEntries } from '../../src/modules/finances/infrastructure/schema.js';
import {
  invoiceTemplates,
  invoiceTemplateVersions,
} from '../../src/modules/invoices/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { addCalendarDays, getTodayDateString } from '../../src/shared/timezone.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [DESCRIPTION, QTY, RATE, AMOUNT, SECTION, BASE, TOTAL, VAT] = [1, 2, 3, 4, 5, 6, 7, 8].map(
  id,
) as [string, string, string, string, string, string, string, string];
const [FREIGHT, DUES, NAME_CELL, PICKED, MISSING] = [20, 21, 30, 40, 99].map(id) as [
  string,
  string,
  string,
  string,
  string,
];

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

/** One editable Freight row at 100 a unit, plus 10% VAT: a quantity of 1 totals 110.00. */
function templateDocument(): InvoiceDocument {
  return {
    header: {
      cols: 1,
      rows: 1,
      cells: [
        {
          id: NAME_CELL,
          row: 0,
          col: 0,
          rowspan: 1,
          colspan: 1,
          label: 'Client',
          source: { kind: 'client', field: 'name' },
        },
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
        rows: [row(FREIGHT, 'Freight', '1', '100')],
        charges: [{ id: VAT, label: 'VAT', formula: `{{$tok:${BASE}}}*0.1` }],
        baseId: BASE,
        subtotal: { label: 'Subtotal', formula: null },
      },
    ],
    reservedRows: [],
    grandTotal: { id: TOTAL, label: 'Total', formula: null },
  };
}

const rowsOf = (document: InvoiceDocument) => document.sections[0]?.rows as Row[];

const setCharge = (document: InvoiceDocument, formula: string) => {
  const charge = document.sections[0]?.charges[0];
  if (charge) charge.formula = formula;
};

/** The body of a revision that would leave the invoice as it is. */
const revisionOf = (invoice: InvoiceDto, reason = 'Correction') =>
  structuredClone({
    lockVersion: invoice.lockVersion,
    reason,
    refreshHeader: false,
    document: invoice.document,
    headerValues: invoice.headerValues,
    recipientName: invoice.recipientName,
    dueDate: invoice.dueDate,
    paymentTerms: invoice.paymentTerms,
    exchangeRate: invoice.exchangeRate,
  });

const withQty = (invoice: InvoiceDto, qty: string) => {
  const body = revisionOf(invoice);
  (rowsOf(body.document)[0] as Row).cells[QTY] = qty;
  return body;
};

const KEYS = [
  'office.invoice.read',
  'office.invoice.export',
  'office.invoice.general.create',
  'office.invoice.general.update',
  'office.invoice.general.issue',
  'office.invoice.general.revise.values',
  'office.invoice.general.revise.structure',
  'office.invoice.general.void',
  'office.invoice.rows.custom',
  'office.invoice.structure.formulas',
] as const satisfies readonly Permission[];

const ISSUED_FORMAT = 'INV-{YYYY}-{SEQ:4}';

describe('issuing, revising and voiding invoices', () => {
  let harness: TestHarness;
  const today = getTodayDateString();
  const year = Number(today.slice(0, 4));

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

  /** `finances` is left off: the ledger is posted to all the same. */
  async function seed() {
    const { authzRepo, tenancyRepo, officeModuleRepo } = harness.container;
    await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: 'acme', slug: 'acme' });
    const tenantId = asTenantId(tenant.id);
    const offices: string[] = [];
    for (const slug of ['north', 'south']) {
      const office = await tenancyRepo.insertOffice({ tenantId: tenant.id, name: slug, slug });
      await harness.container.db
        .insert(officeSettings)
        .values({ tenantId: tenant.id, officeId: office.id, currency: 'BDT' });
      offices.push(office.id);
      await officeModuleRepo.enableModule({
        tenantId,
        officeId: asOfficeId(office.id),
        moduleKey: 'invoices',
        enabledBy: null,
      });
    }
    const [north, south] = offices as [string, string];

    async function member(key: string, permissions: readonly Permission[]): Promise<string> {
      const membership = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: `${key}@acme.test`,
        name: key,
        roleId: null,
      });
      for (const officeId of offices) {
        const officeRole = await authzRepo.insertCustomRole({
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

    const [client] = await db()
      .insert(customers)
      .values({ tenantId: tenant.id, officeId: north, name: 'Rahim Traders' })
      .returning();
    const scope = { tenantId: tenant.id, officeId: north };
    const [template] = await db()
      .insert(invoiceTemplates)
      .values({
        ...scope,
        kind: 'general',
        name: 'Standard',
        code: 'INV',
        document: templateDocument(),
        numbering: {
          draft: DEFAULT_INVOICE_NUMBERING.draft,
          issued: { format: ISSUED_FORMAT, resetPeriod: 'yearly' },
        },
        latestVersionNo: 1,
      })
      .returning();
    const templateId = template?.id as string;
    await db()
      .insert(invoiceTemplateVersions)
      .values({ ...scope, templateId, versionNo: 1, document: templateDocument() });

    const base = (officeId: string) => `/api/v1/tenants/${tenant.id}/offices/${officeId}/invoices`;
    return {
      editor: await member('editor', KEYS),
      reviser: await member('reviser', [
        'office.invoice.read',
        'office.invoice.general.revise.values',
      ]),
      rowsOnly: await member('rows-only', [
        'office.invoice.read',
        'office.invoice.general.revise.values',
        'office.invoice.rows.custom',
      ]),
      arranger: await member('arranger', [
        'office.invoice.read',
        'office.invoice.general.revise.values',
        'office.invoice.general.revise.structure',
        'office.invoice.rows.arrange',
      ]),
      url: base(north),
      southUrl: base(south),
      clientId: client?.id as string,
      templateId,
    };
  }

  type Seed = Awaited<ReturnType<typeof seed>>;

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

  const post = (world: Seed, invoiceId: string, path: string, body: unknown) =>
    request(world.editor, 'POST', `${world.url}/${invoiceId}/${path}`, body);

  const get = async (world: Seed, invoiceId: string) =>
    invoiceFrom(await request(world.editor, 'GET', `${world.url}/${invoiceId}`));

  const draft = async (
    world: Seed,
    extra: Record<string, unknown> = { clientId: world.clientId },
  ) =>
    invoiceFrom(
      await request(world.editor, 'POST', world.url, { templateId: world.templateId, ...extra }),
      201,
    );

  const issue = async (world: Seed, invoice: InvoiceDto, issueDate?: string) =>
    invoiceFrom(
      await post(world, invoice.id, 'issue', { lockVersion: invoice.lockVersion, issueDate }),
    );

  const revise = async (world: Seed, invoiceId: string, body: unknown) =>
    invoiceFrom(await post(world, invoiceId, 'revisions', body), 201);

  const voidIt = async (world: Seed, invoice: InvoiceDto) =>
    invoiceFrom(
      await post(world, invoice.id, 'void', {
        lockVersion: invoice.lockVersion,
        reason: 'Cancelled',
      }),
    );

  /** A draft saved with another charge formula, to make it fail or go negative. */
  const draftWithCharge = async (world: Seed, formula: string) => {
    const created = await draft(world);
    const body = {
      lockVersion: created.lockVersion,
      document: structuredClone(created.document),
      headerValues: created.headerValues,
      clientId: created.clientId,
      recipientName: created.recipientName,
      issueDate: created.issueDate,
      dueDate: created.dueDate,
      paymentTerms: created.paymentTerms,
      exchangeRate: created.exchangeRate,
    };
    setCharge(body.document, formula);
    return invoiceFrom(await request(world.editor, 'PUT', `${world.url}/${created.id}`, body));
  };

  /** A template whose VAT names both of its rows: Freight 100 and Port dues 50, so 165.00. */
  const vatOnTwoRows = async (world: Seed) => {
    const document = templateDocument();
    rowsOf(document).push(row(DUES, 'Port dues', '1', '50'));
    setCharge(document, `({{$tok:${FREIGHT}}}+{{$tok:${DUES}}})*0.1`);
    await db()
      .update(invoiceTemplateVersions)
      .set({ document })
      .where(eq(invoiceTemplateVersions.templateId, world.templateId));
  };

  /** The body of a draft save. */
  const saveOf = (
    { reason: _reason, refreshHeader: _refresh, ...body }: ReturnType<typeof revisionOf>,
    invoice: InvoiceDto,
  ) => ({
    ...body,
    clientId: invoice.clientId,
    issueDate: invoice.issueDate,
  });

  const withoutDues = (invoice: InvoiceDto) => {
    const body = revisionOf(invoice);
    rowsOf(body.document).pop();
    return body;
  };

  const DUES_MISSING = [
    {
      code: 'ROW_NOT_ON_INVOICE',
      message: "'Port dues' is not on this invoice, so it counts as 0",
      location: { kind: 'charge', sectionId: SECTION, chargeId: VAT },
    },
  ];

  const ledger = async () => {
    const entries = await db().select().from(ledgerEntries).orderBy(asc(ledgerEntries.id));
    return {
      entries: entries.map((entry) => [entry.kind, entry.amountMinor]),
      balance: entries.reduce((sum, entry) => sum + entry.amountMinor, 0),
      sources: new Set(entries.map((entry) => `${entry.sourceType}:${entry.sourceId}`)),
    };
  };

  const pdf = (world: Seed, invoiceId: string, query = '') =>
    request(world.editor, 'GET', `${world.url}/${invoiceId}/pdf${query}`);

  describe('happy paths', () => {
    it('issues, revises and voids, keeping the balance and all revisions in step', async () => {
      const world = await seed();
      const created = await draft(world);

      const issued = await issue(world, created);
      expect(issued).toMatchObject({
        status: 'issued',
        draftNumber: created.draftNumber,
        issuedNumber: `INV-${year}-0001`,
        issueDate: today,
        totalMinor: 11_000,
        revisionNo: 0,
        pdfWarnings: [],
      });
      expect((await ledger()).entries).toEqual([['charge', 11_000]]);

      const revised = await revise(world, issued.id, withQty(issued, '3'));
      expect(revised).toMatchObject({
        issuedNumber: issued.issuedNumber,
        issueDate: today,
        totalMinor: 33_000,
        revisionNo: 1,
      });
      expect((await ledger()).balance).toBe(33_000);

      /* A change that leaves the total alone posts nothing. */
      const reworded = await revise(world, issued.id, {
        ...revisionOf(revised),
        paymentTerms: 'Cash',
      });
      expect(reworded.revisionNo).toBe(2);
      expect((await ledger()).entries).toHaveLength(3);

      const voided = await voidIt(world, reworded);
      expect(voided).toMatchObject({ status: 'void', voidReason: 'Cancelled', totalMinor: 33_000 });
      const books = await ledger();
      expect(books.entries).toEqual([
        ['charge', 11_000],
        ['charge_reversal', -11_000],
        ['charge', 33_000],
        ['charge_reversal', -33_000],
      ]);
      expect(books.balance).toBe(0);
      expect(books.sources).toEqual(new Set([`invoice:${issued.id}`]));

      const list = InvoiceRevisionListDtoSchema.parse(
        await (await request(world.editor, 'GET', `${world.url}/${issued.id}/revisions`)).json(),
      );
      expect(list.items.map((item) => [item.revisionNo, item.totalMinor, item.reason])).toEqual([
        [0, 11_000, null],
        [1, 33_000, 'Correction'],
        [2, 33_000, 'Correction'],
      ]);
      const first = InvoiceRevisionDtoSchema.parse(
        await (await request(world.editor, 'GET', `${world.url}/${issued.id}/revisions/0`)).json(),
      );
      expect(first.computed.totalMinor).toBe(11_000);

      const log = await db().select().from(auditLogs).where(eq(auditLogs.targetId, issued.id));
      expect(log.map((entry) => entry.action).sort()).toEqual([
        'office.invoice.create',
        'office.invoice.issue',
        'office.invoice.revise',
        'office.invoice.revise',
        'office.invoice.void',
      ]);
    });

    it('serves the PDF of a draft, an issued invoice and an old revision', async () => {
      const world = await seed();
      const created = await draft(world);
      const draftPdf = await pdf(world, created.id);
      expect(draftPdf.status).toBe(200);
      expect(draftPdf.headers.get('content-type')).toBe('application/pdf');
      expect(draftPdf.headers.get('content-disposition')).toContain(`${created.draftNumber}.pdf`);
      const bytes = new Uint8Array(await draftPdf.arrayBuffer());
      expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');

      const issued = await issue(world, created);
      await revise(world, issued.id, withQty(issued, '2'));
      for (const query of ['', '?revision=0']) {
        const res = await pdf(world, issued.id, query);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-disposition')).toContain(`INV-${year}-0001.pdf`);
      }
      await expectError(
        await pdf(world, issued.id, '?revision=9'),
        404,
        'INVOICE_REVISION_NOT_FOUND',
      );
    });
  });

  describe('a formula that names a removed row', () => {
    it('counts it as 0 and says so on the draft, the preview and the issue', async () => {
      const world = await seed();
      await vatOnTwoRows(world);
      const created = await draft(world);
      expect(created).toMatchObject({ totalMinor: 16_500, formulaWarnings: [] });

      const body = saveOf(withoutDues(created), created);
      const preview = InvoicePreviewDtoSchema.parse(
        await (await post(world, created.id, 'preview', body)).json(),
      );
      expect(preview).toMatchObject({ problems: [], formulaWarnings: DUES_MISSING });
      expect(preview.computed?.totalMinor).toBe(11_000);

      const saved = await invoiceFrom(
        await request(world.editor, 'PUT', `${world.url}/${created.id}`, body),
      );
      expect(saved).toMatchObject({ totalMinor: 11_000, formulaWarnings: DUES_MISSING });
      expect((await get(world, created.id)).formulaWarnings).toEqual(DUES_MISSING);
      expect((await pdf(world, created.id)).status).toBe(200);

      const res = await post(world, created.id, 'issue', { lockVersion: saved.lockVersion });
      expect(IssuedInvoiceDtoSchema.parse(await res.json())).toMatchObject({
        totalMinor: 11_000,
        formulaWarnings: DUES_MISSING,
        warnings: [],
      });
      expect((await ledger()).entries).toEqual([['charge', 11_000]]);
      expect((await get(world, created.id)).formulaWarnings).toEqual([]);
    });

    it('does the same when a revision removes it', async () => {
      const world = await seed();
      await vatOnTwoRows(world);
      const issued = await issue(world, await draft(world));
      expect(issued.formulaWarnings).toEqual([]);

      const body = withoutDues(issued);
      const preview = InvoiceRevisionPreviewDtoSchema.parse(
        await (await post(world, issued.id, 'revisions/preview', body)).json(),
      );
      expect(preview.formulaWarnings).toEqual(DUES_MISSING);
      const revised = await revise(world, issued.id, body);
      expect(revised).toMatchObject({ totalMinor: 11_000, formulaWarnings: DUES_MISSING });
      expect((await ledger()).balance).toBe(11_000);
    });

    it('reads the version the invoice was made from, not the latest one', async () => {
      const world = await seed();
      await vatOnTwoRows(world);
      const created = await draft(world);
      const [version] = await db()
        .select()
        .from(invoiceTemplateVersions)
        .where(eq(invoiceTemplateVersions.templateId, world.templateId));
      await db()
        .insert(invoiceTemplateVersions)
        .values({
          tenantId: version?.tenantId as string,
          officeId: version?.officeId as string,
          templateId: world.templateId,
          versionNo: 2,
          document: templateDocument(),
        });
      const body = saveOf(withoutDues(created), created);
      const saved = await invoiceFrom(
        await request(world.editor, 'PUT', `${world.url}/${created.id}`, body),
      );
      expect(saved.formulaWarnings).toEqual(DUES_MISSING);
    });

    it('still refuses an id the template never had', async () => {
      const world = await seed();
      await vatOnTwoRows(world);
      const broken = await draftWithCharge(world, `{{$tok:${DUES}}}+{{$tok:${MISSING}}}`);
      expect(broken).toMatchObject({ computed: null, formulaWarnings: [] });
      expect(broken.problems.map((problem) => problem.code)).toEqual(['UNKNOWN_TOKEN']);
    });
  });

  describe('edge cases', () => {
    it('stores .5 and 12. in the plain form', async () => {
      const world = await seed();
      const created = await draft(world);
      const body = { ...saveOf(withQty(created, '.5'), created), exchangeRate: '122.' };
      body.document.constants = [{ id: PICKED, label: 'Rate', value: '-.5' }];
      const saved = await invoiceFrom(
        await request(world.editor, 'PUT', `${world.url}/${created.id}`, body),
      );
      expect(saved).toMatchObject({ exchangeRate: '122', totalMinor: 5_500 });
      expect(saved.document.constants[0]?.value).toBe('-0.5');
      expect(saved.computed?.sections[0]?.rows[0]?.cells[QTY]).toBe('0.5');
    });

    it('numbers two invoices issued at once consecutively', async () => {
      const world = await seed();
      const drafts = [await draft(world), await draft(world)];
      const issued = await Promise.all(drafts.map((invoice) => issue(world, invoice)));
      expect(issued.map((invoice) => invoice.issuedNumber).sort()).toEqual([
        `INV-${year}-0001`,
        `INV-${year}-0002`,
      ]);
      expect((await ledger()).balance).toBe(22_000);
    });

    it('consumes no number when an issue fails, before or after the number is taken', async () => {
      const world = await seed();
      const broken = await draftWithCharge(world, `{{$tok:${MISSING}}}`);
      const negative = await draftWithCharge(world, '0-500');
      await expectError(
        await post(world, broken.id, 'issue', { lockVersion: broken.lockVersion }),
        422,
        'INVOICE_FORMULA_ERROR',
      );
      await expectError(
        await post(world, negative.id, 'issue', { lockVersion: negative.lockVersion }),
        422,
        'INVOICE_NEGATIVE_TOTAL',
      );
      expect((await issue(world, await draft(world))).issuedNumber).toBe(`INV-${year}-0001`);
      expect((await ledger()).entries).toHaveLength(1);
    });

    it('takes the counter of the issue date when backdated, and skips used numbers', async () => {
      const world = await seed();
      await issue(world, await draft(world));
      const lastYear = `${year - 1}-12-31`;
      const backdated = await issue(world, await draft(world), lastYear);
      expect(backdated).toMatchObject({
        issuedNumber: `INV-${year - 1}-0001`,
        issueDate: lastYear,
      });

      /* A new reset period starts a new counter, which would print the first number again. */
      await db()
        .update(invoiceTemplates)
        .set({
          numbering: {
            draft: DEFAULT_INVOICE_NUMBERING.draft,
            issued: { format: ISSUED_FORMAT, resetPeriod: 'never' },
          },
        })
        .where(eq(invoiceTemplates.id, world.templateId));
      expect((await issue(world, await draft(world))).issuedNumber).toBe(`INV-${year}-0002`);
    });

    it('keeps the printed client until a revision refreshes it', async () => {
      const world = await seed();
      const issued = await issue(world, await draft(world));
      await db()
        .update(customers)
        .set({ name: 'Rahim & Sons রহিম' })
        .where(eq(customers.id, world.clientId));

      const kept = await get(world, issued.id);
      expect(kept.billedTo).toBe('Rahim Traders');
      expect(kept.computed?.header.cells[0]?.value).toBe('Rahim Traders');
      const list = InvoiceListDtoSchema.parse(
        await (await request(world.editor, 'GET', world.url)).json(),
      );
      expect(list.items[0]?.billedTo).toBe('Rahim Traders');

      const values = await revise(world, issued.id, withQty(kept, '2'));
      expect(values.computed?.header.cells[0]?.value).toBe('Rahim Traders');

      const refresh = { ...revisionOf(values), refreshHeader: true };
      const preview = InvoiceRevisionPreviewDtoSchema.parse(
        await (await post(world, issued.id, 'revisions/preview', refresh)).json(),
      );
      expect(preview.differences.map((difference) => difference.target)).toEqual([
        'header',
        'field',
      ]);
      const refreshed = await revise(world, issued.id, refresh);
      expect(refreshed.billedTo).toBe('Rahim & Sons রহিম');
      expect(refreshed.pdfWarnings).toContain('Billed to');
    });

    it('makes one reversal of two simultaneous voids', async () => {
      const world = await seed();
      const issued = await issue(world, await draft(world));
      const body = { lockVersion: issued.lockVersion, reason: 'Twice' };
      const responses = await Promise.all([
        post(world, issued.id, 'void', body),
        post(world, issued.id, 'void', body),
      ]);
      expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
      expect((await ledger()).entries).toEqual([
        ['charge', 11_000],
        ['charge_reversal', -11_000],
      ]);
    });

    it('posts once when the same draft is issued, or the same revision saved, twice', async () => {
      const world = await seed();
      const created = await draft(world);
      const lock = { lockVersion: created.lockVersion };
      const issues = await Promise.all([
        post(world, created.id, 'issue', lock),
        post(world, created.id, 'issue', lock),
      ]);
      expect(issues.map((res) => res.status).sort()).toEqual([200, 409]);

      const body = withQty(await get(world, created.id), '2');
      const revisions = await Promise.all([
        post(world, created.id, 'revisions', body),
        post(world, created.id, 'revisions', body),
      ]);
      expect(revisions.map((res) => res.status).sort()).toEqual([201, 409]);
      expect((await ledger()).entries).toEqual([
        ['charge', 11_000],
        ['charge_reversal', -11_000],
        ['charge', 22_000],
      ]);
    });

    it('never computes a draft that was voided with formula errors', async () => {
      const world = await seed();
      const broken = await draftWithCharge(world, `{{$tok:${MISSING}}}`);
      const voided = await voidIt(world, broken);
      expect(voided).toMatchObject({ computed: null, problems: [], billedTo: null });
      const list = InvoiceListDtoSchema.parse(
        await (await request(world.editor, 'GET', world.url)).json(),
      );
      expect(list.items[0]?.billedTo).toBeNull();
      await expectError(await pdf(world, voided.id), 409, 'INVOICE_NOT_PRINTABLE');
    });

    it('lists a reordered row in the revision preview', async () => {
      const world = await seed();
      const issued = await issue(world, await draft(world));
      const added = revisionOf(issued);
      rowsOf(added.document).push(row(PICKED, 'Porter', '1', '25'));
      const two = await revise(world, issued.id, added);
      const swapped = revisionOf(two);
      rowsOf(swapped.document).reverse();
      /* Moving rows needs a key the editor of this test does not hold. */
      await expectError(
        await post(world, issued.id, 'revisions/preview', swapped),
        403,
        'FORBIDDEN',
      );
      const preview = InvoiceRevisionPreviewDtoSchema.parse(
        await (
          await request(
            world.arranger,
            'POST',
            `${world.url}/${issued.id}/revisions/preview`,
            swapped,
          )
        ).json(),
      );
      expect(preview.differences.map((d) => [d.target, d.label, d.before, d.after])).toEqual([
        ['row', 'Porter', 'Position 2', 'Position 1'],
        ['row', 'Freight', 'Position 1', 'Position 2'],
      ]);
    });

    it('posts nothing for a free-standing or zero invoice, or for voiding a draft', async () => {
      const world = await seed();
      await issue(world, await draft(world, { recipientName: 'Walk-in' }));
      const zero = await issue(world, await draftWithCharge(world, `0-{{$tok:${BASE}}}`));
      expect(zero.totalMinor).toBe(0);
      const unissued = await draft(world);
      const voided = await voidIt(world, unissued);
      expect(voided).toMatchObject({ status: 'void', issuedNumber: null, totalMinor: 11_000 });
      expect((await pdf(world, voided.id)).status).toBe(200);
      expect((await ledger()).entries).toEqual([]);
    });
  });

  describe('error cases', () => {
    it('refuses bad dates, stale versions and a second issue', async () => {
      const world = await seed();
      const created = await draft(world);
      const { lockVersion } = created;
      await expectError(
        await post(world, created.id, 'issue', {
          lockVersion,
          issueDate: addCalendarDays(today, 1),
        }),
        422,
        'VALIDATION_ERROR',
      );
      await expectError(
        await post(world, created.id, 'issue', { lockVersion: lockVersion + 1 }),
        409,
        'INVOICE_VERSION_CONFLICT',
      );
      const issued = await issue(world, created);
      await expectError(
        await post(world, issued.id, 'issue', { lockVersion: issued.lockVersion }),
        409,
        'INVOICE_NOT_DRAFT',
      );
      await expectError(
        await post(world, issued.id, 'revisions', {
          ...revisionOf(issued),
          dueDate: addCalendarDays(today, -1),
        }),
        422,
        'VALIDATION_ERROR',
      );
    });

    it('refuses to revise a draft or void invoice, or to save no change', async () => {
      const world = await seed();
      const created = await draft(world);
      await expectError(
        await post(world, created.id, 'revisions', revisionOf(created)),
        409,
        'INVOICE_NOT_ISSUED',
      );
      const issued = await issue(world, created);
      for (const refreshHeader of [false, true]) {
        await expectError(
          await post(world, issued.id, 'revisions', { ...revisionOf(issued), refreshHeader }),
          409,
          'INVOICE_REVISION_NO_CHANGES',
        );
      }
      await expectError(
        await post(world, issued.id, 'revisions', { ...revisionOf(issued), reason: ' ' }),
        422,
        'VALIDATION_ERROR',
      );
      await expectError(
        await post(world, issued.id, 'void', { lockVersion: issued.lockVersion }),
        422,
        'VALIDATION_ERROR',
      );
      const voided = await voidIt(world, issued);
      await expectError(
        await post(world, voided.id, 'revisions', withQty(voided, '2')),
        409,
        'INVOICE_NOT_ISSUED',
      );
      await expectError(
        await post(world, voided.id, 'void', { lockVersion: voided.lockVersion, reason: 'Again' }),
        409,
        'INVOICE_ALREADY_VOID',
      );
    });

    it('needs the structure and row keys to add a row, and the route keys otherwise', async () => {
      const world = await seed();
      const issued = await issue(world, await draft(world));
      const added = revisionOf(issued);
      rowsOf(added.document).push(row(PICKED, 'Porter', '1', '25'));
      for (const path of ['revisions', 'revisions/preview']) {
        const res = await request(
          world.reviser,
          'POST',
          `${world.url}/${issued.id}/${path}`,
          added,
        );
        await expectError(res, 403, 'FORBIDDEN');
      }
      /* `revise.structure` alone is not enough without the row key, nor the reverse. */
      for (const cookie of [world.arranger, world.rowsOnly]) {
        const res = await request(cookie, 'POST', `${world.url}/${issued.id}/revisions`, added);
        await expectError(res, 403, 'FORBIDDEN');
      }
      const valuesRes = await request(
        world.reviser,
        'POST',
        `${world.url}/${issued.id}/revisions`,
        withQty(issued, '2'),
      );
      expect(valuesRes.status).toBe(201);
      for (const [method, path] of [
        ['POST', 'void'],
        ['POST', 'issue'],
        ['GET', 'pdf'],
      ] as const) {
        const res = await request(world.reviser, method, `${world.url}/${issued.id}/${path}`);
        await expectError(res, 403, 'FORBIDDEN');
      }
    });

    it('answers 404 for an invoice of another office', async () => {
      const world = await seed();
      const issued = await issue(world, await draft(world));
      const at = `${world.southUrl}/${issued.id}`;
      const lock = { lockVersion: issued.lockVersion, reason: 'Elsewhere' };
      for (const [method, path, body] of [
        ['POST', 'issue', { lockVersion: issued.lockVersion }],
        ['POST', 'void', lock],
        ['POST', 'revisions', revisionOf(issued)],
        ['POST', 'revisions/preview', revisionOf(issued)],
        ['GET', 'revisions', undefined],
        ['GET', 'revisions/0', undefined],
        ['GET', 'pdf', undefined],
      ] as const) {
        const res = await request(world.editor, method, `${at}/${path}`, body);
        await expectError(res, 404, 'INVOICE_NOT_FOUND');
      }
    });
  });
});
