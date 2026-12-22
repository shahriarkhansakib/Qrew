import type { InvoiceDocument, InvoiceProblemLocation } from '@qrew/contracts';
import { generateId } from '../../../shared/id.js';

type Column = InvoiceDocument['columns'][number];

/** A new template: one empty section and the columns SL, Description, Quantity, Rate, Amount. */
export function blankInvoiceDocument(): InvoiceDocument {
  const column = (label: string, type: Column['type'], extra: Partial<Column> = {}): Column => ({
    id: generateId(),
    label,
    type,
    role: null,
    align: type === 'number' ? 'right' : 'left',
    width: null,
    options: [],
    formula: null,
    totaled: false,
    decimals: null,
    ...extra,
  });
  const serial = column('SL', 'serial');
  const description = column('Description', 'text', { role: 'description' });
  const quantity = column('Quantity', 'number');
  const rate = column('Rate', 'number');
  const amount = column('Amount', 'number', {
    role: 'amount',
    formula: `{{$tok:${quantity.id}}} * {{$tok:${rate.id}}}`,
    totaled: true,
  });
  return {
    header: { cols: 1, rows: 1, cells: [] },
    constants: [],
    columns: [serial, description, quantity, rate, amount],
    sections: [
      {
        id: generateId(),
        title: 'Section 1',
        rows: [],
        charges: [],
        baseId: generateId(),
        subtotal: { label: 'Subtotal', formula: null },
      },
    ],
    reservedRows: [],
    grandTotal: { id: generateId(), label: 'Total', formula: null },
  };
}

const TOKEN_REF = /\{\{\$tok:([A-Za-z0-9_-]+)\}\}/g;

/** The same document under new ids, with formulas and cells pointing at the copies. */
export function copyInvoiceDocument(document: InvoiceDocument): InvoiceDocument {
  const ids = new Map<string, string>();
  const fresh = (id: string) => {
    const next = generateId();
    ids.set(id.toLowerCase(), next);
    return next;
  };
  // Every id is assigned before any formula is rewritten: a formula may point forward.
  const copy = structuredClone(document);
  const rows = [...copy.sections.flatMap((s) => s.rows), ...copy.reservedRows];
  for (const item of [...copy.header.cells, ...copy.constants, ...copy.columns, ...rows]) {
    item.id = fresh(item.id);
  }
  for (const section of copy.sections) {
    section.id = fresh(section.id);
    section.baseId = fresh(section.baseId);
    for (const charge of section.charges) {
      charge.id = fresh(charge.id);
    }
  }
  copy.grandTotal.id = fresh(copy.grandTotal.id);

  /** Ids that name nothing in the document, such as the exchange rate, stay. */
  const renamed = (id: string) => ids.get(id.toLowerCase()) ?? id;
  const rewrite = (formula: string) =>
    formula.replace(TOKEN_REF, (_match, id: string) => `{{$tok:${renamed(id)}}}`);
  const rewriteNullable = (formula: string | null) => (formula === null ? null : rewrite(formula));

  for (const column of copy.columns) {
    column.formula = rewriteNullable(column.formula);
  }
  for (const row of rows) {
    row.formula = rewriteNullable(row.formula);
    row.cells = Object.fromEntries(
      Object.entries(row.cells).map(([id, value]) => [renamed(id), value]),
    );
  }
  for (const section of copy.sections) {
    for (const charge of section.charges) {
      charge.formula = rewrite(charge.formula);
    }
    section.subtotal.formula = rewriteNullable(section.subtotal.formula);
  }
  copy.grandTotal.formula = rewriteNullable(copy.grandTotal.formula);
  return copy;
}

/** A dot path to the place a problem is in, using document ids. */
export function problemPath(location: InvoiceProblemLocation): string {
  const row = (sectionId: string | null, rowId: string) =>
    sectionId === null ? `reservedRows.${rowId}` : `sections.${sectionId}.rows.${rowId}`;
  switch (location.kind) {
    case 'document':
      return 'document';
    case 'header':
      return `header.cells.${location.cellId}`;
    case 'constant':
      return `constants.${location.constantId}`;
    case 'column':
      return `columns.${location.columnId}`;
    case 'row':
      return row(location.sectionId, location.rowId);
    case 'cell':
      return `${row(location.sectionId, location.rowId)}.cells.${location.columnId}`;
    case 'charge':
      return `sections.${location.sectionId}.charges.${location.chargeId}`;
    case 'base':
      return `sections.${location.sectionId}.base`;
    case 'subtotal':
      return `sections.${location.sectionId}.subtotal`;
    case 'grandTotal':
      return 'grandTotal';
  }
}
