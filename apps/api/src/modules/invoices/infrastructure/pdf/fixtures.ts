import type { ComputedInvoice } from '@qrew/contracts';
import type { InvoiceRenderMeta } from '../../domain/invoice-renderer.js';

/** Made-up invoices for the renderer's tests and sample script. */

type Column = ComputedInvoice['columns'][number];
type Section = ComputedInvoice['sections'][number];

export const fixtureId = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;

function column(n: number, label: string, rest: Partial<Column> = {}): Column {
  return {
    id: fixtureId(n),
    label,
    type: 'text',
    role: null,
    align: 'left',
    width: null,
    totaled: false,
    ...rest,
  };
}

const SERIAL = column(1, 'SL', { type: 'serial', align: 'center' });
const ITEM = column(2, 'Description', { role: 'description', width: 5 });
const QUANTITY = column(3, 'Qty', { type: 'number', align: 'right' });
const RATE = column(4, 'Rate', { type: 'number', align: 'right' });
const AMOUNT = column(5, 'Amount', { type: 'number', role: 'amount', align: 'right' });
const STANDARD_COLUMNS = [SERIAL, ITEM, QUANTITY, RATE, AMOUNT];

export const fixtureMeta: InvoiceRenderMeta = {
  officeName: 'Meridian Trading (Dhaka Office)',
  templateName: 'Service invoice',
  number: 'INV-2026-0042',
  status: 'issued',
  issueDate: '2026-12-21',
  dueDate: '2027-01-05',
  paymentTerms: 'Payment within 15 days by bank transfer.',
  revisionNo: 0,
  voidReason: null,
};

function itemRows(columns: Column[], count: number, offset = 0): Section['rows'] {
  return Array.from({ length: count }, (_, i) => {
    const n = offset + i + 1;
    const values: Record<string, string> = {
      [SERIAL.id]: String(n),
      [ITEM.id]: `Line item ${n}`,
      [QUANTITY.id]: '2',
      [RATE.id]: '1250',
      [AMOUNT.id]: '2500.00',
    };
    return {
      id: fixtureId(10_000 + n),
      origin: 'template' as const,
      locked: false,
      cells: Object.fromEntries(columns.map((c) => [c.id, values[c.id] ?? '1250000.50'])),
    };
  });
}

function section(n: number, title: string, rows: Section['rows']): Section {
  return {
    id: fixtureId(20_000 + n),
    title,
    rows,
    base: '0.00',
    charges: [],
    subtotal: { label: `${title} subtotal`, amount: '12500.00' },
  };
}

function invoice(columns: Column[], sections: Section[]): ComputedInvoice {
  return {
    currency: 'BDT',
    minorDigits: 2,
    billedTo: 'Northwind Garments Ltd.',
    issueDate: fixtureMeta.issueDate,
    dueDate: fixtureMeta.dueDate,
    paymentTerms: fixtureMeta.paymentTerms,
    exchangeRate: null,
    header: { cols: 1, rows: 1, cells: [] },
    columns,
    sections,
    columnTotals: {},
    grandTotal: { label: 'Grand total', amount: '14375.00' },
    totalMinor: 1_437_500,
  };
}

function headerCell(
  n: number,
  [row, col, rowspan, colspan]: [number, number, number, number],
  label: string,
  value: string,
) {
  return { id: fixtureId(30_000 + n), row, col, rowspan, colspan, label, value };
}

/** Two sections with a charge, a 5-column header table with spans, and column totals. */
export function sampleInvoice(): ComputedInvoice {
  const services = section(1, 'Services', itemRows(STANDARD_COLUMNS, 3));
  services.charges = [{ id: fixtureId(40_001), label: 'VAT 15%', amount: '1125' }];
  services.subtotal = { label: 'Services subtotal', amount: '8625.00' };
  const materials = section(2, 'Materials', itemRows(STANDARD_COLUMNS, 2, 3));
  materials.subtotal = { label: 'Materials subtotal', amount: '5750.00' };
  return {
    ...invoice(STANDARD_COLUMNS, [services, materials]),
    header: {
      cols: 5,
      rows: 3,
      cells: [
        headerCell(1, [0, 0, 2, 2], 'Consignee', 'Northwind Garments Ltd., Tejgaon, Dhaka'),
        headerCell(2, [0, 2, 1, 1], 'Purchase order', 'PO-7781'),
        headerCell(3, [0, 3, 1, 2], 'Delivery', 'Chattogram port'),
        headerCell(4, [1, 2, 1, 2], 'Vessel', 'MV Aurora'),
        headerCell(5, [1, 4, 2, 1], 'Voyage', '18E'),
        headerCell(6, [2, 0, 1, 4], 'Bank details', 'Account name: Meridian Trading'),
      ],
    },
    columnTotals: { [AMOUNT.id]: '12500' },
  };
}

export function longInvoice(rows = 500): ComputedInvoice {
  return {
    ...invoice(STANDARD_COLUMNS, [section(1, 'Services', itemRows(STANDARD_COLUMNS, rows))]),
    columnTotals: { [AMOUNT.id]: '1250000' },
    grandTotal: { label: 'Grand total', amount: '1250000.00' },
  };
}

/** Twenty columns, the most a document can have. */
export function wideInvoice(rows = 8): ComputedInvoice {
  const extra = Array.from({ length: 17 }, (_, i) =>
    column(100 + i, `Charge ${i + 1}`, { type: 'number', align: 'right' }),
  );
  const columns = [SERIAL, ITEM, ...extra, AMOUNT];
  return {
    ...invoice(columns, [section(1, 'Freight', itemRows(columns, rows))]),
    columnTotals: Object.fromEntries(extra.map((c) => [c.id, '10000004'])),
  };
}

/** One section of each size. */
export function sectionedInvoice(rowCounts: number[]): ComputedInvoice {
  let offset = 0;
  const sections = rowCounts.map((count, i) => {
    const result = section(i + 1, `Part ${i + 1}`, itemRows(STANDARD_COLUMNS, count, offset));
    offset += count;
    return result;
  });
  return invoice(STANDARD_COLUMNS, sections);
}
