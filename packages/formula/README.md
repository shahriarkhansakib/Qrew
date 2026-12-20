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
