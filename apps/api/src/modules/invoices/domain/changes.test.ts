import type { InvoiceDocument } from '@qrew/contracts';
import { describe, expect, it } from 'vitest';
import { classifyInvoiceChanges, findLockedRowChange, normalizeDocument } from './changes.js';
import { upgradeDocument } from './upgrade.js';

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [DESCRIPTION, RATE, AMOUNT, SECTION, BASE, TOTAL, VAT, OTHER, OTHER_BASE] = [
  1, 2, 3, 4, 5, 6, 7, 8, 9,
].map(id) as [string, string, string, string, string, string, string, string, string];
const [FREIGHT, DUTY, HANDLING, NEW] = [20, 21, 22, 23].map(id) as [string, string, string, string];

type Row = InvoiceDocument['reservedRows'][number];

function row(rowId: string, description: string, rate = '', extra: Partial<Row> = {}): Row {
  return {
    id: rowId,
    origin: 'template',
    locked: false,
    cells: { [DESCRIPTION]: description, [RATE]: rate },
    formula: null,
    ...extra,
  };
}

function column(columnId: string, type: 'text' | 'number', role: 'description' | 'amount' | null) {
  return {
    id: columnId,
    label: role ?? 'rate',
    type,
    role,
    align: 'left' as const,
    width: null,
    options: [],
    formula: null,
    totaled: false,
    decimals: null,
  };
}

function base(): InvoiceDocument {
  return {
    header: { cols: 1, rows: 1, cells: [] },
    constants: [],
    columns: [
      column(DESCRIPTION, 'text', 'description'),
      column(RATE, 'number', null),
      column(AMOUNT, 'number', 'amount'),
    ],
    sections: [
      {
        id: SECTION,
        title: 'Items',
        rows: [row(FREIGHT, 'Freight', '10'), row(DUTY, 'Duty', '5', { locked: true })],
        charges: [{ id: VAT, label: 'VAT', formula: '1' }],
        baseId: BASE,
        subtotal: { label: 'Subtotal', formula: null },
      },
    ],
    reservedRows: [row(HANDLING, 'Handling', '50', { origin: 'reserved' })],
    grandTotal: { id: TOTAL, label: 'Total', formula: null },
  };
}

const rows = (document: InvoiceDocument) => document.sections[0]?.rows as Row[];

function edit(change: (document: InvoiceDocument) => void) {
  const submitted = structuredClone(base());
  change(submitted);
  const next = normalizeDocument(base(), submitted);
  return {
    next,
    changes: [...classifyInvoiceChanges(base(), next)].sort(),
    locked: findLockedRowChange(base(), next),
  };
}

describe('invoice change classifier', () => {
  describe('happy paths', () => {
    it('finds nothing in an untouched document and only values in an edited cell', () => {
      expect(edit(() => {}).changes).toEqual([]);
      expect(
        edit((doc) => {
          (rows(doc)[0] as Row).cells[RATE] = '12';
        }).changes,
      ).toEqual(['values']);
    });

    it('marks a catalog insert as reserved, with a changed rate, and a new row as custom', () => {
      const reserved = edit((doc) => {
        rows(doc).push(row(NEW, 'Handling', '60', { origin: 'custom' }));
      });
      expect(reserved.changes).toEqual(['rows.reserved']);
      expect(rows(reserved.next).at(-1)?.origin).toBe('reserved');

      const custom = edit((doc) => {
        rows(doc).push(row(NEW, 'Porter', '3', { origin: 'reserved', locked: true }));
      });
      expect(custom.changes).toEqual(['rows.custom']);
      expect(rows(custom.next).at(-1)).toMatchObject({ origin: 'custom', locked: false });
    });

    it('names each kind of structural change', () => {
      expect(
        edit((doc) => {
          (doc.sections[0]?.charges[0] as { formula: string }).formula = '2';
        }).changes,
      ).toEqual(['structure.formulas']);
      expect(
        edit((doc) => {
          (doc.sections[0] as { title: string }).title = 'Services';
        }).changes,
      ).toEqual(['structure.sections']);
      expect(
        edit((doc) => {
          (doc.columns[1] as { label: string }).label = 'Price';
        }).changes,
      ).toEqual(['structure.columns']);
    });
  });

  describe('edge cases', () => {
    it('sees a swap and a move between sections as arranging only', () => {
      expect(
        edit((doc) => {
          rows(doc).reverse();
        }).changes,
      ).toEqual(['rows.arrange']);
      expect(
        edit((doc) => {
          const moved = rows(doc).shift() as Row;
          doc.sections.push({
            id: OTHER,
            title: 'More',
            rows: [moved],
            charges: [],
            baseId: OTHER_BASE,
            subtotal: { label: 'Subtotal', formula: null },
          });
        }).changes,
      ).toEqual(['rows.arrange', 'structure.sections']);
    });

    it('asks for formulas too when a one-off row brings its own', () => {
      expect(
        edit((doc) => {
          rows(doc).push(row(NEW, 'Porter', '', { formula: '5' }));
        }).changes,
      ).toEqual(['rows.custom', 'structure.formulas']);
    });

    it('ignores edits of the catalog and keeps the stored one', () => {
      const result = edit((doc) => {
        doc.reservedRows = [];
      });
      expect(result.changes).toEqual([]);
      expect(result.next.reservedRows).toEqual(base().reservedRows);
    });

    it('keeps added rows where they were when upgrading', () => {
      const current = base();
      rows(current).splice(1, 0, row(NEW, 'Porter', '3', { origin: 'custom' }));
      const next = base();
      (rows(next)[0] as Row).cells[RATE] = '99';
      const upgraded = rows(upgradeDocument(current, next));
      expect(upgraded.map((r) => r.id)).toEqual([FREIGHT, NEW, DUTY]);
      expect(upgraded[0]?.cells[RATE]).toBe('10');
    });
  });

  describe('error cases', () => {
    it('ignores the claimed origin and lock of a stored row', () => {
      const result = edit((doc) => {
        Object.assign(rows(doc)[1] as Row, { origin: 'custom', locked: false });
        (rows(doc)[1] as Row).cells[RATE] = '1';
      });
      expect(rows(result.next)[1]).toMatchObject({ origin: 'template', locked: true });
      expect(result.locked).toBe(DUTY);
    });

    it('refuses to swap out the column of a locked value or to move the amount role', () => {
      const swapped = edit((doc) => {
        (doc.columns[1] as { id: string }).id = OTHER;
        for (const current of rows(doc)) current.cells = { [DESCRIPTION]: 'x', [OTHER]: '1' };
      });
      expect(swapped.locked).toBe(DUTY);

      const moved = edit((doc) => {
        (doc.columns[1] as { role: string | null }).role = 'amount';
        (doc.columns[2] as { role: string | null }).role = null;
      });
      expect(moved.locked).toBe(DUTY);
    });

    it('refuses removing a locked template row', () => {
      const result = edit((doc) => {
        rows(doc).pop();
      });
      expect(result.locked).toBe(DUTY);
      expect(result.changes).toEqual(['rows.custom']);
    });
  });
});
