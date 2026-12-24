# `packages/formula` — Agent Guide

The shared invoice formula engine ([ADR-0010](../../docs/adr/0010-finance-and-invoices.md)).

## What

- [src/parser.ts](src/parser.ts): `parseFormula` (syntax + type check) and `dependencies(formula)` for the studio. Source syntax: numbers (`.5` and `12.` too), `{{$tok:<id>}}` token references, `+ - * /`, parentheses, comparisons (`< <= > >= == !=`) and `SUM`, `MIN`, `MAX`, `ROUND`, `IF` (lazy). An empty formula is `0`.
- [src/graph.ts](src/graph.ts): `TokenNode` (`row`, `column`, `section`, `constant`, `header_field`, `invoice_field`), `validateGraph` / `compileGraph` (unknown tokens, cycles with their path, reserved ids, duplicates) and the evaluation order.
- [src/evaluate.ts](src/evaluate.ts): `evaluate(nodes, { inputs, resolveExpenseCategory })` returns decimal strings keyed by token id.
- [src/decimal.ts](src/decimal.ts): the only `decimal.js` constructor (a private clone, `ROUND_HALF_UP`, 50 significant digits).
- [src/document.ts](src/document.ts): structural types of an invoice document and its computed form (the Zod schema in `packages/contracts` validates; keep them in step), and `EXCHANGE_RATE_TOKEN`.
- [src/compute.ts](src/compute.ts): `computeDocument(document, options)` returns every number of an invoice or the first `DocumentError`; `validateDocument(document, { kind })` returns every formula error with its `location`. [src/build.ts](src/build.ts) turns the document into the graph, [src/cycles.ts](src/cycles.ts) finds all cycles.
- [src/labels.ts](src/labels.ts): `renderFormula` / `parseDisplayFormula` between `{{$tok:<id>}}` and `[Name]` (`]]` escapes a `]`).
- Every call returns `Result<T>` with a typed `FormulaErrorCode` ([src/errors.ts](src/errors.ts)); user input never throws and never yields `Infinity`.

## How

- **Purity is enforced** by `pnpm lint:arch` (Boundary Rule 2b): no imports from `apps/*`, `@qrew/*`, Hono, Drizzle, `pg`, Zod or Node built-ins, and no Node/DOM globals. Only `decimal.js` is a runtime dependency. Use extensionless relative imports and no path aliases, so wiring can copy `src/` verbatim and hash-lock it.
- Rounding happens only on a node with `minorDigits` (half-up, ties away from zero): the amount column and money totals follow the currency, another number column follows its `decimals`, and `null` stays exact. Dependents read the rounded value. Everything else stays exact. Money values are strings, never numbers.
- A node whose value is 10^31 or more, or closer to zero than 10^-40, is `INVALID_NUMBER`: printing it would cost memory without limit.
- Formulas store stable token ids. `label` is display-only and ignored by the engine.
- `EXP_<TOKEN>` ids are the reserved expense-category kind: they are not graph nodes and resolve through `resolveExpenseCategory`; without it, evaluation fails with `EXPENSE_RESOLVER_MISSING`.
- In a document, a column id in a row or column formula means that row's cell; a row formula sets the amount cell and wins over the column formula. A row id is its amount, `baseId` the rows of a section, the section id its subtotal. Serial numbers run across sections. Reserved rows are validated but not computed.
- **Missing rows:** `templateRows` (id to label) lists the rows of the invoice's template. A formula naming one that is not in the document reads `0`, and `warnings` says which line (`ROW_NOT_ON_INVOICE`). Any other unknown id is `UNKNOWN_TOKEN`. Reserved rows cannot be named: an inserted copy has its own id, so the formula would read `0` beside a line that is there.
- **Blank numbers:** a row's number prints `''` when it is zero, something it reads in its own row was left empty and no zero was typed there. Totals do not change; type `0` to print `0.00`.
- Graph node ids are internal (`n0`, ...), so per-row expansion never lengthens a formula; errors are mapped back to document ids. Automatic sums are chunked so they stay under `MAX_FORMULA_LENGTH`.
- Evaluation is iterative (Kahn order); formula length and nesting depth are capped. Tests live next to the code in happy / edge / error sections: `pnpm --filter @qrew/formula test`.
- Any change here must be re-copied into wiring in the same release, or live previews will drift from the API.

## Why

- Server and editor must produce identical totals, so one dependency-free implementation runs in both.
- Exact decimals and one rounding point (the line total) make invoice totals reproducible and auditable.
- Ids instead of names keep formulas valid when rows are renamed or reordered.
- A tiny non-looping language keeps the engine total and safe to run on user-authored templates.
