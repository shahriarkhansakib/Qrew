import {
  ApiErrorSchema,
  ClientBalanceListDtoSchema,
  FinanceSummaryDtoSchema,
  type InvoiceDocument,
  type InvoiceDto,
  InvoiceDtoSchema,
  InvoiceListDtoSchema,
  InvoiceSeriesDtoSchema,
  InvoiceSeriesListDtoSchema,
  type InvoiceTemplateDto,
  InvoiceTemplateDtoSchema,
  IssuedInvoiceDtoSchema,
  LedgerStatementDtoSchema,
  PaymentListDtoSchema,
} from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DrizzleOfficeCurrencyRelabelAdapter } from '../../src/composition/office-currency-relabel-adapter.js';
import { asOfficeId, asTenantId, type Permission } from '../../src/modules/authz/index.js';
import { officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { addCalendarDays, getTodayDateString } from '../../src/shared/timezone.js';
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

const column = (columnId: string, type: 'text' | 'number', role: 'description' | 'amount') => ({
  id: columnId,
  label: role,
  type,
  role,
  align: 'left' as const,
  width: null,
  options: [],
  formula: null,
  totaled: false,
  decimals: null,
});

/** One row whose amount is typed, or computed from `formula`. */
function oneRow(amount: string, formula: string | null = null): InvoiceDocument {
  return {
    header: { cols: 1, rows: 1, cells: [] },
    constants: [],
    columns: [column(DESCRIPTION, 'text', 'description'), column(AMOUNT, 'number', 'amount')],
    sections: [
      {
        id: SECTION,
        title: 'Charges',
        rows: [
          {
            id: ROW,
            origin: 'template',
            locked: false,
            cells: {
              [DESCRIPTION]: 'Service',
              ...(formula === null ? { [AMOUNT]: amount } : {}),
            },
            formula,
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

const KEYS = [
  'office.invoice.read',
  'office.invoice.export',
  'office.invoice_template.read',
  'office.invoice_template.create',
  'office.invoice_template.header_fields',
  'office.invoice_template.rows',
  'office.invoice_template.reserved_items',
  'office.invoice_template.layout',
  'office.invoice_template.publish',
  'office.invoice.structure.formulas',
  'office.invoice.general.create',
  'office.invoice.general.update',
  'office.invoice.general.issue',
  'office.invoice.general.void',
  'office.invoice.general.revise.values',
  'office.invoice.file.create',
  'office.invoice.file.update',
  'office.invoice.file.issue',
  'office.finance.ledger.read',
  'office.finance.ledger.record_payment',
  'office.finance.ledger.adjust',
  'office.ops.file.create',
  'office.ops.file.stages.configure',
  'office.client.create',
  'office.client.update',
  'office.wallet.create',
  'office.wallet.adjust',
  'office.expense_category.manage',
  'office.expense.create',
] as const satisfies readonly Permission[];

const NUMBER_KEYS = [
  'office.invoice_template.numbering',
  'office.invoice.number.type',
] as const satisfies readonly Permission[];

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';

describe('invoice currency, estimates and number series', () => {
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
  const today = () => getTodayDateString(new Date());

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

  async function expectError(res: Response | Promise<Response>, status: number, code: string) {
    const response = await res;
    const { error } = ApiErrorSchema.parse(await response.json());
    expect({ status: response.status, code: error.code }).toEqual({ status, code });
    return error;
  }

  async function seed() {
    const { authzRepo, tenancyRepo, officeModuleRepo } = harness.container;
    await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: 'acme', slug: 'acme' });
    const tenantId = asTenantId(tenant.id);
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'north',
      slug: 'north',
    });
    const officeId = asOfficeId(office.id);
    await db()
      .insert(officeSettings)
      .values({ tenantId: tenant.id, officeId: office.id, currency: 'BDT' });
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
    for (const moduleKey of modules) {
      await officeModuleRepo.enableModule({ tenantId, officeId, moduleKey, enabledBy: null });
    }

    async function member(key: string, permissions: readonly Permission[]) {
      const membership = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: `${key}@acme.test`,
        name: key,
        roleId: null,
      });
      const role = await authzRepo.insertCustomRole({
        tenantId,
        officeId,
        scopeType: 'office',
        key,
        name: key,
        permissions: [...permissions],
      });
      await tenancyRepo.insertOfficeAssignment({
        tenantId,
        officeId,
        membershipId: membership.id,
        roleId: role.id,
      });
      const token = `token-${membership.id}`;
      await tenancyRepo.insertMemberSession({
        tenantId: tenant.id,
        membershipId: membership.id,
        tokenHash: hashMemberToken(token),
        expiresAt: new Date(Date.now() + 600_000),
      });
      return { cookie: `qrew_member_session=${token}`, membershipId: membership.id };
    }

    const lead = await member('lead', [...KEYS, ...NUMBER_KEYS]);
    const clerk = await member('clerk', KEYS);
    const { cookie } = lead;
    const url = `/api/v1/tenants/${tenant.id}/offices/${office.id}`;
    const post = <T>(path: string, body: unknown, status = 201) =>
      ok<T>(request(cookie, 'POST', path, body), status);

    const client = await post<{ id: string }>(`${url}/commerce/customers`, { name: 'Rahim' });
    const templates = `${url}/invoice-templates`;

    /** Creates, saves and publishes a template. */
    async function template(
      code: string,
      options: {
        kind?: 'general' | 'file';
        document?: InvoiceDocument;
        currency?: string;
        documentType?: 'bill' | 'estimate';
      } = {},
    ): Promise<InvoiceTemplateDto> {
      const { kind = 'general', document = oneRow('100'), ...extra } = options;
      const created = await post<InvoiceTemplateDto>(templates, {
        kind,
        name: code,
        code,
        ...extra,
      });
      const saved = await ok<InvoiceTemplateDto>(
        request(cookie, 'PUT', `${templates}/${created.id}/draft`, {
          lockVersion: created.lockVersion,
          document,
        }),
      );
      expect(saved.problems).toEqual([]);
      const published = await post(`${templates}/${created.id}/publish`, {
        lockVersion: saved.lockVersion,
      });
      expect(published).toBeDefined();
      return InvoiceTemplateDtoSchema.parse(
        await ok(request(cookie, 'GET', `${templates}/${created.id}`)),
      );
    }

    return {
      cookie,
      clerkCookie: clerk.cookie,
      membershipId: lead.membershipId,
      tenantId: tenant.id,
      officeId: office.id,
      url,
      templates,
      invoices: `${url}/invoices`,
      series: `${url}/invoice-number-series`,
      finances: `${url}/finances`,
      clientId: client.id,
      template,
      post,
    };
  }

  type World = Awaited<ReturnType<typeof seed>>;

  const parsed = async (res: Response | Promise<Response>, status = 200): Promise<InvoiceDto> =>
    InvoiceDtoSchema.parse(await ok(res, status));

  const draft = (world: World, templateId: string, extra: Record<string, unknown> = {}) =>
    parsed(
      request(world.cookie, 'POST', world.invoices, {
        templateId,
        clientId: world.clientId,
        ...extra,
      }),
      201,
    );

  const issueRequest = (
    world: World,
    invoice: InvoiceDto,
    extra: Record<string, unknown> = {},
    cookie = world.cookie,
  ) =>
    request(cookie, 'POST', `${world.invoices}/${invoice.id}/issue`, {
      lockVersion: invoice.lockVersion,
      ...extra,
    });

  const issue = async (world: World, invoice: InvoiceDto, extra: Record<string, unknown> = {}) =>
    IssuedInvoiceDtoSchema.parse(await ok(issueRequest(world, invoice, extra)));

  const issueNew = async (world: World, templateId: string, extra: Record<string, unknown> = {}) =>
    issue(world, await draft(world, templateId), extra);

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

  const put = (world: World, invoice: InvoiceDto, changes: Record<string, unknown>) =>
    parsed(
      request(world.cookie, 'PUT', `${world.invoices}/${invoice.id}`, {
        ...bodyOf(invoice),
        ...changes,
      }),
    );

  const statement = async (world: World, currency?: string) =>
    LedgerStatementDtoSchema.parse(
      await ok(
        request(
          world.cookie,
          'GET',
          `${world.finances}/clients/${world.clientId}/ledger${currency ? `?currency=${currency}` : ''}`,
        ),
      ),
    );

  const balancesOf = async (world: World) =>
    Object.fromEntries((await statement(world)).balances.map((b) => [b.currency, b.balanceMinor]));

  async function pay(world: World, amountMinor: number, currency?: string) {
    const methods = await ok<{ items: { id: string }[] }>(
      request(world.cookie, 'GET', `${world.finances}/payment-methods`),
    );
    await world.post(`${world.finances}/clients/${world.clientId}/payments`, {
      amountMinor,
      paidOn: today(),
      methodId: methods.items[0]?.id,
      ...(currency ? { currency } : {}),
    });
  }

  const addSeries = async (world: World, body: Record<string, unknown>) =>
    InvoiceSeriesDtoSchema.parse(await ok(request(world.cookie, 'POST', world.series, body), 201));

  const patchTemplate = (
    world: World,
    templateId: string,
    body: Record<string, unknown>,
    cookie = world.cookie,
  ) => request(cookie, 'PATCH', `${world.templates}/${templateId}`, body);

  /** A template printing `{PREFIX}{SEQ}` (or the given format) on the series. */
  async function onSeries(
    world: World,
    code: string,
    seriesId: string,
    issued: { format: string; resetPeriod: 'never' | 'yearly' } = {
      format: '{PREFIX}{SEQ}',
      resetPeriod: 'never',
    },
  ) {
    const template = await world.template(code);
    await ok(
      request(world.cookie, 'PUT', `${world.templates}/${template.id}/numbering`, {
        draft: { format: 'DRAFT-{PREFIX}-{SEQ}', resetPeriod: 'never' },
        issued,
      }),
    );
    await ok(patchTemplate(world, template.id, { numberSeriesId: seriesId }));
    return template.id;
  }

  /** A USD file invoice whose one row is the file's filing expenses (BDT). */
  async function usdFileInvoice(world: World, spentMinor: number) {
    await world.post(`${world.url}/modules/ops_files/stages`, { key: 'open', name: 'Open' });
    const file = await world.post<{ id: string }>(`${world.url}/files`, {
      title: 'Import permit',
      clientId: world.clientId,
    });
    const wallet = await world.post<{ id: string }>(`${world.url}/wallets`, {
      ownerMembershipId: world.membershipId,
    });
    await world.post(`${world.url}/wallets/${wallet.id}/adjustments`, {
      amountMinor: 10_000_000,
      reason: 'Float',
    });
    const category = await world.post<{ id: string }>(`${world.url}/expense-categories`, {
      token: 'FILING',
      name: 'Filing',
    });
    await world.post(`${world.url}/expenses`, {
      walletId: wallet.id,
      categoryId: category.id,
      amountMinor: spentMinor,
      description: 'Fee',
      fileId: file.id,
    });
    const template = await world.template('FIL', {
      kind: 'file',
      currency: 'USD',
      document: oneRow('0', '{{$tok:EXP_FILING}}'),
    });
    return draft(world, template.id, { fileId: file.id });
  }

  describe('happy paths', () => {
    it('keeps one balance per currency, and a payment moves only its own', async () => {
      const world = await seed();
      const usd = await world.template('USD', { currency: 'USD' });
      const bdt = await world.template('BDT');
      expect([usd.currency, bdt.currency]).toEqual(['USD', 'BDT']);

      const usdBill = await issueNew(world, usd.id);
      expect(usdBill).toMatchObject({ currency: 'USD', totalMinor: 10_000 });
      await issueNew(world, bdt.id);
      await pay(world, 4_000);

      expect(await balancesOf(world)).toEqual({ BDT: 6_000, USD: 10_000 });
      expect(await statement(world)).toMatchObject({ currency: 'BDT', balanceMinor: 6_000 });
      const dollars = await statement(world, 'USD');
      expect(dollars).toMatchObject({ currency: 'USD', balanceMinor: 10_000 });
      expect(dollars.items.map((entry) => entry.currency)).toEqual(['USD']);

      await pay(world, 12_000, 'USD');
      expect(await balancesOf(world)).toEqual({ BDT: 6_000, USD: -2_000 });

      const list = ClientBalanceListDtoSchema.parse(
        await ok(request(world.cookie, 'GET', `${world.finances}/balances`)),
      );
      expect(list.items[0]?.balanceMinor).toBe(6_000);
      expect(list.items[0]?.balances).toEqual([
        { currency: 'BDT', balanceMinor: 6_000, availableCreditMinor: 0 },
        { currency: 'USD', balanceMinor: -2_000, availableCreditMinor: 2_000 },
      ]);
      const summary = FinanceSummaryDtoSchema.parse(
        await ok(request(world.cookie, 'GET', `${world.finances}/summary`)),
      );
      expect(summary).toMatchObject({
        totalOwedMinor: 6_000,
        totalCreditMinor: 0,
        collectedThisMonthMinor: 4_000,
      });
      expect(summary.byCurrency).toEqual([
        {
          currency: 'BDT',
          totalOwedMinor: 6_000,
          totalCreditMinor: 0,
          collectedThisMonthMinor: 4_000,
        },
        {
          currency: 'USD',
          totalOwedMinor: 0,
          totalCreditMinor: 2_000,
          collectedThisMonthMinor: 12_000,
        },
      ]);
      const payments = PaymentListDtoSchema.parse(
        await ok(request(world.cookie, 'GET', `${world.finances}/payments`)),
      );
      expect(payments.totalMinor).toBe(4_000);
      expect(payments.totals).toEqual([
        { currency: 'BDT', totalMinor: 4_000 },
        { currency: 'USD', totalMinor: 12_000 },
      ]);
    });

    it('revises and voids a USD bill in USD', async () => {
      const world = await seed();
      const usd = await world.template('USD', { currency: 'USD' });
      const issued = await issueNew(world, usd.id);

      const { clientId: _client, issueDate: _date, ...body } = bodyOf(issued);
      const row = body.document.sections[0]?.rows[0];
      if (!row) throw new Error('the bill has no row');
      row.cells[AMOUNT] = '150';
      const revised = await parsed(
        request(world.cookie, 'POST', `${world.invoices}/${issued.id}/revisions`, {
          ...body,
          refreshHeader: false,
          reason: 'Price',
        }),
        201,
      );
      expect(await balancesOf(world)).toEqual({ BDT: 0, USD: 15_000 });

      await ok(
        request(world.cookie, 'POST', `${world.invoices}/${issued.id}/void`, {
          lockVersion: revised.lockVersion,
          reason: 'Cancelled',
        }),
      );
      expect(await balancesOf(world)).toEqual({ BDT: 0, USD: 0 });
    });

    it('converts BDT expenses into a USD file invoice by dividing by the rate', async () => {
      const world = await seed();
      /* BDT 12,200.00 at BDT 122 per USD 1 is USD 100.00; multiplying would give 1,488,400.00. */
      const created = await usdFileInvoice(world, 1_220_000);
      const rated = await put(world, created, { exchangeRate: '122' });
      expect(rated).toMatchObject({ currency: 'USD', totalMinor: 10_000, problems: [] });
      expect(rated.computed?.expenseValues).toEqual({ EXP_FILING: '100.00' });
      expect(rated.computed?.officeExpenseValues).toEqual({ EXP_FILING: '12200.00' });

      const issued = await issue(world, rated);
      expect(issued.totalMinor).toBe(10_000);
      expect(await balancesOf(world)).toEqual({ BDT: 0, USD: 10_000 });
    });

    it('relabels only what is in the office currency', async () => {
      const world = await seed();
      const usd = await world.template('USD', { currency: 'USD' });
      const bdt = await world.template('BDT');
      await issueNew(world, usd.id);
      const printed = await issueNew(world, bdt.id);
      const usdDraft = await draft(world, usd.id);
      const bdtDraft = await draft(world, bdt.id);

      const scope = { tenantId: asTenantId(world.tenantId), officeId: asOfficeId(world.officeId) };
      await db().transaction(async (tx) => {
        await tx
          .update(officeSettings)
          .set({ currency: 'INR' })
          .where(eq(officeSettings.officeId, world.officeId));
        await new DrizzleOfficeCurrencyRelabelAdapter(db()).relabelStoredCurrencies(
          scope,
          'INR',
          tx as never,
        );
      });

      expect(await balancesOf(world)).toEqual({ INR: 10_000, USD: 10_000 });
      const list = InvoiceListDtoSchema.parse(
        await ok(request(world.cookie, 'GET', world.invoices)),
      );
      const currencyOf = Object.fromEntries(list.items.map((item) => [item.id, item.currency]));
      expect(currencyOf[usdDraft.id]).toBe('USD');
      expect(currencyOf[bdtDraft.id]).toBe('INR');
      expect(currencyOf[printed.id]).toBe('BDT');
    });

    it('drafts, issues and voids an estimate without touching the ledger', async () => {
      const world = await seed();
      const bill = await world.template('BIL');
      const quote = await world.template('EST', { documentType: 'estimate' });
      /* Each kind of document has its own default. */
      expect([bill.isDefault, quote.isDefault]).toEqual([true, true]);
      await issueNew(world, bill.id);
      const estimate = await issueNew(world, quote.id);
      expect(estimate).toMatchObject({ documentType: 'estimate', status: 'issued' });
      expect((await statement(world)).balanceMinor).toBe(10_000);

      const estimates = InvoiceListDtoSchema.parse(
        await ok(request(world.cookie, 'GET', `${world.invoices}?documentType=estimate`)),
      );
      expect(estimates.items.map((item) => item.id)).toEqual([estimate.id]);

      await ok(
        request(world.cookie, 'POST', `${world.invoices}/${estimate.id}/void`, {
          lockVersion: estimate.lockVersion,
          reason: 'Declined',
        }),
      );
      expect((await statement(world)).items).toHaveLength(1);
    });

    it('counts two templates on one series from 80', async () => {
      const world = await seed();
      const series = await addSeries(world, {
        name: 'Office',
        prefix: 'Q-',
        resetPeriod: 'never',
        nextNumber: 80,
      });
      const a = await onSeries(world, 'AAA', series.id);
      const b = await onSeries(world, 'BBB', series.id);
      const numbers: (string | null)[] = [];
      for (const templateId of [a, b, a]) {
        numbers.push((await issueNew(world, templateId)).issuedNumber);
      }
      expect(numbers).toEqual(['Q-80', 'Q-81', 'Q-82']);
      const listed = InvoiceSeriesListDtoSchema.parse(
        await ok(request(world.cookie, 'GET', world.series)),
      );
      expect(listed.items).toMatchObject([{ name: 'Office', nextNumber: 83 }]);
    });

    it('gives twelve issues at once twelve numbers in a row', async () => {
      const world = await seed();
      const series = await addSeries(world, { name: 'Office', resetPeriod: 'never' });
      const a = await onSeries(world, 'AAA', series.id);
      const b = await onSeries(world, 'BBB', series.id);
      const drafts: InvoiceDto[] = [];
      for (let n = 0; n < 12; n += 1) drafts.push(await draft(world, n % 2 ? a : b));

      const issued = await Promise.all(drafts.map((invoice) => issue(world, invoice)));
      const numbers = issued.map((invoice) => Number(invoice.issuedNumber)).sort((x, y) => x - y);
      expect(numbers).toEqual(Array.from({ length: 12 }, (_, n) => n + 1));
    });

    it("counts a backdated invoice in its own year's counter", async () => {
      const world = await seed();
      const series = await addSeries(world, { name: 'Yearly', resetPeriod: 'yearly' });
      const templateId = await onSeries(world, 'AAA', series.id, {
        format: '{YYYY}-{SEQ}',
        resetPeriod: 'yearly',
      });
      const year = Number(today().slice(0, 4));
      const lastYear = `${year - 1}-06-15`;
      const numbers = [
        (await issueNew(world, templateId)).issuedNumber,
        (await issueNew(world, templateId, { issueDate: lastYear })).issuedNumber,
        (await issueNew(world, templateId, { issueDate: lastYear })).issuedNumber,
        (await issueNew(world, templateId)).issuedNumber,
      ];
      expect(numbers).toEqual([`${year}-1`, `${year - 1}-1`, `${year - 1}-2`, `${year}-2`]);
    });

    it('skips a typed number when the counter reaches it, and previews what is really used', async () => {
      const world = await seed();
      const series = await addSeries(world, { name: 'Office', resetPeriod: 'never' });
      const templateId = await onSeries(world, 'AAA', series.id);
      const typed = await issueNew(world, templateId, { number: '1' });
      expect(typed.issuedNumber).toBe('1');
      const preview = await ok<{ issued: string }>(
        request(world.cookie, 'GET', `${world.templates}/${templateId}/numbering/preview`),
      );
      expect(preview.issued).toBe('2');
      await issueNew(world, templateId, { number: '3' });
      expect((await issueNew(world, templateId)).issuedNumber).toBe('2');
      expect((await issueNew(world, templateId)).issuedNumber).toBe('4');
    });

    it('counts the due date from the issue date unless one was typed', async () => {
      const world = await seed();
      const template = await world.template('AAA');
      await ok(patchTemplate(world, template.id, { defaultDueDays: 10 }));
      const issueDate = addCalendarDays(today(), -5);

      const followed = await issueNew(world, template.id, { issueDate });
      expect(followed.dueDate).toBe(addCalendarDays(issueDate, 10));

      const dueDate = addCalendarDays(today(), 30);
      const chosen = await put(world, await draft(world, template.id), { dueDate });
      expect((await issue(world, chosen, { issueDate })).dueDate).toBe(dueDate);
    });

    it('finds an issued invoice by the name it printed', async () => {
      const world = await seed();
      const template = await world.template('AAA');
      const issued = await issueNew(world, template.id);
      await ok(
        request(world.cookie, 'PATCH', `${world.url}/commerce/customers/${world.clientId}`, {
          name: 'Renamed',
        }),
      );
      const found = InvoiceListDtoSchema.parse(
        await ok(request(world.cookie, 'GET', `${world.invoices}?search=rahim`)),
      );
      expect(found.items.map((item) => item.id)).toEqual([issued.id]);
    });
  });

  describe('edge cases', () => {
    it('lets currency and type change until the template has an invoice', async () => {
      const world = await seed();
      const template = await world.template('AAA');
      expect(template.canChangeCurrencyAndType).toBe(true);
      const changed = InvoiceTemplateDtoSchema.parse(
        await ok(patchTemplate(world, template.id, { currency: 'USD', documentType: 'estimate' })),
      );
      expect(changed).toMatchObject({ currency: 'USD', documentType: 'estimate' });

      await draft(world, template.id);
      for (const body of [{ currency: 'BDT' }, { documentType: 'bill' }]) {
        await expectError(patchTemplate(world, template.id, body), 409, 'TEMPLATE_HAS_INVOICES');
      }
      /* Sending what it already has is no change. */
      const same = InvoiceTemplateDtoSchema.parse(
        await ok(patchTemplate(world, template.id, { currency: 'USD', name: 'Again' })),
      );
      expect(same.canChangeCurrencyAndType).toBe(false);
    });

    it('issues an empty-handed invoice and says what is missing', async () => {
      const world = await seed();
      const template = await world.template('AAA', { document: oneRow('0') });
      const invoice = await draft(world, template.id, { clientId: undefined });
      const issued = await issue(world, invoice);
      expect(issued.status).toBe('issued');
      expect(issued.warnings).toEqual(['NO_RECIPIENT', 'ZERO_TOTAL']);
    });
  });

  describe('errors', () => {
    it('asks for the exchange rate before billing expenses in another currency', async () => {
      const world = await seed();
      const created = await usdFileInvoice(world, 1_220_000);
      expect(created.computed).toBeNull();
      expect(created.problems).toMatchObject([{ code: 'EXCHANGE_RATE_MISSING' }]);
      expect((await issueRequest(world, created)).status).toBe(422);
    });

    it('refuses a typed number without its permission, or one already used', async () => {
      const world = await seed();
      const template = await world.template('AAA');
      const first = await issueNew(world, template.id, { number: 'INV-7' });
      const second = await draft(world, template.id);
      expect(
        (await issueRequest(world, second, { number: 'INV-8' }, world.clerkCookie)).status,
      ).toBe(403);

      const error = await expectError(
        issueRequest(world, second, { number: 'INV-7' }),
        409,
        'INVOICE_NUMBER_TAKEN',
      );
      expect(error.message).toContain(first.draftNumber);
    });

    it('needs the numbering permission to change a code or a series', async () => {
      const world = await seed();
      const series = await addSeries(world, { name: 'Office', resetPeriod: 'never' });
      const template = await world.template('AAA');
      for (const body of [{ code: 'ZZZ' }, { numberSeriesId: series.id }]) {
        const res = await patchTemplate(world, template.id, body, world.clerkCookie);
        expect(res.status).toBe(403);
      }
      await ok(patchTemplate(world, template.id, { name: 'Renamed' }, world.clerkCookie));
      const denied = await request(world.clerkCookie, 'POST', world.series, {
        name: 'Other',
        resetPeriod: 'never',
      });
      expect(denied.status).toBe(403);
    });

    it('refuses an unknown series and a second series of the same name', async () => {
      const world = await seed();
      await addSeries(world, { name: 'Office', resetPeriod: 'never' });
      await expectError(
        request(world.cookie, 'POST', world.series, { name: 'office', resetPeriod: 'never' }),
        409,
        'SERIES_NAME_TAKEN',
      );
      const template = await world.template('AAA');
      await expectError(
        patchTemplate(world, template.id, { numberSeriesId: id(999) }),
        404,
        'INVOICE_SERIES_NOT_FOUND',
      );
    });
  });
});
