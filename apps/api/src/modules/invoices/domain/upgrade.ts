/** Moving a draft to a newer template version, and describing what that would change. */
import { isDeepStrictEqual } from 'node:util';
import type { ComputedInvoice, InvoiceDifference, InvoiceDocument } from '@qrew/contracts';
import { cellOf, type InvoiceRow, type InvoiceSection, pickCells, rowsById } from './document.js';

/** Puts an added row where it was: after the row it followed, else first, else last. */
function place(rows: InvoiceRow[], row: InvoiceRow, preceding: readonly InvoiceRow[]): void {
  for (let i = preceding.length - 1; i >= 0; i -= 1) {
    const at = rows.findIndex((candidate) => candidate.id === preceding[i]?.id);
    if (at !== -1) {
      rows.splice(at + 1, 0, row);
      return;
    }
  }
  if (preceding.length === 0) rows.unshift(row);
  else rows.push(row);
}

/**
 * The new version's document with the invoice's values carried over by row and column id. Locked
 * rows take the template's values; rows the invoice added (one-off and reserved) are kept.
 */
export function upgradeDocument(current: InvoiceDocument, next: InvoiceDocument): InvoiceDocument {
  const columnIds = new Set(next.columns.map((column) => column.id));
  const old = rowsById(current);
  /* A blank cell is a value too, in every column the invoice already had. */
  const carried = current.columns.map((column) => column.id).filter((id) => columnIds.has(id));
  const sections: InvoiceSection[] = next.sections.map((section) => ({
    ...section,
    rows: section.rows.map((row) => {
      const before = old.get(row.id);
      const cells =
        before && !row.locked
          ? {
              ...row.cells,
              ...Object.fromEntries(carried.map((id) => [id, cellOf(before.row.cells, id)])),
            }
          : row.cells;
      return { ...row, origin: 'template' as const, cells };
    }),
  }));

  const taken = new Set(sections.flatMap((section) => section.rows.map((row) => row.id)));
  for (const section of current.sections) {
    section.rows.forEach((row, index) => {
      if (row.origin === 'template' || taken.has(row.id)) return;
      let target = sections.find((candidate) => candidate.id === section.id);
      const moved = !target;
      target ??= sections.at(-1);
      if (!target) {
        target = { ...section, rows: [], charges: [] };
        sections.push(target);
      }
      const kept = { ...row, cells: pickCells(row.cells, columnIds) };
      if (moved) target.rows.push(kept);
      else place(target.rows, kept, section.rows.slice(0, index));
    });
  }

  return {
    ...next,
    sections,
    reservedRows: next.reservedRows.map((row) => ({ ...row, origin: 'reserved' as const })),
  };
}

export interface UpgradeSide {
  readonly document: InvoiceDocument;
  readonly headerValues: Readonly<Record<string, string>>;
  readonly computed: ComputedInvoice | null;
}

interface Item {
  readonly id: string;
  readonly label: string;
  /** What is shown as `before` / `after`. */
  readonly text: string | null;
  /** Compared to tell whether the item changed. */
  readonly value: unknown;
}

function compare(
  target: InvoiceDifference['target'],
  before: readonly Item[],
  after: readonly Item[],
): InvoiceDifference[] {
  const old = new Map(before.map((item) => [item.id, item]));
  const fresh = new Set(after.map((item) => item.id));
  const differences: InvoiceDifference[] = [];
  for (const item of before) {
    if (fresh.has(item.id)) continue;
    const { id, label, text } = item;
    differences.push({ kind: 'removed', target, id, label, before: text, after: null });
  }
  for (const { id, label, text, value } of after) {
    const was = old.get(id);
    if (!was) {
      differences.push({ kind: 'added', target, id, label, before: null, after: text });
    } else if (!isDeepStrictEqual(was.value, value)) {
      differences.push({ kind: 'changed', target, id, label, before: was.text, after: text });
    }
  }
  return differences;
}

function headerItems({ document, headerValues, computed }: UpgradeSide): Item[] {
  /* `client` and `invoice` cells have no value of their own; show what would be printed. */
  const printed = new Map(computed?.header.cells.map((cell) => [cell.id, cell.value]));
  return document.header.cells.map((cell) => {
    const { source } = cell;
    const text =
      source.kind === 'input'
        ? Object.hasOwn(headerValues, cell.id)
          ? (headerValues[cell.id] as string)
          : source.defaultValue
        : source.kind === 'text'
          ? source.text
          : (printed.get(cell.id) ?? null);
    return { id: cell.id, label: cell.label, text, value: [cell, text] };
  });
}

/** A row as `Column: value; ...`, computed amounts included when there are any. */
function rowItems({ document, computed }: UpgradeSide): Item[] {
  const results = new Map(
    computed?.sections.flatMap((section) => section.rows.map((row) => [row.id, row.cells])),
  );
  return document.sections.flatMap((section) =>
    section.rows.map((row) => {
      const cells = { ...row.cells, ...results.get(row.id) };
      const columns = document.columns.filter((column) => column.type !== 'serial');
      const shown = columns.filter((column) => cellOf(cells, column.id) !== '');
      const values = shown
        .map((column) => `${column.label}: ${cellOf(cells, column.id)}`)
        .join('; ');
      const named = shown.find((column) => column.role === 'description') ?? shown[0];
      const label = named ? cellOf(cells, named.id) : '';
      const formula = row.formula === null ? '' : `; Formula: ${row.formula}`;
      const text = `Section: ${section.title}; ${values}${formula}`;
      return { id: row.id, label, text, value: [values, row.formula, section.id] };
    }),
  );
}

const columnItems = ({ document }: UpgradeSide): Item[] =>
  document.columns.map((column) => ({
    id: column.id,
    label: column.label,
    text: column.formula ?? column.label,
    value: column,
  }));

const constantItems = ({ document }: UpgradeSide): Item[] =>
  document.constants.map((constant) => ({
    id: constant.id,
    label: constant.label,
    text: constant.value,
    value: constant,
  }));

const sectionItems = ({ document }: UpgradeSide): Item[] =>
  document.sections.map((section) => ({
    id: section.id,
    label: section.title,
    text: section.title,
    value: [section.title, section.subtotal],
  }));

const chargeItems = ({ document }: UpgradeSide): Item[] =>
  document.sections.flatMap((section) =>
    section.charges.map((charge) => ({
      id: charge.id,
      label: charge.label,
      text: charge.formula,
      value: charge,
    })),
  );

const totalItems = ({ document, computed }: UpgradeSide): Item[] => {
  const amount = computed?.grandTotal.amount ?? null;
  const { id, label, formula } = document.grandTotal;
  return [{ id, label, text: amount, value: [amount, label, formula] }];
};

/** The items both sides have whose place among those items changed. */
function moved(
  target: InvoiceDifference['target'],
  before: readonly { readonly id: string; readonly label: string }[],
  after: readonly { readonly id: string; readonly label: string }[],
): InvoiceDifference[] {
  const kept = new Set(after.map((item) => item.id));
  const old = before.filter((item) => kept.has(item.id)).map((item) => item.id);
  const was = new Map(old.map((id, index) => [id, index]));
  return after
    .filter((item) => was.has(item.id))
    .flatMap(({ id, label }, index) => {
      const from = was.get(id) as number;
      return from === index
        ? []
        : [
            {
              kind: 'changed' as const,
              target,
              id,
              label,
              before: `Position ${from + 1}`,
              after: `Position ${index + 1}`,
            },
          ];
    });
}

/** New orders and a new header grid, which `describeDifferences` does not see: it matches by id. */
export function describeMoves(before: UpgradeSide, after: UpgradeSide): InvoiceDifference[] {
  const titled = (items: readonly { id: string; title: string }[]) =>
    items.map(({ id, title }) => ({ id, label: title }));
  const beforeRows = rowItems(before);
  const afterRows = rowItems(after);
  /* Rows and charges are placed within their section; one that changed section is listed already. */
  const within = after.document.sections.flatMap((section) => {
    const old = before.document.sections.find((candidate) => candidate.id === section.id);
    if (!old) return [];
    const inSection = (items: Item[], rows: readonly { id: string }[]) =>
      rows.flatMap((row) => items.find((item) => item.id === row.id) ?? []);
    return [
      ...moved('row', inSection(beforeRows, old.rows), inSection(afterRows, section.rows)),
      ...moved('charge', old.charges, section.charges),
    ];
  });
  const grid = ({ document }: UpgradeSide) =>
    `${document.header.cols} columns, ${document.header.rows} rows`;
  return [
    ...(grid(before) === grid(after)
      ? []
      : [
          {
            kind: 'changed' as const,
            target: 'header' as const,
            id: null,
            label: 'Header grid',
            before: grid(before),
            after: grid(after),
          },
        ]),
    ...moved('column', before.document.columns, after.document.columns),
    ...moved('section', titled(before.document.sections), titled(after.document.sections)),
    ...within,
  ];
}

export function describeDifferences(before: UpgradeSide, after: UpgradeSide): InvoiceDifference[] {
  const sections = [
    ['header', headerItems],
    ['constant', constantItems],
    ['column', columnItems],
    ['section', sectionItems],
    ['row', rowItems],
    ['charge', chargeItems],
    ['total', totalItems],
  ] as const;
  /* Printed header values are compared only when both sides have them. */
  const both = before.computed !== null && after.computed !== null;
  const sideOf = (side: UpgradeSide, target: InvoiceDifference['target']) =>
    target === 'header' && !both ? { ...side, computed: null } : side;
  return sections.flatMap(([target, items]) =>
    compare(target, items(sideOf(before, target)), items(sideOf(after, target))),
  );
}
