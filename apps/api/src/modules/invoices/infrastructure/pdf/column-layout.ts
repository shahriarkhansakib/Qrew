import type { ComputedInvoice } from '@qrew/contracts';
import { fontMetrics } from './font-metrics.js';
import type { TableModel } from './table-model.js';

/** Chooses the page orientation, font size and column widths, so that numbers never wrap. */

const A4 = { width: 595.28, height: 841.89 };
export const PAGE_MARGIN = { portrait: 36, landscape: 28 } as const;
export const CELL_PADDING_X = 3;

/** In order of preference. */
const CHOICES = [
  ['portrait', 9],
  ['portrait', 8],
  ['landscape', 8],
  ['landscape', 7],
  ['landscape', 6],
  ['landscape', 5],
] as const;

/* In em, so they follow the font size. */
const TEXT_MIN = 3.5;
const TEXT_WORD_CAP = 9;
const TEXT_PREFERRED_CAP = 24;
const DESCRIPTION_SHARE = 3;
/** Kerning and rounding slack. */
const SLACK = 0.25;

export interface TableLayout {
  orientation: 'portrait' | 'landscape';
  fontSize: number;
  /** Content width of each column in points, padding excluded. */
  widths: number[];
}

export function contentWidth(orientation: TableLayout['orientation']): number {
  const page = orientation === 'portrait' ? A4.width : A4.height;
  return page - 2 * PAGE_MARGIN[orientation];
}

/** Narrowest and preferred width of each column, in em. */
function measure(invoice: ComputedInvoice, model: TableModel) {
  const { regular, bold } = fontMetrics();
  const min = invoice.columns.map(() => 1);
  const preferred = invoice.columns.map(() => 1);
  for (const row of model.rows) {
    let at = 0;
    for (const cell of row.cells) {
      const column = at;
      at += cell.span;
      // A spanning cell wraps within whatever its columns give it.
      if (cell.span > 1 || !cell.text) continue;
      const font = cell.bold ? bold : regular;
      const words = cell.noWrap ? [cell.text] : cell.text.split(/\s+/);
      let word = Math.max(...words.map((part) => font.width(part)));
      // Long words in text break; headings and numbers must fit whole.
      if (!cell.noWrap && row.kind !== 'heading') word = Math.min(word, TEXT_WORD_CAP);
      const type = invoice.columns[column]?.type;
      const floor = type === 'text' || type === 'select' ? TEXT_MIN : 0;
      const line = Math.max(...cell.text.split('\n').map((part) => font.width(part)));
      min[column] = Math.max(min[column] as number, word + SLACK, floor);
      preferred[column] = Math.max(preferred[column] as number, Math.min(line, TEXT_PREFERRED_CAP));
    }
  }
  return { min, preferred: preferred.map((width, i) => Math.max(width, min[i] as number)) };
}

/** Shares `total` in proportion to `weights`, giving no column less than its minimum. */
function share(total: number, weights: number[], min: number[]): number[] {
  const widths = [...min];
  const free = new Set(weights.map((_, i) => i));
  while (free.size > 0) {
    let room = total;
    let weight = 0;
    widths.forEach((width, i) => {
      if (free.has(i)) weight += weights[i] as number;
      else room -= width;
    });
    const proportional = (i: number) => (room * (weights[i] as number)) / weight;
    const short = [...free].filter((i) => proportional(i) < (min[i] as number));
    if (short.length === 0) {
      for (const i of free) widths[i] = proportional(i);
      break;
    }
    for (const i of short) free.delete(i);
  }
  return widths;
}

export function layoutColumns(invoice: ComputedInvoice, model: TableModel): TableLayout {
  const { min, preferred } = measure(invoice, model);
  const padding = invoice.columns.length * CELL_PADDING_X * 2;
  const needed = min.reduce((sum, width) => sum + width, 0);

  const fits = CHOICES.find(
    ([orientation, size]) => needed * size + padding <= contentWidth(orientation),
  );
  const orientation = fits?.[0] ?? 'landscape';
  const room = contentWidth(orientation) - padding;
  // Past the smallest choice the font shrinks to fit: a tiny number beats a broken one.
  const fontSize = fits?.[1] ?? room / needed;

  const minPoints = min.map((width) => width * fontSize);
  // A stored width is a relative weight, and a column without one counts as 1. With none stored
  // the content decides, and the description takes the larger share.
  const stored = invoice.columns.some((column) => column.width !== null);
  const weights = invoice.columns.map((column, i) => {
    if (stored) return column.width ?? 1;
    return (preferred[i] as number) * (column.role === 'description' ? DESCRIPTION_SHARE : 1);
  });

  return { orientation, fontSize, widths: share(room, weights, minPoints) };
}
