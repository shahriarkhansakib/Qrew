import type { ComputedInvoice } from '@qrew/contracts';
import { groupDecimal, money } from './format.js';

/** The item table as plain strings, before any layout. */

export interface TableCell {
  text: string;
  /** Columns it covers. */
  span: number;
  align: 'left' | 'center' | 'right';
  bold: boolean;
  noWrap: boolean;
}

export interface TableRow {
  kind: 'heading' | 'title' | 'item' | 'charge' | 'subtotal' | 'totals' | 'grandTotal';
  cells: TableCell[];
}

export interface TableModel {
  rows: TableRow[];
  /** Runs of rows that must share a page: first index and length, in order, not overlapping. */
  keep: { start: number; length: number }[];
}

function cell(text: string, options: Partial<Omit<TableCell, 'text'>> = {}): TableCell {
  return { text, span: 1, align: 'left', bold: false, noWrap: false, ...options };
}

/** A label and an amount: the amount sits in its column, the label beside it. */
function amountRow(
  invoice: ComputedInvoice,
  kind: TableRow['kind'],
  label: string,
  value: string,
): TableRow {
  const { columns, currency, minorDigits } = invoice;
  const amountAt = columns.findIndex((column) => column.role === 'amount');
  const bold = kind !== 'charge';
  const text = money(value, currency, minorDigits);
  if (columns.length === 1) {
    return { kind, cells: [cell(`${label}: ${text}`, { align: 'right', bold })] };
  }
  const number = cell(text, { align: 'right', bold, noWrap: true });
  const after = columns.length - amountAt - 1;
  const cells =
    amountAt > 0
      ? [
          cell(label, { span: amountAt, align: 'right', bold }),
          number,
          ...(after ? [cell('', { span: after })] : []),
        ]
      : [number, cell(label, { span: after, bold })];
  return { kind, cells };
}

/** The column totals, when there are any, and the grand total. */
function totalRows(invoice: ComputedInvoice): TableRow[] {
  const { columns, columnTotals, currency, minorDigits, grandTotal } = invoice;
  const rows: TableRow[] = [];
  const free = (i: number) => columnTotals[columns[i]?.id ?? ''] === undefined;
  if (columns.some((_, i) => !free(i))) {
    const description = columns.findIndex((column) => column.role === 'description');
    const labelAt =
      description >= 0 && free(description) ? description : columns.findIndex((_, i) => free(i));
    rows.push({
      kind: 'totals',
      cells: columns.map((column, i) => {
        const value = columnTotals[column.id];
        if (value === undefined) return cell(i === labelAt ? 'Totals' : '', { bold: true });
        const text =
          column.role === 'amount' ? money(value, currency, minorDigits) : groupDecimal(value);
        return cell(text, { align: column.align, bold: true, noWrap: true });
      }),
    });
  }
  rows.push(amountRow(invoice, 'grandTotal', grandTotal.label, grandTotal.amount));
  return rows;
}

export function buildTableModel(invoice: ComputedInvoice): TableModel {
  const { columns, currency, minorDigits, sections } = invoice;
  const rows: TableRow[] = [
    {
      kind: 'heading',
      cells: columns.map((column) =>
        cell(column.role === 'amount' ? `${column.label} (${currency})` : column.label, {
          align: column.align,
          bold: true,
        }),
      ),
    },
  ];
  const keep: TableModel['keep'] = [];

  sections.forEach((section, index) => {
    const start = rows.length;
    if (section.title) {
      const title = cell(section.title, { span: columns.length, bold: true });
      rows.push({ kind: 'title', cells: [title] });
    }
    const itemStart = rows.length;
    for (const row of section.rows) {
      rows.push({
        kind: 'item',
        cells: columns.map((column) => {
          const raw = row.cells[column.id] ?? '';
          const text =
            column.type === 'number'
              ? groupDecimal(raw, column.role === 'amount' ? minorDigits : 0)
              : raw;
          const noWrap = column.type !== 'text' && column.type !== 'select';
          return cell(text, { align: column.align, noWrap });
        }),
      });
    }
    for (const charge of section.charges) {
      rows.push(amountRow(invoice, 'charge', charge.label, charge.amount));
    }
    rows.push(amountRow(invoice, 'subtotal', section.subtotal.label, section.subtotal.amount));
    // The totals join the last section's final run, so the grand total is never stranded.
    if (index === sections.length - 1) rows.push(...totalRows(invoice));

    // The title stays with the first row, and the subtotal with the last one.
    let tail = start;
    if (section.rows.length > 1) {
      if (itemStart > start) keep.push({ start, length: 2 });
      tail = itemStart + section.rows.length - 1;
    }
    if (rows.length - tail > 1) keep.push({ start: tail, length: rows.length - tail });
  });
  if (sections.length === 0) rows.push(...totalRows(invoice));

  return { rows, keep };
}
