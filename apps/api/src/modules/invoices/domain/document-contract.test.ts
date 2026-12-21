import {
  AVAILABLE_INVOICE_KINDS,
  CreateInvoiceRequestSchema,
  DEFAULT_INVOICE_NUMBERING,
  type InvoiceDocument,
  InvoiceDocumentSchema,
  InvoiceNumberingSchema,
  MAX_INVOICE_ROWS,
} from '@qrew/contracts';
import { describe, expect, it } from 'vitest';

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [DESCRIPTION, AMOUNT, SECTION, BASE, ROW, TOTAL, CELL_A, CELL_B] = [
  1, 2, 3, 4, 5, 6, 7, 8,
].map(id) as [string, string, string, string, string, string, string, string];

function row(rowId: string, cells: Record<string, string> = {}) {
  return { id: rowId, origin: 'template' as const, locked: false, cells, formula: null };
}

function column(columnId: string, role: 'description' | 'amount') {
  return {
    id: columnId,
    label: role,
    type: role === 'amount' ? ('number' as const) : ('text' as const),
    role,
    align: 'left' as const,
    width: null,
    options: [],
    formula: null,
    totaled: false,
  };
}

function cell(cellId: string, col: number, colspan = 1) {
  return {
    id: cellId,
    row: 0,
    col,
    rowspan: 1,
    colspan,
    label: 'Ref',
    source: { kind: 'empty' as const },
  };
}

function validDocument(): InvoiceDocument {
  return {
    header: { cols: 2, rows: 1, cells: [cell(CELL_A, 0), cell(CELL_B, 1)] },
    constants: [],
    columns: [column(DESCRIPTION, 'description'), column(AMOUNT, 'amount')],
    sections: [
      {
        id: SECTION,
        title: 'Items',
        rows: [row(ROW, { [DESCRIPTION]: 'Freight', [AMOUNT]: '10' })],
        charges: [],
        baseId: BASE,
        subtotal: { label: 'Subtotal', formula: null },
      },
    ],
    reservedRows: [],
    grandTotal: { id: TOTAL, label: 'Total', formula: null },
  };
}

function problems(change: (doc: InvoiceDocument) => void): string[] {
  const doc = validDocument();
  change(doc);
  const result = InvoiceDocumentSchema.safeParse(doc);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

describe('invoice contracts', () => {
  describe('happy paths', () => {
    it('parses a valid document', () => {
      expect(InvoiceDocumentSchema.parse(validDocument())).toEqual(validDocument());
    });

    it('offers only the general kind and has valid default numbering', () => {
      expect(AVAILABLE_INVOICE_KINDS).toEqual(['general']);
      expect(InvoiceNumberingSchema.safeParse(DEFAULT_INVOICE_NUMBERING).success).toBe(true);
    });
  });

  describe('edge cases', () => {
    it('accepts exactly the row cap, reserved rows included', () => {
      expect(
        problems((doc) => {
          doc.reservedRows = Array.from({ length: MAX_INVOICE_ROWS - 1 }, (_, i) =>
            row(id(100 + i)),
          );
        }),
      ).toEqual([]);
      expect(
        problems((doc) => {
          doc.reservedRows = Array.from({ length: MAX_INVOICE_ROWS }, (_, i) => row(id(100 + i)));
        }),
      ).toEqual([`A document holds at most ${MAX_INVOICE_ROWS} rows, reserved ones too`]);
    });
  });

  describe('error cases', () => {
    it('rejects a duplicate id', () => {
      expect(
        problems((doc) => {
          doc.grandTotal.id = ROW;
        }),
      ).toEqual(['Ids must be unique within the document']);
    });

    it('rejects two amount columns and none', () => {
      const message = 'Exactly one number column must have the amount role';
      expect(
        problems((doc) => {
          doc.columns.push(column(id(20), 'amount'));
        }),
      ).toEqual([message]);
      expect(
        problems((doc) => {
          doc.columns = [column(DESCRIPTION, 'description'), column(AMOUNT, 'description')];
        }),
      ).toEqual([message]);
    });

    it('rejects header cells that overlap or leave the grid', () => {
      expect(
        problems((doc) => {
          doc.header.cells = [cell(CELL_A, 0, 2), cell(CELL_B, 1)];
        }),
      ).toEqual(['Header cells overlap']);
      expect(
        problems((doc) => {
          doc.header.cells = [cell(CELL_A, 1, 2)];
        }),
      ).toEqual(['Header cell leaves the grid']);
    });

    it('rejects a cell that names an unknown column', () => {
      expect(
        problems((doc) => {
          doc.reservedRows = [row(id(30), { [id(31)]: 'x' })];
        }),
      ).toEqual(['Cell names an unknown column']);
    });

    it('rejects an oversized document', () => {
      expect(
        problems((doc) => {
          // 140 rows of 2,000 two-byte characters: under the row and text caps, over 512 KB.
          doc.reservedRows = Array.from({ length: 140 }, (_, i) =>
            row(id(100 + i), { [DESCRIPTION]: 'é'.repeat(2000) }),
          );
        }),
      ).toEqual(['Document is larger than 512 KB']);
    });

    it('rejects a client together with a recipient name', () => {
      expect(
        CreateInvoiceRequestSchema.safeParse({
          templateId: id(1),
          clientId: id(2),
          recipientName: 'Walk-in',
        }).success,
      ).toBe(false);
    });
  });
});
