import { isDeepStrictEqual } from 'node:util';
import type { InvoiceDocument } from '@qrew/contracts';

/** A part of a template draft with its own permission. */
export type DraftPart = 'header_fields' | 'rows' | 'reserved_items' | 'layout';

type Row = InvoiceDocument['reservedRows'][number];

/**
 * Rows without cells of columns that are gone, so removing a column is a layout change only.
 * An empty cell is the same as a missing one.
 */
function comparableRows(rows: readonly Row[], columnIds: ReadonlySet<string>) {
  return rows.map((row) => ({
    ...row,
    cells: Object.fromEntries(
      Object.entries(row.cells).filter(([id, value]) => columnIds.has(id) && value !== ''),
    ),
  }));
}

/** Rows, charges and subtotal formulas by section; sections with none of them are left out. */
function sectionContents(document: InvoiceDocument, columnIds: ReadonlySet<string>) {
  return Object.fromEntries(
    document.sections
      .filter((s) => s.rows.length > 0 || s.charges.length > 0 || s.subtotal.formula !== null)
      .map((s) => [
        s.id,
        {
          rows: comparableRows(s.rows, columnIds),
          charges: s.charges,
          subtotalFormula: s.subtotal.formula,
        },
      ]),
  );
}

function layoutOf(document: InvoiceDocument) {
  return {
    constants: document.constants,
    columns: document.columns.map(({ formula: _formula, ...column }) => column),
    sections: document.sections.map((s) => ({
      id: s.id,
      title: s.title,
      baseId: s.baseId,
      subtotalLabel: s.subtotal.label,
    })),
    grandTotal: { id: document.grandTotal.id, label: document.grandTotal.label },
  };
}

/** Which parts of the draft a save would change. */
export function changedDraftParts(before: InvoiceDocument, after: InvoiceDocument): DraftPart[] {
  const columnIds = new Set(after.columns.map((c) => c.id));
  const parts: DraftPart[] = [];
  if (!isDeepStrictEqual(before.header, after.header)) {
    parts.push('header_fields');
  }
  const oldFormulas = new Map(before.columns.map((c) => [c.id, c.formula]));
  if (
    !isDeepStrictEqual(sectionContents(before, columnIds), sectionContents(after, columnIds)) ||
    after.columns.some((c) => c.formula !== (oldFormulas.get(c.id) ?? null)) ||
    before.grandTotal.formula !== after.grandTotal.formula
  ) {
    parts.push('rows');
  }
  if (
    !isDeepStrictEqual(
      comparableRows(before.reservedRows, columnIds),
      comparableRows(after.reservedRows, columnIds),
    )
  ) {
    parts.push('reserved_items');
  }
  if (!isDeepStrictEqual(layoutOf(before), layoutOf(after))) {
    parts.push('layout');
  }
  // Only empty cells were added or dropped: the list they are in decides.
  if (parts.length === 0 && !isDeepStrictEqual(before, after)) {
    parts.push(
      isDeepStrictEqual(before.reservedRows, after.reservedRows) ? 'rows' : 'reserved_items',
    );
  }
  return parts;
}
