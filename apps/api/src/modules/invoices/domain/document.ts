/** Small helpers over `InvoiceDocument` shared by the change classifier and the template upgrade. */
import type { InvoiceDocument } from '@qrew/contracts';

export type InvoiceRow = InvoiceDocument['reservedRows'][number];
export type InvoiceSection = InvoiceDocument['sections'][number];

export interface PlacedRow {
  readonly row: InvoiceRow;
  readonly sectionId: string;
}

/** Section rows by id; the reserved catalog is not included. */
export function rowsById(document: InvoiceDocument): Map<string, PlacedRow> {
  return new Map(
    document.sections.flatMap((section) =>
      section.rows.map((row) => [row.id, { row, sectionId: section.id }] as const),
    ),
  );
}

/** Own properties only, so a column id never reads from the prototype; a missing cell is blank. */
export function cellOf(cells: Readonly<Record<string, string>>, columnId: string): string {
  return Object.hasOwn(cells, columnId) ? (cells[columnId] as string) : '';
}

export function pickCells(
  cells: Readonly<Record<string, string>>,
  columnIds: ReadonlySet<string>,
): Record<string, string> {
  return Object.fromEntries(Object.entries(cells).filter(([id]) => columnIds.has(id)));
}

/** What a person calls a row: its description, else its first filled cell; may be blank. */
function rowLabel(row: InvoiceRow, columns: InvoiceDocument['columns']): string {
  const description = columns.find((column) => column.role === 'description');
  const text = description ? cellOf(row.cells, description.id).trim() : '';
  if (text !== '') return text;
  const filled = columns.find((column) => cellOf(row.cells, column.id).trim() !== '');
  return filled ? cellOf(row.cells, filled.id).trim() : '';
}

/** The section rows of a template, id to label; the reserved catalog is not included. */
export function rowLabels(document: InvoiceDocument): Record<string, string> {
  return Object.fromEntries(
    [...rowsById(document)].map(([id, { row }]) => [id, rowLabel(row, document.columns)]),
  );
}
