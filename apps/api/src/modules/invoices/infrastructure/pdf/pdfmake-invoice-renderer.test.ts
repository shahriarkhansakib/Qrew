import type { ComputedInvoice } from '@qrew/contracts';
import { describe, expect, it } from 'vitest';
import type { InvoiceRenderMeta } from '../../domain/invoice-renderer.js';
import {
  fixtureMeta,
  longInvoice,
  sampleInvoice,
  sectionedInvoice,
  wideInvoice,
} from './fixtures.js';
import { groupDecimal } from './format.js';
import { PdfmakeInvoiceRenderer, unsupportedTextFields } from './pdfmake-invoice-renderer.js';
import { type PdfPage, readPdf } from './test-pdf-text.js';

const renderer = new PdfmakeInvoiceRenderer();

async function render(invoice: ComputedInvoice, meta: Partial<InvoiceRenderMeta> = {}) {
  return readPdf(await renderer.render(invoice, { ...fixtureMeta, ...meta }));
}

const allLines = (pages: PdfPage[]) => pages.flatMap((page) => page.lines);
const allText = (pages: PdfPage[]) => allLines(pages).join('\n');

function find(pages: PdfPage[], text: string) {
  const item = pages.flatMap((page) => page.items).find((i) => i.text.trim().startsWith(text));
  if (!item) throw new Error(`"${text}" is not in the PDF`);
  return item;
}

/** The first row under the repeated headings of each later page. */
function firstRows(pages: PdfPage[]): string[] {
  return pages.slice(1).map((page) => {
    const heading = page.lines.findIndex((line) => line.startsWith('SL Description'));
    return page.lines[heading + 1] ?? '';
  });
}

describe('pdfmake invoice renderer', () => {
  describe('happy paths', () => {
    it('prints the number, every row label and the totals on one A4 portrait page', async () => {
      const pages = await render(sampleInvoice());

      expect(pages).toHaveLength(1);
      expect(pages[0]?.width).toBeCloseTo(595.28, 1);
      const lines = allLines(pages);
      const text = lines.join('\n');
      for (const expected of [
        'Meridian Trading (Dhaka Office)',
        'Service invoice',
        'Billed to: Northwind Garments Ltd.',
        'Invoice number: INV-2026-0042',
        'Issue date: 2026-12-21',
        'Due date: 2027-01-05',
        'Amount (BDT)',
        'Payment within 15 days by bank transfer.',
        'Page 1 of 1',
      ]) {
        expect(text).toContain(expected);
      }
      for (let n = 1; n <= 5; n++) expect(text).toContain(`Line item ${n}`);
      expect(lines).toContain('1 Line item 1 2 1,250 2,500.00');
      expect(lines).toContain('VAT 15% BDT 1,125.00');
      expect(lines).toContain('Services subtotal BDT 8,625.00');
      expect(lines).toContain('Totals BDT 12,500.00');
      expect(lines).toContain('Grand total BDT 14,375.00');
      expect(text).not.toMatch(/DRAFT|VOID|Revision/);
    });

    it('marks a draft, a void invoice and a revision', async () => {
      const draft = allText(await render(sampleInvoice(), { status: 'draft', number: 'DRF-7' }));
      expect(draft).toContain('DRAFT');
      expect(draft).toContain('Draft reference: DRF-7');

      const voided = allText(
        await render(sampleInvoice(), {
          status: 'void',
          voidReason: 'Billed twice',
          revisionNo: 3,
        }),
      );
      expect(voided).toContain('VOID: Billed twice');
      expect(voided).toContain('Revision 3');
    });

    it('groups digits and pads amounts without rounding', () => {
      expect(groupDecimal('12500', 2)).toBe('12,500.00');
      expect(groupDecimal('-1234567.5', 2)).toBe('-1,234,567.50');
      expect(groupDecimal('999')).toBe('999');
      expect(groupDecimal('0.123456789012345678')).toBe('0.123456789012345678');
      expect(groupDecimal('n/a', 2)).toBe('n/a');
    });
  });

  describe('edge cases', () => {
    it('repeats the headings over 500 rows and numbers the pages, in under 3 seconds', async () => {
      const started = performance.now();
      const pdf = await renderer.render(longInvoice(500), fixtureMeta);
      expect(performance.now() - started).toBeLessThan(3000);

      const pages = readPdf(pdf);
      expect(pages.length).toBeGreaterThan(5);
      pages.forEach((page, i) => {
        expect(page.lines).toContain('SL Description Qty Rate Amount (BDT)');
        expect(page.lines).toContain(`Page ${i + 1} of ${pages.length}`);
      });
      const lines = new Set(allLines(pages));
      for (let n = 1; n <= 500; n++) {
        expect(lines).toContain(`${n} Line item ${n} 2 1,250 2,500.00`);
      }
    });

    it('lays out a 5-column header table with row and column spans', async () => {
      const pages = await render(sampleInvoice());
      const [consignee, order, delivery, vessel, voyage, bank] = [
        'Consignee',
        'Purchase',
        'Delivery',
        'Vessel',
        'Voyage',
        'Bank',
      ].map((label) => find(pages, label)) as ReturnType<typeof find>[];
      const column = (order?.x ?? 0) - (consignee?.x ?? 0);
      const at = (n: number) => (consignee?.x ?? 0) + (column / 2) * n;

      expect(delivery?.x).toBeCloseTo(at(3), 0);
      expect(vessel?.x).toBeCloseTo(at(2), 0);
      expect(voyage?.x).toBeCloseTo(at(4), 0);
      expect(bank?.x).toBeCloseTo(at(0), 0);
      expect(delivery?.y).toBe(consignee?.y);
      expect(voyage?.y).toBe(vessel?.y);
      expect(vessel?.y).toBeLessThan(order?.y ?? 0);
      expect(bank?.y).toBeLessThan(vessel?.y ?? 0);
    });

    it('turns 20 columns to landscape and keeps every number whole', async () => {
      const pages = await render(wideInvoice(8));

      expect(pages[0]?.width).toBeGreaterThan(pages[0]?.height ?? 0);
      const items = pages.flatMap((page) => page.items).map((item) => item.text.trim());
      expect(items.filter((text) => text === '1,250,000.50')).toHaveLength(17 * 8);
      expect(items.filter((text) => text === '10,000,004')).toHaveLength(17);
    });

    it('keeps very long numbers whole by shrinking the font', async () => {
      const long = '102880658436.21399176954732510288';
      const invoice = wideInvoice(1);
      for (const column of invoice.columns.slice(2, -1)) {
        const row = invoice.sections[0]?.rows[0];
        if (row) row.cells[column.id] = long;
      }
      const items = (await render(invoice)).flatMap((page) => page.items);

      const whole = items.filter(
        (item) => item.text.trim() === '102,880,658,436.21399176954732510288',
      );
      expect(whole).toHaveLength(17);
    });

    it('wraps long text, header cells included', async () => {
      const word = 'x'.repeat(400);
      const invoice = sampleInvoice();
      const row = invoice.sections[0]?.rows[0];
      const description = invoice.columns[1];
      if (row && description) row.cells[description.id] = word;
      const cell = invoice.header.cells[1];
      if (cell) cell.value = 'y'.repeat(200);

      const items = (await render(invoice)).flatMap((page) => page.items);
      for (const [letter, length] of [
        ['x', 400],
        ['y', 200],
      ] as const) {
        const parts = items.filter((item) => new RegExp(`^${letter}+$`).test(item.text.trim()));
        expect(parts.length).toBeGreaterThan(1);
        expect(parts.map((part) => part.text.trim()).join('')).toBe(letter.repeat(length));
      }
    });

    it('gives a column room in proportion to its stored width', async () => {
      const quantityAt = async (width: number) => {
        const invoice = sampleInvoice();
        const description = invoice.columns[1];
        if (description) description.width = width;
        return find(await render(invoice), 'Qty').x;
      };

      expect(await quantityAt(10)).toBeGreaterThan((await quantityAt(1)) + 50);
    });

    it('renders an empty section, and an invoice with no sections', async () => {
      const lines = allLines(await render(sectionedInvoice([2, 0, 1])));
      expect(lines).toContain('Part 2');
      expect(lines).toContain('Part 2 subtotal BDT 12,500.00');

      expect(allLines(await render(sectionedInvoice([])))).toContain('Grand total BDT 14,375.00');
    });

    it('never starts a page with a charge, subtotal or total', async () => {
      let pageBreaks = 0;
      // Every first section length around two page breaks.
      for (let rows = 24; rows <= 62; rows++) {
        const invoice = sectionedInvoice([rows, 3]);
        const first = invoice.sections[0];
        if (first) first.charges = [{ id: first.id, label: 'Handling charge', amount: '10' }];
        const starts = firstRows(await render(invoice));
        pageBreaks += starts.length;
        for (const start of starts) {
          expect(start, `${rows} rows`).not.toMatch(/subtotal|charge|Grand total/);
        }
      }
      expect(pageBreaks).toBeGreaterThan(0);
    }, 30_000);

    it('keeps letter pairs such as "fi" searchable', async () => {
      const text = allText(await render(sampleInvoice(), { officeName: 'Office fitting affairs' }));
      expect(text).toContain('Office fitting affairs');
    });
  });

  describe('error cases', () => {
    it('prints "?" for Bangla and emoji and reports the fields by label', async () => {
      const invoice = sampleInvoice();
      invoice.billedTo = 'রহিম';
      const description = invoice.columns[1];
      const row = invoice.sections[1]?.rows[0];
      if (description && row) row.cells[description.id] = 'Box 📦';
      const cell = invoice.header.cells[1];
      if (cell) cell.value = 'অর্ডার';
      const meta = { ...fixtureMeta, officeName: 'ঢাকা Office' };

      expect(unsupportedTextFields(invoice, meta)).toEqual([
        'Office name',
        'Billed to',
        'Purchase order',
        'Description (row 4)',
      ]);
      expect(renderer.unsupportedTextFields(invoice, meta)).toHaveLength(4);
      const text = allText(await render(invoice, meta));
      expect(text).toContain('???? Office');
      expect(text).toContain('Billed to: ????');
      expect(text).toContain('Box ?');
    });

    it('does not report a typed question mark or an invisible character', () => {
      const meta = { ...fixtureMeta, paymentTerms: 'Paid already?\u200d\ufe0f\r\nThank you' };

      expect(unsupportedTextFields(sampleInvoice(), meta)).toEqual([]);
    });
  });
});
