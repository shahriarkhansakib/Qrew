# `@qrew/formula`

Pure, shared formula engine for invoices (ADR-0010). The API runs it as the authority; wiring copies it verbatim for live previews. See [AGENTS.md](AGENTS.md) for what, how and why.

```ts
import { evaluate } from '@qrew/formula';

const result = evaluate([
  { id: 'qty', kind: 'column', value: '3' },
  { id: 'price', kind: 'column', value: '19.99' },
  { id: 'line', kind: 'row', formula: '{{$tok:qty}} * {{$tok:price}}', minorDigits: 2 },
]);
// { ok: true, value: { qty: '3', price: '19.99', line: '59.97' } }
```

For a whole invoice document (the model is in `src/document.ts`):

```ts
import { computeDocument, validateDocument } from '@qrew/formula';

const problems = validateDocument(template, { kind: 'general' }); // every error, with its location
const computed = computeDocument(template, {
  minorDigits: 2,
  invoiceFields: { exchange_rate: '0.0091' }, // read by {{$tok:exchange_rate}}
  headerValues: {}, // typed and client header cells, by cell id
  templateRows: {}, // the template's rows, id to label: one that was removed reads 0
});
// computed.value: header, sections, column totals, grandTotal and totalMinor
// computed.warnings: lines a formula names that are not on the invoice
```

`renderFormula` and `parseDisplayFormula` convert between stored formulas and `[Name]` form.
