import type { ComputedInvoice } from '@qrew/contracts';
import type { InvoiceRenderMeta } from '../../domain/invoice-renderer.js';
import { fontMetrics } from './font-metrics.js';

/** Joiners, direction marks and variation selectors: invisible, so dropped rather than `?`. */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}|\r/gu;

/** The text as the fonts can print it. */
export function printable(text: string): string {
  const { regular, bold } = fontMetrics();
  let result = '';
  for (const char of text.normalize('NFC').replace(INVISIBLE, '').replace(/\t/g, ' ')) {
    const code = char.codePointAt(0) as number;
    result += char === '\n' || (regular.has(code) && bold.has(code)) ? char : '?';
  }
  return result;
}

const marks = (text: string) => text.split('?').length;

/**
 * Copies of the invoice and meta with every printed string passed through `printable`, and the
 * labels of the fields that lost characters. One walk serves both, so they cannot disagree.
 */
export function toPrintable(
  invoice: ComputedInvoice,
  meta: InvoiceRenderMeta,
): { invoice: ComputedInvoice; meta: InvoiceRenderMeta; fields: string[] } {
  const fields = new Set<string>();
  const text = (value: string, label: string): string => {
    const result = printable(value);
    // Only a `?` that was not typed means a character was lost.
    if (marks(result) > marks(value)) fields.add(label);
    return result;
  };
  const optional = (value: string | null, label: string) =>
    value === null ? null : text(value, label);

  const printedMeta: InvoiceRenderMeta = {
    ...meta,
    officeName: text(meta.officeName, 'Office name'),
    templateName: text(meta.templateName, 'Template name'),
    number: text(meta.number, 'Number'),
    paymentTerms: optional(meta.paymentTerms, 'Payment terms'),
    voidReason: optional(meta.voidReason, 'Void reason'),
  };
  const billedTo = optional(invoice.billedTo, 'Billed to');

  const cells = invoice.header.cells.map((cell) => {
    const place = `(row ${cell.row + 1}, column ${cell.col + 1})`;
    const label = text(cell.label, `Header label ${place}`);
    return { ...cell, label, value: text(cell.value, label || `Header cell ${place}`) };
  });
  const columns = invoice.columns.map((column, i) => ({
    ...column,
    label: text(column.label, `Column ${i + 1} heading`),
  }));

  let rowNumber = 0;
  const sections = invoice.sections.map((section, s) => ({
    ...section,
    title: text(section.title, `Section ${s + 1} title`),
    rows: section.rows.map((row) => {
      rowNumber++;
      const values: Record<string, string> = {};
      for (const column of columns) {
        values[column.id] = text(row.cells[column.id] ?? '', `${column.label} (row ${rowNumber})`);
      }
      return { ...row, cells: values };
    }),
    charges: section.charges.map((charge, c) => ({
      ...charge,
      label: text(charge.label, `Section ${s + 1} charge ${c + 1}`),
    })),
    subtotal: {
      ...section.subtotal,
      label: text(section.subtotal.label, `Section ${s + 1} subtotal label`),
    },
  }));

  return {
    invoice: {
      ...invoice,
      billedTo,
      header: { ...invoice.header, cells },
      columns,
      sections,
      grandTotal: {
        ...invoice.grandTotal,
        label: text(invoice.grandTotal.label, 'Grand total label'),
      },
    },
    meta: printedMeta,
    fields: [...fields],
  };
}
