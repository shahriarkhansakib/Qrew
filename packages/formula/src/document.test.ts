import { describe, expect, it } from 'vitest';
import {
  type Column,
  type ComputeOptions,
  computeDocument,
  EXCHANGE_RATE_TOKEN,
  type InvoiceDocument,
  MAX_FORMULA_LENGTH,
  parseDisplayFormula,
  type Row,
  renderFormula,
  type Section,
  validateDocument,
} from './index';

const t = (id: string) => `{{$tok:${id}}}`;
/** A 36-character id, the length of a stored UUIDv7. */
const uuid = (n: number) => `01890000-0000-7000-8000-${String(n).padStart(12, '0')}`;

const column = (id: string, type: Column['type'], extra: Partial<Column> = {}): Column => ({
  id,
  label: id,
  type,
  role: null,
  align: 'left',
  width: null,
  options: [],
  formula: null,
  totaled: false,
  decimals: null,
  ...extra,
});

const row = (id: string, qty: string, rate: string, extra: Partial<Row> = {}): Row => ({
  id,
  origin: 'template',
  locked: false,
  cells: { desc: `item ${id}`, qty, rate },
  formula: null,
  ...extra,
});

const section = (id: string, rows: Row[], extra: Partial<Section> = {}): Section => ({
  id,
  title: id,
  rows,
  charges: [],
  baseId: `${id}_base`,
  subtotal: { label: 'Subtotal', formula: null },
  ...extra,
});

const doc = (sections: Section[], extra: Partial<InvoiceDocument> = {}): InvoiceDocument => ({
  header: { cols: 1, rows: 1, cells: [] },
  constants: [],
  columns: [
    column('sl', 'serial'),
    column('desc', 'text', { role: 'description' }),
    column('qty', 'number'),
    column('rate', 'number'),
    column('amount', 'number', {
      role: 'amount',
      formula: `${t('qty')} * ${t('rate')}`,
      totaled: true,
    }),
  ],
  sections,
  reservedRows: [],
  grandTotal: { id: 'grand', label: 'Total', formula: null },
  ...extra,
});

function computed(document: InvoiceDocument, options: Partial<ComputeOptions> = {}) {
  const result = computeDocument(document, { minorDigits: 2, ...options });
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

function failure(document: InvoiceDocument, options: Partial<ComputeOptions> = {}) {
  const result = computeDocument(document, { minorDigits: 2, ...options });
  if (result.ok) throw new Error('expected an error');
  return result.error;
}

/** Two sections, VAT on one base, a constant and a second-currency column. */
function invoice(): InvoiceDocument {
  const base = doc([
    section('goods', [row('r1', '3', '100.50'), row('r2', '2', '19.99')], {
      charges: [{ id: 'vat', label: 'VAT', formula: `${t('goods_base')} * ${t('vatRate')}` }],
    }),
    section('work', [row('r3', '1.5', '1000')]),
  ]);
  return {
    ...base,
    constants: [{ id: 'vatRate', label: 'VAT rate', value: '0.15' }],
    columns: [
      ...base.columns,
      column('usd', 'number', {
        formula: `ROUND(${t('amount')} * ${t(EXCHANGE_RATE_TOKEN)}, 2)`,
        totaled: true,
      }),
    ],
  };
}

const rate = { invoiceFields: { exchange_rate: '0.0091' } };

describe('computeDocument happy paths', () => {
  it('rounds a column with decimals, so its total is the sum of the printed cells', () => {
    const converted = (decimals: number | null, amounts: string[]) => {
      const base = doc([
        section(
          'goods',
          amounts.map((value, i) => row(`r${i}`, '1', value)),
        ),
      ]);
      const usd = column('usd', 'number', {
        formula: `${t('amount')} / ${t(EXCHANGE_RATE_TOKEN)}`,
        totaled: true,
        decimals,
      });
      const out = computed(
        { ...base, columns: [...base.columns, usd] },
        { invoiceFields: { exchange_rate: '121.5' } },
      );
      return {
        cells: out.sections[0]?.rows.map((r) => r.cells.usd),
        total: out.columnTotals.usd,
      };
    };

    expect(converted(2, ['12500'])).toEqual({ cells: ['102.88'], total: '102.88' });
    // Exact cells would add up to 205.76..., which would not match what is printed.
    expect(converted(2, ['12500', '12500'])).toEqual({
      cells: ['102.88', '102.88'],
      total: '205.76',
    });
    expect(converted(0, ['12500'])).toEqual({ cells: ['103'], total: '103' });
    expect(converted(null, ['12500']).total).toBe(
      '102.88065843621399176954732510288065843621399176955',
    );
  });

  it('computes rows, charges, sections, a grand total and a second currency', () => {
    const out = computed(invoice(), rate);
    const [goods, work] = out.sections;
    expect(goods?.rows.map((r) => r.cells.amount)).toEqual(['301.50', '39.98']);
    expect(goods?.rows.map((r) => r.cells.usd)).toEqual(['2.74', '0.36']);
    expect(goods?.base).toBe('341.48');
    expect(goods?.charges[0]?.amount).toBe('51.22');
    expect(goods?.subtotal.amount).toBe('392.70');
    expect(work?.subtotal.amount).toBe('1500.00');
    expect(out.grandTotal.amount).toBe('1892.70');
    expect(out.totalMinor).toBe(189270);
    expect(out.columnTotals).toEqual({ amount: '1841.48', usd: '16.75' });
    expect(out.sections.flatMap((s) => s.rows.map((r) => r.cells.sl))).toEqual(['1', '2', '3']);
    expect(goods?.rows[0]?.cells.desc).toBe('item r1');
  });

  it('lets a row formula win over the column formula and use any token', () => {
    const out = computed(
      doc(
        [
          section('a', [row('r1', '2', '10'), row('r2', '1', '1', { formula: `${t('r1')} / 2` })]),
          section('b', [row('r3', '1', '1', { formula: `${t('qty')} + ${t('a')}` })]),
        ],
        { grandTotal: { id: 'grand', label: 'Total', formula: `${t('a')} + ${t('b_base')}` } },
      ),
    );
    expect(out.sections[0]?.rows[1]?.cells.amount).toBe('10.00');
    expect(out.sections[1]?.base).toBe('31.00');
    expect(out.grandTotal.amount).toBe('61.00');
  });

  it('resolves header cells and reads numeric ones in formulas', () => {
    const cell = { row: 1, col: 1, rowspan: 1, colspan: 1 };
    const document = doc([section('a', [row('r1', '1', '100')])], {
      header: {
        cols: 1,
        rows: 4,
        cells: [
          {
            ...cell,
            id: 'off',
            label: 'Discount',
            source: { kind: 'input', type: 'number', defaultValue: '0.1' },
          },
          { ...cell, id: 'who', label: 'Client', source: { kind: 'client', field: 'name' } },
          { ...cell, id: 'fx', label: 'Rate', source: { kind: 'invoice', field: 'exchange_rate' } },
          { ...cell, id: 'bank', label: 'Bank', source: { kind: 'text', text: 'ACME 123' } },
        ],
      },
      grandTotal: {
        id: 'grand',
        label: 'Total',
        formula: `${t('a')} * (1 - ${t('off')}) * ${t('fx')}`,
      },
    });
    const out = computed(document, {
      headerValues: { off: '0.2', who: 'Rahim' },
      invoiceFields: { exchange_rate: '2' },
    });
    expect(out.header.cells.map((c) => c.value)).toEqual(['0.2', 'Rahim', '2', 'ACME 123']);
    expect(out.grandTotal.amount).toBe('160.00');
  });

  it('reads expense tokens through the resolver', () => {
    const document = doc([section('a', [row('r1', '1', '1', { formula: t('EXP_FEES') })])]);
    const out = computed(document, { resolveExpenseCategory: () => '42' });
    expect(out.grandTotal.amount).toBe('42.00');
  });
});

describe('unfinished input', () => {
  /** VAT names `r2`; the invoice may have lost it. */
  const vatOn = (rows: Row[], formula = `(${t('r1')} + ${t('r2')}) * 0.1`) =>
    doc([section('s', rows, { charges: [{ id: 'vat', label: 'VAT', formula }] })]);
  const templateRows = { r1: 'Pilotage', r2: 'Port dues' };
  const run = (document: InvoiceDocument, options: Partial<ComputeOptions> = {}) => {
    const result = computeDocument(document, { minorDigits: 2, templateRows, ...options });
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result;
  };
  const cells = (document: InvoiceDocument) =>
    run(document).value.sections[0]?.rows.map((r) => r.cells) ?? [];

  describe('happy paths', () => {
    it('reads a removed template row as zero and names it in a warning', () => {
      const { value, warnings } = run(vatOn([row('r1', '1', '100')]));
      expect(value.sections[0]?.charges[0]?.amount).toBe('10.00');
      expect(value.grandTotal.amount).toBe('110.00');
      expect(warnings).toEqual([
        {
          code: 'ROW_NOT_ON_INVOICE',
          message: "'Port dues' is not on this invoice, so it counts as 0",
          tokenId: 'r2',
          location: { kind: 'charge', sectionId: 's', chargeId: 'vat' },
        },
      ]);
    });

    it('prints an unfilled row blank and leaves the totals alone', () => {
      const document = doc([section('s', [row('r1', '', ''), row('r2', '2', '50')])]);
      expect(cells(document)[0]).toMatchObject({ qty: '', rate: '', amount: '' });
      expect(run(document).value).toMatchObject({
        columnTotals: { amount: '100.00' },
        grandTotal: { amount: '100.00' },
      });
    });

    it('takes .5 and 12. as numbers in cells, header cells and formulas', () => {
      const document = {
        ...doc([section('s', [row('r1', '.5', '12.'), row('r2', '-.5', '1', {})])]),
        grandTotal: { id: 'grand', label: 'Total', formula: `${t('s')} * 2. + .25 + ${t('fee')}` },
        header: {
          cols: 1,
          rows: 1,
          cells: [
            {
              id: 'fee',
              row: 0,
              col: 0,
              rowspan: 1,
              colspan: 1,
              label: 'Fee',
              source: { kind: 'input' as const, type: 'number' as const, defaultValue: '.75' },
            },
          ],
        },
      };
      const { value } = run(document);
      expect(value.sections[0]?.rows[0]?.cells).toMatchObject({
        qty: '0.5',
        rate: '12',
        amount: '6.00',
      });
      expect(value.header.cells[0]?.value).toBe('0.75');
      expect(value.grandTotal.amount).toBe('12.00');
    });
  });

  describe('edge cases', () => {
    it('gives no warning while the row is there, and one per formula that names it', () => {
      const both = [row('r1', '1', '100'), row('r2', '1', '50')];
      expect(run(vatOn(both)).warnings).toEqual([]);
      const twice = vatOn([row('r1', '1', '100')], `${t('r2')} + ${t('r2')}`);
      twice.grandTotal.formula = `${t('s')} + ${t('r2')}`;
      expect(run(twice).warnings.map((w) => w.location.kind)).toEqual(['charge', 'grandTotal']);
    });

    it('says a line was removed when it had no name', () => {
      const result = run(vatOn([row('r1', '1', '1')]), { templateRows: { r2: ' ' } });
      expect(result.warnings[0]?.message).toMatch(/^A line of the template is not on/);
    });

    it('prints blank when only the quantity is empty, and 0.00 when a zero was typed', () => {
      const document = doc([
        section('s', [row('r1', '', '500'), row('r2', '0', '500'), row('r3', '0', '')]),
      ]);
      expect(cells(document).map((c) => c.amount)).toEqual(['', '0.00', '0.00']);
    });

    it('follows a calculated column, and keeps an amount that is not zero', () => {
      const document = doc([section('s', [row('r1', '', ''), row('r2', '', '9')])]);
      document.columns.splice(4, 0, column('net', 'number', { formula: `${t('rate')} + 1` }));
      const amount = document.columns.find((c) => c.id === 'amount') as Column;
      amount.formula = `${t('qty')} * ${t('net')}`;
      expect(cells(document).map((c) => [c.net, c.amount])).toEqual([
        ['1', ''],
        ['10', ''],
      ]);
      amount.formula = `${t('qty')} + ${t('net')}`;
      expect(cells(document).map((c) => c.amount)).toEqual(['1.00', '10.00']);
    });

    it('prints 0.00 for a zero that no empty cell explains', () => {
      const share = row('r2', '', '', { formula: `${t('r1')} * 0` });
      const document = doc([section('s', [row('r1', '1', '5'), share])]);
      expect(cells(document)[1]?.amount).toBe('0.00');
    });

    it('prints an empty typed amount blank', () => {
      const document = doc([section('s', [row('r1', '', '')])]);
      (document.columns.find((c) => c.id === 'amount') as Column).formula = null;
      expect(cells(document)[0]?.amount).toBe('');
    });
  });

  describe('error cases', () => {
    it('still refuses an id the template never had', () => {
      const document = vatOn([row('r1', '1', '1')], t('nobody'));
      expect(failure(document, { templateRows })).toMatchObject({
        code: 'UNKNOWN_TOKEN',
        tokenId: 'nobody',
      });
      expect(failure(document, { templateRows: {} }).code).toBe('UNKNOWN_TOKEN');
      const inherited = vatOn([row('r1', '1', '1')], t('constructor'));
      expect(failure(inherited, { templateRows }).code).toBe('UNKNOWN_TOKEN');
    });

    it('refuses a template that names a row it does not have, reserved rows included', () => {
      const document = vatOn([row('r1', '1', '1')]);
      document.reservedRows = [row('r2', '1', '1', { origin: 'reserved' })];
      expect(validateDocument(document, { kind: 'general' }).map((e) => e.code)).toEqual([
        'UNKNOWN_TOKEN',
      ]);
    });

    it('refuses a lone point and two points', () => {
      for (const qty of ['.', '1..5', '-']) {
        expect(failure(doc([section('s', [row('r1', qty, '1')])])).code).toBe('INVALID_NUMBER');
      }
      for (const formula of ['.', '1..5', '1.2.3']) {
        expect(failure(vatOn([row('r1', '1', '1')], formula)).code).toBe('SYNTAX_ERROR');
      }
    });
  });
});

describe('computeDocument edge cases', () => {
  it('sums 500 rows of UUID ids in one section', () => {
    const rows = Array.from({ length: 500 }, (_, i) => row(uuid(i), '1', '1.01'));
    const out = computed(doc([section(uuid(1000), rows)]));
    expect(out.sections[0]?.base).toBe('505.00');
    expect(out.grandTotal.amount).toBe('505.00');
    expect(out.columnTotals.amount).toBe('505.00');
    expect(out.sections[0]?.rows[499]?.cells.sl).toBe('500');
  });

  it('expands a long column formula without passing the length cap', () => {
    const refs = Array.from({ length: 80 }, () => t(uuid(1))).join('+');
    expect(refs.length).toBeLessThanOrEqual(MAX_FORMULA_LENGTH);
    const document = doc([section('a', [row('r1', '1', '1')])]);
    document.columns = [
      column(uuid(1), 'number'),
      column('amount', 'number', { role: 'amount', formula: refs }),
    ];
    (document.sections[0]?.rows[0] as Row).cells = { [uuid(1)]: '2' };
    expect(computed(document).grandTotal.amount).toBe('160.00');
  });

  it('totals an empty section and an empty number cell as zero', () => {
    const out = computed(doc([section('empty', []), section('a', [row('r1', '', '5')])]));
    expect(out.sections[0]?.subtotal.amount).toBe('0.00');
    expect(out.sections[1]?.rows[0]?.cells).toMatchObject({ qty: '', amount: '' });
  });

  it('rounds half-up for zero-decimal and three-decimal currencies', () => {
    const document = doc([section('a', [row('r1', '1', '2.5'), row('r2', '1', '1.0005')])]);
    const none = computed(document, { minorDigits: 0 });
    expect(none.sections[0]?.rows.map((r) => r.cells.amount)).toEqual(['3', '1']);
    expect(none.totalMinor).toBe(4);
    const three = computed(document, { minorDigits: 3 });
    expect(three.sections[0]?.rows.map((r) => r.cells.amount)).toEqual(['2.500', '1.001']);
    expect(three.totalMinor).toBe(3501);
  });

  it('keeps results when things are renamed or reordered', () => {
    const before = computed(invoice(), rate);
    const changed = invoice();
    changed.sections.reverse();
    for (const s of changed.sections) {
      s.title = `renamed ${s.title}`;
      s.rows.reverse();
    }
    changed.columns.reverse();
    for (const c of changed.columns) c.label = `renamed ${c.label}`;
    const after = computed(changed, rate);
    expect(after.grandTotal.amount).toBe(before.grandTotal.amount);
    expect(after.columnTotals).toEqual(before.columnTotals);
  });

  it('leaves reserved rows out of the totals', () => {
    const document = doc([section('a', [row('r1', '1', '10')])], {
      reservedRows: [row('spare', '9', '9', { origin: 'reserved' })],
    });
    expect(computed(document).grandTotal.amount).toBe('10.00');
  });

  it('needs no exchange rate when nothing reads it', () => {
    expect(computed(doc([section('a', [row('r1', '1', '1')])])).totalMinor).toBe(100);
  });
});

describe('computeDocument errors', () => {
  it('reports a cycle across sections with its path', () => {
    const error = failure(
      doc([
        section('a', [row('r1', '1', '1', { formula: t('b') })]),
        section('b', [row('r2', '1', '1', { formula: t('a') })]),
      ]),
    );
    expect(error.code).toBe('CYCLE');
    expect(error.path).toEqual(expect.arrayContaining(['r1', 'r2', 'a', 'b']));
    expect(error.path?.every((id) => !/^n\d+$/.test(id))).toBe(true);
  });

  it('says where an unknown token is', () => {
    const error = failure(doc([section('a', [row('r1', '1', '1', { formula: t('gone') })])]));
    expect(error).toMatchObject({
      code: 'UNKNOWN_TOKEN',
      tokenId: 'gone',
      location: { kind: 'row', sectionId: 'a', rowId: 'r1' },
    });
  });

  it('says where a division by zero is', () => {
    const document = doc([section('a', [row('r1', '1', '0')])]);
    (document.columns[4] as Column).formula = `${t('qty')} / ${t('rate')}`;
    const error = failure(document);
    expect(error).toMatchObject({
      code: 'DIVISION_BY_ZERO',
      nodeId: 'r1',
      location: { kind: 'cell', sectionId: 'a', rowId: 'r1', columnId: 'amount' },
    });
    expect(error.message).toContain("'r1'");
  });

  it('says which number cell holds text', () => {
    expect(failure(doc([section('a', [row('r1', 'two', '1')])]))).toMatchObject({
      code: 'INVALID_NUMBER',
      location: { kind: 'cell', sectionId: 'a', rowId: 'r1', columnId: 'qty' },
    });
  });

  it('rejects a text column in a formula and a missing exchange rate', () => {
    const text = doc([section('a', [row('r1', '1', '1', { formula: t('desc') })])]);
    expect(failure(text).code).toBe('TYPE_MISMATCH');
    expect(failure(invoice())).toMatchObject({
      code: 'MISSING_VALUE',
      location: { kind: 'column', columnId: 'usd' },
    });
  });

  it('rejects a total too large for minor units', () => {
    const document = doc([section('a', [row('r1', '1', '100000000000000000')])]);
    expect(failure(document)).toMatchObject({
      code: 'INVALID_NUMBER',
      location: { kind: 'grandTotal' },
    });
  });

  it('rejects duplicate ids and a missing amount column', () => {
    const twice = doc([section('a', [row('r1', '1', '1'), row('r1', '1', '1')])]);
    expect(failure(twice).code).toBe('DUPLICATE_TOKEN');
    expect(failure(doc([], { columns: [] })).code).toBe('INVALID_NODE');
  });
});

describe('validateDocument', () => {
  it('accepts a valid template, without an exchange rate', () => {
    expect(validateDocument(invoice(), { kind: 'general' })).toEqual([]);
  });

  it('returns every error with its location', () => {
    const errors = validateDocument(
      doc(
        [
          section('a', [row('r1', 'x', '1', { formula: '1 +' })], {
            charges: [{ id: 'fee', label: 'Fee', formula: t('nope') }],
            subtotal: { label: 'Subtotal', formula: t('EXP_FEES') },
          }),
        ],
        { reservedRows: [row('spare', '1', '1', { formula: t('gone') })] },
      ),
      { kind: 'general' },
    );
    expect(errors.map((e) => [e.code, e.location.kind])).toEqual([
      ['INVALID_NUMBER', 'cell'],
      ['SYNTAX_ERROR', 'row'],
      ['UNKNOWN_TOKEN', 'charge'],
      ['EXPENSE_TOKEN_NOT_ALLOWED', 'subtotal'],
      ['UNKNOWN_TOKEN', 'row'],
    ]);
  });

  it('allows expense tokens on a file invoice', () => {
    const document = doc([section('a', [row('r1', '1', '1', { formula: t('EXP_FEES') })])]);
    expect(validateDocument(document, { kind: 'file' })).toEqual([]);
  });

  it('reports each cycle once, however many rows share it', () => {
    const rows = Array.from({ length: 50 }, (_, i) => row(`r${i}`, '1', '1'));
    const document = doc([section('a', rows)], {
      grandTotal: { id: 'grand', label: 'Total', formula: t('grand') },
    });
    (document.columns[2] as Column).formula = t('rate');
    (document.columns[3] as Column).formula = t('qty');
    const errors = validateDocument(document, { kind: 'general' });
    expect(errors.map((e) => e.code)).toEqual(['CYCLE', 'CYCLE']);
  });

  it('finds a column formula cycle in a section with no rows', () => {
    const document = doc([section('a', [])]);
    (document.columns[4] as Column).formula = t('a_base');
    const errors = validateDocument(document, { kind: 'general' });
    expect(errors.map((e) => e.code)).toEqual(['CYCLE']);
  });
});

describe('validateDocument without rows', () => {
  it('names the column of a cycle, not the blank stand-in row', () => {
    const document = doc([section('a', [])]);
    (document.columns[2] as Column).formula = t('rate');
    (document.columns[3] as Column).formula = t('qty');
    const [error] = validateDocument(document, { kind: 'general' });
    expect(error).toMatchObject({ code: 'CYCLE', location: { kind: 'column' } });
  });
});

describe('renderFormula and parseDisplayFormula', () => {
  const labels = { a: 'Qty', b: 'Rate [BDT]', c: 'Twin', d: 'Twin' };

  it('round-trips between ids and names', () => {
    const stored = `SUM(${t('a')}, ${t('b')}) * 2`;
    const shown = renderFormula(stored, labels);
    expect(shown).toEqual({ ok: true, value: 'SUM([Qty], [Rate [BDT]]]) * 2' });
    expect(shown.ok && parseDisplayFormula(shown.value, labels)).toEqual({
      ok: true,
      value: stored,
    });
  });

  it.each([
    ['[Nope]', 'UNKNOWN_NAME'],
    ['[Twin]', 'AMBIGUOUS_NAME'],
    ['[Qty', 'SYNTAX_ERROR'],
    ['Qty]', 'SYNTAX_ERROR'],
  ])('rejects %s', (text, code) => {
    expect(parseDisplayFormula(text, labels)).toMatchObject({ ok: false, error: { code } });
  });

  it.each([
    ['gone', 'UNKNOWN_TOKEN'],
    ['c', 'AMBIGUOUS_NAME'],
  ])('cannot render token %s', (id, code) => {
    expect(renderFormula(t(id), labels)).toMatchObject({ ok: false, error: { code } });
  });
});
