/**
 * What an edit of an invoice document changes. Pure, so drafts and post-issue revisions share it.
 * Call `normalizeDocument` first: the other two functions trust each row's `origin`.
 */
import { isDeepStrictEqual } from 'node:util';
import type { InvoiceDocument } from '@qrew/contracts';
import { cellOf, type InvoiceRow, pickCells, rowsById } from './document.js';

export type InvoiceChangeKind =
  | 'values'
  | 'rows.reserved'
  | 'rows.custom'
  | 'rows.arrange'
  | 'structure.formulas'
  | 'structure.sections'
  | 'structure.columns';

/** The catalog row a new row was inserted from, if any. A locked one must be copied exactly. */
function catalogItem(
  row: InvoiceRow,
  catalog: readonly InvoiceRow[],
  columns: InvoiceDocument['columns'],
): InvoiceRow | undefined {
  const description = columns.find((column) => column.role === 'description')?.id;
  const matches = (item: InvoiceRow) => {
    if (row.formula !== item.formula) return false;
    const same = (columnId: string) => cellOf(row.cells, columnId) === cellOf(item.cells, columnId);
    if (item.locked) return columns.every((column) => same(column.id));
    if (description && cellOf(item.cells, description) !== '') return same(description);
    const filled = columns.filter((column) => cellOf(item.cells, column.id) !== '');
    return (
      (filled.length > 0 || item.formula !== null) && filled.every((column) => same(column.id))
    );
  };
  return catalog.find((item) => item.locked && matches(item)) ?? catalog.find(matches);
}

/**
 * The submitted document with everything the server decides: each row's `origin` and `locked`, and
 * the reserved catalog, which is not editable on an invoice.
 */
export function normalizeDocument(
  stored: InvoiceDocument,
  submitted: InvoiceDocument,
): InvoiceDocument {
  const known = rowsById(stored);
  const columnIds = new Set(submitted.columns.map((column) => column.id));
  const classify = (row: InvoiceRow): InvoiceRow => {
    const before = known.get(row.id);
    if (before) return { ...row, origin: before.row.origin, locked: before.row.locked };
    const item = catalogItem(row, stored.reservedRows, stored.columns);
    return item
      ? { ...row, origin: 'reserved', locked: item.locked }
      : { ...row, origin: 'custom', locked: false };
  };
  return {
    ...submitted,
    sections: submitted.sections.map((section) => ({
      ...section,
      rows: section.rows.map(classify),
    })),
    reservedRows: stored.reservedRows.map((row) => ({
      ...row,
      cells: pickCells(row.cells, columnIds),
    })),
  };
}

function cellsDiffer(a: InvoiceRow, b: InvoiceRow, columnIds: readonly string[]): boolean {
  return columnIds.some((id) => cellOf(a.cells, id) !== cellOf(b.cells, id));
}

/** Columns present on both sides: adding or removing a column is not a change of values. */
function sharedColumns(a: InvoiceDocument, b: InvoiceDocument): string[] {
  const inB = new Set(b.columns.map((column) => column.id));
  return a.columns.map((column) => column.id).filter((id) => inB.has(id));
}

/**
 * The first locked row whose values the edit would change. Every column of either side counts, so a
 * value cannot be swapped out by replacing its column, and the amount role cannot move while a row is
 * locked. A locked template row may not be removed either, or deleting and retyping it would change
 * its values.
 */
export function findLockedRowChange(stored: InvoiceDocument, next: InvoiceDocument): string | null {
  const after = rowsById(next);
  const columnIds = [...new Set([...stored.columns, ...next.columns].map((column) => column.id))];
  const amount = (document: InvoiceDocument) =>
    document.columns.find((column) => column.role === 'amount')?.id;
  const amountMoved = amount(stored) !== amount(next);
  for (const [id, { row }] of rowsById(stored)) {
    if (!row.locked) continue;
    const changed = after.get(id)?.row;
    if (!changed) {
      if (row.origin === 'template') return id;
    } else if (
      amountMoved ||
      changed.formula !== row.formula ||
      cellsDiffer(row, changed, columnIds)
    ) {
      return id;
    }
  }
  return null;
}

function classifyRows(
  stored: InvoiceDocument,
  next: InvoiceDocument,
  found: Set<InvoiceChangeKind>,
): void {
  const before = rowsById(stored);
  const after = rowsById(next);
  const columnIds = sharedColumns(stored, next);

  for (const [id, { row }] of after) {
    const old = before.get(id)?.row;
    if (!old) {
      if (row.origin === 'reserved') {
        found.add('rows.reserved');
      } else {
        found.add('rows.custom');
        if (row.formula !== null) found.add('structure.formulas');
      }
      continue;
    }
    if (cellsDiffer(old, row, columnIds)) {
      found.add(old.origin === 'custom' ? 'rows.custom' : 'values');
    }
    if (old.formula !== row.formula) {
      found.add('structure.formulas');
      if (old.origin === 'custom') found.add('rows.custom');
    }
  }
  for (const [id, { row }] of before) {
    if (!after.has(id)) found.add(row.origin === 'reserved' ? 'rows.reserved' : 'rows.custom');
  }

  /* Rows that stayed: a new section, or a new order among those sharing a section. */
  const order = (from: typeof before, other: typeof before) =>
    [...from]
      .filter(([id, placed]) => other.get(id)?.sectionId === placed.sectionId)
      .reduce((bySection, [id, placed]) => {
        bySection.set(placed.sectionId, [...(bySection.get(placed.sectionId) ?? []), id]);
        return bySection;
      }, new Map<string, string[]>());
  const moved = [...after].some(
    ([id, placed]) => before.has(id) && before.get(id)?.sectionId !== placed.sectionId,
  );
  const reordered = [...order(before, after)].some(
    ([sectionId, ids]) => !isDeepStrictEqual(ids, order(after, before).get(sectionId)),
  );
  if (moved || reordered) found.add('rows.arrange');
}

function classifyColumns(
  stored: InvoiceDocument,
  next: InvoiceDocument,
  found: Set<InvoiceChangeKind>,
): void {
  const before = new Map(stored.columns.map((column) => [column.id, column]));
  const ids = (document: InvoiceDocument) => document.columns.map((column) => column.id);
  if (!isDeepStrictEqual(ids(stored), ids(next))) found.add('structure.columns');
  const kept = new Set(ids(next));
  if (stored.columns.some((column) => column.formula !== null && !kept.has(column.id))) {
    found.add('structure.formulas');
  }
  for (const { formula, ...column } of next.columns) {
    const old = before.get(column.id);
    if (!old) {
      if (formula !== null) found.add('structure.formulas');
      continue;
    }
    const { formula: oldFormula, ...oldColumn } = old;
    if (formula !== oldFormula) found.add('structure.formulas');
    if (!isDeepStrictEqual(column, oldColumn)) found.add('structure.columns');
  }
}

function classifySections(
  stored: InvoiceDocument,
  next: InvoiceDocument,
  found: Set<InvoiceChangeKind>,
): void {
  const before = new Map(stored.sections.map((section) => [section.id, section]));
  const ids = (items: readonly { id: string }[]) => items.map((item) => item.id);
  if (!isDeepStrictEqual(ids(stored.sections), ids(next.sections))) {
    found.add('structure.sections');
  }
  for (const section of next.sections) {
    const old = before.get(section.id);
    if (old) {
      if (
        section.title !== old.title ||
        section.baseId !== old.baseId ||
        section.subtotal.label !== old.subtotal.label ||
        !isDeepStrictEqual(ids(section.charges), ids(old.charges))
      ) {
        found.add('structure.sections');
      }
      if (section.subtotal.formula !== old.subtotal.formula) found.add('structure.formulas');
    } else if (section.subtotal.formula !== null) {
      found.add('structure.formulas');
    }
    for (const charge of section.charges) {
      const oldCharge = old?.charges.find((candidate) => candidate.id === charge.id);
      if (!oldCharge) {
        if (charge.formula.trim() !== '') found.add('structure.formulas');
      } else {
        if (charge.formula !== oldCharge.formula) found.add('structure.formulas');
        if (charge.label !== oldCharge.label) found.add('structure.sections');
      }
    }
  }
}

/** Every kind of change between the stored document and a normalized one. */
export function classifyInvoiceChanges(
  stored: InvoiceDocument,
  next: InvoiceDocument,
): Set<InvoiceChangeKind> {
  const found = new Set<InvoiceChangeKind>();
  classifyRows(stored, next, found);
  classifyColumns(stored, next, found);
  classifySections(stored, next, found);

  const byId = (items: readonly { id: string }[]) =>
    [...items].sort((a, b) => a.id.localeCompare(b.id));
  if (!isDeepStrictEqual(byId(stored.constants), byId(next.constants))) {
    found.add('structure.formulas');
  }
  if (
    stored.header.cols !== next.header.cols ||
    stored.header.rows !== next.header.rows ||
    !isDeepStrictEqual(byId(stored.header.cells), byId(next.header.cells))
  ) {
    found.add('structure.sections');
  }
  if (
    stored.grandTotal.id !== next.grandTotal.id ||
    stored.grandTotal.label !== next.grandTotal.label
  ) {
    found.add('structure.sections');
  }
  if (stored.grandTotal.formula !== next.grandTotal.formula) found.add('structure.formulas');
  return found;
}
