/**
 * Writes sample PDFs to the git-ignored `.tmp/invoice-samples/` and reports time and memory.
 * Run: `pnpm --filter @qrew/api invoices:pdf-samples`
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  fixtureMeta,
  longInvoice,
  sampleInvoice,
  sectionedInvoice,
  wideInvoice,
} from './fixtures.js';
import { PdfmakeInvoiceRenderer } from './pdfmake-invoice-renderer.js';

const out = path.resolve(import.meta.dirname, '../../../../../../../.tmp/invoice-samples');
mkdirSync(out, { recursive: true });
const renderer = new PdfmakeInvoiceRenderer();
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`;

const samples = [
  // First, so the process peak it reports is its own.
  ['500-rows', longInvoice(500), fixtureMeta],
  ['500-rows-20-columns', wideInvoice(500), fixtureMeta],
  ['standard', sampleInvoice(), fixtureMeta],
  ['draft', sampleInvoice(), { ...fixtureMeta, status: 'draft', number: 'DRF-0042' }],
  [
    'void-revised-bangla',
    sectionedInvoice([3, 0, 2]),
    { ...fixtureMeta, status: 'void', revisionNo: 2, voidReason: 'ভুল গ্রাহক (wrong client) 🙂' },
  ],
  ['20-columns', wideInvoice(), fixtureMeta],
] as const;

for (const [name, invoice, meta] of samples) {
  const before = process.memoryUsage.rss();
  const started = performance.now();
  const pdf = await renderer.render(invoice, meta);
  const ms = Math.round(performance.now() - started);
  // maxRSS is in kilobytes.
  const peak = process.resourceUsage().maxRSS * 1024;
  writeFileSync(path.join(out, `${name}.pdf`), pdf);
  process.stdout.write(
    `${name}: ${ms} ms, ${(pdf.length / 1024).toFixed(0)} KB, ` +
      `RSS ${mb(before)} before, process peak ${mb(peak)}\n`,
  );
}
process.stdout.write(`Written to ${out}\n`);
