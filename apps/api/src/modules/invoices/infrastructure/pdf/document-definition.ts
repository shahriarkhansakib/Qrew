import type { ComputedInvoice } from '@qrew/contracts';
import type { InvoiceRenderMeta } from '../../domain/invoice-renderer.js';
import {
  CELL_PADDING_X,
  contentWidth,
  layoutColumns,
  PAGE_MARGIN,
  type TableLayout,
} from './column-layout.js';
import { buildTableModel, type TableModel, type TableRow } from './table-model.js';

/** Turns printable invoice data into a pdfmake document definition. */

const RULE = '#c8ccd2';
const MUTED = '#5b6270';
const ALERT = '#b42318';
const FILL: Partial<Record<TableRow['kind'], string>> = {
  heading: '#e8eaee',
  title: '#f4f5f7',
  grandTotal: '#e8eaee',
};

/**
 * A text node without ligatures: a ligature glyph loses letters when copied or searched. Only
 * strings that could form one say so, because pdfkit does not cache the layout of a run with font
 * features, which made a 500-row table several times slower.
 */
function textNode(text: string, style: object = {}): object {
  const features = /f[fil]/.test(text) ? { fontFeatures: { liga: false } } : {};
  return { text, ...style, ...features };
}

function titleBlock(invoice: ComputedInvoice, meta: InvoiceRenderMeta): object[] {
  const estimate = meta.documentType === 'estimate';
  const noun = estimate ? 'Estimate' : 'Invoice';
  const facts = [
    `${meta.status === 'draft' ? 'Draft reference' : `${noun} number`}: ${meta.number}`,
    meta.issueDate && `Issue date: ${meta.issueDate}`,
    meta.dueDate && `Due date: ${meta.dueDate}`,
    meta.revisionNo > 0 && `Revision ${meta.revisionNo}`,
  ].filter(Boolean);
  const title: object[] = [
    {
      columns: [
        {
          width: '*',
          stack: [
            textNode(meta.officeName, { fontSize: 16, bold: true }),
            ...(estimate ? [textNode('ESTIMATE', { fontSize: 13, bold: true })] : []),
            textNode(meta.templateName, { fontSize: 11, color: MUTED, margin: [0, 2, 0, 0] }),
            ...(invoice.billedTo
              ? [textNode(`Billed to: ${invoice.billedTo}`, { margin: [0, 8, 0, 0] })]
              : []),
          ],
        },
        { width: 210, alignment: 'right', stack: facts.map((fact) => textNode(String(fact))) },
      ],
      columnGap: 16,
    },
  ];
  if (meta.status === 'void') {
    const text = meta.voidReason ? `VOID: ${meta.voidReason}` : 'VOID';
    title.push(textNode(text, { color: ALERT, bold: true, margin: [0, 8, 0, 0] }));
  }
  return title;
}

/** The template's header grid with its row and column spans. */
function headerTable(header: ComputedInvoice['header'], width: number): object[] {
  if (header.cells.length === 0) return [];
  const body: object[][] = Array.from({ length: header.rows }, () =>
    Array.from({ length: header.cols }, () => ({ text: '' })),
  );
  for (const cell of header.cells) {
    for (let row = cell.row; row < cell.row + cell.rowspan; row++) {
      for (let col = cell.col; col < cell.col + cell.colspan; col++) {
        // pdfmake wants an empty placeholder for every slot a span covers.
        (body[row] as object[])[col] = {};
      }
    }
    (body[cell.row] as object[])[cell.col] = {
      stack: [
        ...(cell.label ? [textNode(cell.label, { color: MUTED, fontSize: 7.5 })] : []),
        ...(cell.value ? [textNode(cell.value)] : []),
      ],
      rowSpan: cell.rowspan,
      colSpan: cell.colspan,
    };
  }
  // Each column has 4 pt of padding either side and a 0.5 pt rule.
  const column = (width - 0.5) / header.cols - 8.5;
  return [
    {
      table: { widths: Array.from({ length: header.cols }, () => column), body },
      layout: {
        hLineWidth: () => 0.5,
        vLineWidth: () => 0.5,
        hLineColor: () => RULE,
        vLineColor: () => RULE,
      },
      margin: [0, 12, 0, 0],
    },
  ];
}

/**
 * One table for every section, so the headings repeat on each page. pdfmake keeps the rows of a
 * row span together, so each run that must share a page gets one in a zero-width first column.
 */
function itemTable(model: TableModel, layout: TableLayout): object {
  const spans = new Map(model.keep.map((run) => [run.start, run.length]));
  const body = model.rows.map((row, i) => {
    const fillColor = FILL[row.kind];
    const cells: object[] = [{ text: '', rowSpan: spans.get(i) ?? 1, fillColor }];
    for (const cell of row.cells) {
      cells.push(
        textNode(cell.text, {
          colSpan: cell.span,
          alignment: cell.align,
          bold: cell.bold,
          noWrap: cell.noWrap,
          fillColor,
        }),
      );
      for (let extra = 1; extra < cell.span; extra++) cells.push({});
    }
    return cells;
  });
  return {
    table: { headerRows: 1, dontBreakRows: true, widths: [0, ...layout.widths], body },
    layout: {
      hLineWidth: () => 0.5,
      vLineWidth: () => 0,
      hLineColor: () => RULE,
      paddingLeft: (column: number) => (column === 0 ? 0 : CELL_PADDING_X),
      paddingRight: (column: number) => (column === 0 ? 0 : CELL_PADDING_X),
      paddingTop: () => 2.5,
      paddingBottom: () => 2.5,
    },
    fontSize: layout.fontSize,
    margin: [0, 12, 0, 0],
  };
}

export function documentDefinition(invoice: ComputedInvoice, meta: InvoiceRenderMeta): object {
  const model = buildTableModel(invoice);
  const layout = layoutColumns(invoice, model);
  const margin = PAGE_MARGIN[layout.orientation];
  const mark = meta.status === 'issued' ? null : meta.status.toUpperCase();
  return {
    pageSize: 'A4',
    pageOrientation: layout.orientation,
    pageMargins: [margin, margin, margin, margin + 14],
    info: { title: meta.number },
    defaultStyle: { font: 'Roboto', fontSize: 9 },
    ...(mark ? { watermark: { text: mark, color: '#8a8f98', opacity: 0.18, bold: true } } : {}),
    content: [
      ...titleBlock(invoice, meta),
      ...headerTable(invoice.header, contentWidth(layout.orientation)),
      itemTable(model, layout),
      ...(meta.paymentTerms
        ? [
            { text: 'Payment terms', bold: true, margin: [0, 14, 0, 2] },
            textNode(meta.paymentTerms),
          ]
        : []),
    ],
    footer: (page: number, pages: number) => ({
      text: `Page ${page} of ${pages}`,
      alignment: 'center',
      fontSize: 8,
      color: MUTED,
      margin: [0, 10, 0, 0],
    }),
  };
}
