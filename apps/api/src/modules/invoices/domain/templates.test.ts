import {
  DEFAULT_INVOICE_NUMBERING,
  type InvoiceDocument,
  InvoiceDocumentSchema,
  type InvoiceNumbering,
} from '@qrew/contracts';
import { computeDocument, validateDocument } from '@qrew/formula';
import { describe, expect, it } from 'vitest';
import { generateId } from '../../../shared/id.js';
import { blankInvoiceDocument, copyInvoiceDocument } from './documents.js';
import { changedDraftParts } from './draft-changes.js';
import { toValidationDocument } from './file-values.js';
import { numberingsConflict } from './number-overlap.js';

const ref = (id: string) => `{{$tok:${id}}}`;

/** The blank template with two rows, a charge, a reserved row and a header cell. */
function filledDocument(): InvoiceDocument {
  const doc = blankInvoiceDocument();
  const [, , quantity, rate] = doc.columns;
  const section = doc.sections[0];
  if (!quantity || !rate || !section) throw new Error('unexpected blank document');
  const row = (cells: Record<string, string>, formula: string | null = null) => ({
    id: generateId(),
    origin: 'template' as const,
    locked: false,
    cells,
    formula,
  });
  const first = row({ [quantity.id]: '2', [rate.id]: '50' });
  // Points forward and back: at a row and at the section base.
  section.rows.push(first, row({}, `${ref(first.id)} / 2`));
  section.charges.push({ id: generateId(), label: 'VAT', formula: `${ref(section.baseId)} * 0.1` });
  doc.reservedRows.push({ ...row({ [quantity.id]: '1' }), origin: 'reserved' });
  doc.header.cells.push({
    id: generateId(),
    row: 0,
    col: 0,
    rowspan: 1,
    colspan: 1,
    label: 'Note',
    source: { kind: 'text', text: 'Hello' },
  });
  return doc;
}

function edited(doc: InvoiceDocument, change: (copy: InvoiceDocument) => void): InvoiceDocument {
  const copy = structuredClone(doc);
  change(copy);
  return copy;
}

function allIds(doc: InvoiceDocument): string[] {
  return [
    ...doc.header.cells,
    ...doc.constants,
    ...doc.columns,
    ...doc.sections,
    ...doc.sections.flatMap((s) => [{ id: s.baseId }, ...s.rows, ...s.charges]),
    ...doc.reservedRows,
    doc.grandTotal,
  ].map((item) => item.id);
}

describe('blank and copied documents', () => {
  describe('happy path', () => {
    it('starts with one section and the five columns, amount = quantity x rate', () => {
      const doc = InvoiceDocumentSchema.parse(blankInvoiceDocument());
      expect(doc.sections).toHaveLength(1);
      expect(doc.sections[0]?.title).toBe('Section 1');
      expect(doc.columns.map((c) => c.label)).toEqual([
        'SL',
        'Description',
        'Quantity',
        'Rate',
        'Amount',
      ]);
      expect(doc.columns[4]?.formula).toBe(
        `${ref(doc.columns[2]?.id ?? '')} * ${ref(doc.columns[3]?.id ?? '')}`,
      );
      expect(validateDocument(toValidationDocument(doc), { kind: 'general' })).toEqual([]);
    });

    it('copies under new ids with formulas pointing at the copied rows', () => {
      const source = filledDocument();
      const copy = InvoiceDocumentSchema.parse(copyInvoiceDocument(source));

      expect(allIds(copy).filter((id) => allIds(source).includes(id))).toEqual([]);
      expect(copy.sections[0]?.rows[1]?.formula).toBe(
        `${ref(copy.sections[0]?.rows[0]?.id ?? '')} / 2`,
      );
      expect(validateDocument(toValidationDocument(copy), { kind: 'general' })).toEqual([]);
      const total = (doc: InvoiceDocument) => {
        const result = computeDocument(toValidationDocument(doc), { minorDigits: 2 });
        return result.ok ? result.value.totalMinor : result.error.code;
      };
      expect(total(copy)).toBe(total(source));
      expect(total(copy)).toBe(16_500);
    });
  });

  describe('edge cases', () => {
    it('leaves the source untouched', () => {
      const source = filledDocument();
      const before = structuredClone(source);
      copyInvoiceDocument(source);
      expect(source).toEqual(before);
    });

    it('preserves cleared or renamed section titles when copying', () => {
      const source = edited(filledDocument(), (d) => {
        const first = d.sections[0];
        if (first) first.title = '';
        d.sections.push({
          id: generateId(),
          title: 'Materials',
          rows: [],
          charges: [],
          baseId: generateId(),
          subtotal: { label: 'Subtotal', formula: null },
        });
      });
      const copy = InvoiceDocumentSchema.parse(copyInvoiceDocument(source));
      expect(copy.sections.map((s) => s.title)).toEqual(['', 'Materials']);
    });

    it('accepts an empty string or 200-character section title', () => {
      for (const title of ['', 'x'.repeat(200)]) {
        const doc = edited(blankInvoiceDocument(), (d) => {
          const first = d.sections[0];
          if (first) first.title = title;
        });
        expect(InvoiceDocumentSchema.parse(doc).sections[0]?.title).toBe(title);
      }
    });
  });

  describe('error cases', () => {
    it('rejects a section title longer than 200 characters', () => {
      const doc = edited(blankInvoiceDocument(), (d) => {
        const first = d.sections[0];
        if (first) first.title = 'x'.repeat(201);
      });
      expect(InvoiceDocumentSchema.safeParse(doc).success).toBe(false);
    });
  });
});

describe('changedDraftParts', () => {
  const doc = filledDocument();

  describe('happy path', () => {
    it('names the part each change belongs to', () => {
      const header = edited(doc, (d) => {
        for (const cell of d.header.cells) cell.label = 'Other';
      });
      const rows = edited(doc, (d) => {
        d.sections[0]?.rows.pop();
      });
      const reserved = edited(doc, (d) => {
        d.reservedRows.pop();
      });
      const layout = edited(doc, (d) => {
        d.grandTotal.label = 'Sum';
      });
      expect(changedDraftParts(doc, header)).toEqual(['header_fields']);
      expect(changedDraftParts(doc, rows)).toEqual(['rows']);
      expect(changedDraftParts(doc, reserved)).toEqual(['reserved_items']);
      expect(changedDraftParts(doc, layout)).toEqual(['layout']);
    });

    it('counts column, subtotal and grand total formulas as rows', () => {
      for (const change of [
        (d: InvoiceDocument) => {
          const amount = d.columns[4];
          if (amount) amount.formula = null;
        },
        (d: InvoiceDocument) => {
          const section = d.sections[0];
          if (section) section.subtotal.formula = ref(section.baseId);
        },
        (d: InvoiceDocument) => {
          d.grandTotal.formula = '1';
        },
      ]) {
        expect(changedDraftParts(doc, edited(doc, change))).toEqual(['rows']);
      }
    });
  });

  describe('edge cases', () => {
    it('sees no change in an equal document with its keys in another order', () => {
      const reordered = Object.fromEntries(Object.entries(doc).reverse()) as InvoiceDocument;
      expect(changedDraftParts(doc, reordered)).toEqual([]);
    });

    it('treats removing a column, and the cells in it, as layout only', () => {
      const removed = edited(doc, (d) => {
        const [quantity] = d.columns.splice(2, 1);
        if (!quantity) return;
        for (const row of [...d.sections.flatMap((s) => s.rows), ...d.reservedRows]) {
          delete row.cells[quantity.id];
        }
      });
      expect(changedDraftParts(doc, removed)).toEqual(['layout']);
    });

    it('claims an empty cell added to a list for that list', () => {
      const blankCell = (row: { cells: Record<string, string> } | undefined) => {
        if (row) row.cells[doc.columns[1]?.id ?? ''] = '';
      };
      const inSection = edited(doc, (d) => blankCell(d.sections[0]?.rows[0]));
      const inReserved = edited(doc, (d) => blankCell(d.reservedRows[0]));
      expect(changedDraftParts(doc, inSection)).toEqual(['rows']);
      expect(changedDraftParts(doc, inReserved)).toEqual(['reserved_items']);
    });

    it('sees a row moved into the reserved rows, and an empty section as layout', () => {
      const moved = edited(doc, (d) => {
        d.reservedRows.push(...(d.sections[0]?.rows.splice(0, 1) ?? []));
      });
      const added = edited(doc, (d) => {
        d.sections.push({
          id: generateId(),
          title: 'More',
          rows: [],
          charges: [],
          baseId: generateId(),
          subtotal: { label: 'Subtotal', formula: null },
        });
      });
      expect(changedDraftParts(doc, moved)).toEqual(['rows', 'reserved_items']);
      expect(changedDraftParts(doc, added)).toEqual(['layout']);
    });

    it('needs rows as well as layout to remove a section that has rows', () => {
      const removed = edited(doc, (d) => {
        d.sections = [];
      });
      expect(changedDraftParts(doc, removed)).toEqual(['rows', 'layout']);
    });
  });
});

describe('numberingsConflict', () => {
  const template = (code: string, numbering: InvoiceNumbering = DEFAULT_INVOICE_NUMBERING) => ({
    code,
    numbering,
  });
  const issued = (code: string, format: string) =>
    template(code, {
      ...DEFAULT_INVOICE_NUMBERING,
      issued: { format, resetPeriod: 'never' },
    });

  describe('happy path', () => {
    it('lets different codes share the default formats', () => {
      expect(numberingsConflict(template('INV'), template('QUO'))).toBe(false);
      expect(numberingsConflict(template('A'), template('A-2026'))).toBe(false);
    });
  });

  describe('edge cases', () => {
    it.each([
      ['a literal spelling the other prefix', 'B', 'A-{YYYY}-{SEQ:4}'],
      ['a fixed year in place of the year token', 'B', 'a-2026-{SEQ:4}'],
      ['a shorter padding that grows into the other', 'B', 'A-{YYYY}-{SEQ}'],
      ['a sequence that swallows the year', 'B', 'A-2{SEQ:3}-{SEQ:4}'.replace('-{SEQ:4}', '-0001')],
    ])('finds %s', (_name, code, format) => {
      expect(numberingsConflict(template('A'), issued(code, format))).toBe(true);
    });

    it.each([
      ['another separator', 'A/{YYYY}/{SEQ:4}'],
      ['more digits than the year has', 'A-20260-{SEQ:4}'],
      ['a narrower last part', 'A-{YYYY}-X{SEQ:4}'],
    ])('passes %s', (_name, format) => {
      expect(numberingsConflict(template('A'), issued('B', format))).toBe(false);
    });
  });
});
