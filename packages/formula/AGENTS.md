# `packages/formula` — Agent Guide

The shared invoice formula engine ([ADR-0010](../../docs/adr/0010-finance-and-invoices.md)).

## What

- [src/parser.ts](src/parser.ts): `parseFormula` (syntax + type check) and `dependencies(formula)` for the studio. Source syntax: numbers, `{{$tok:<id>}}` token references, `+ - * /`, parentheses, comparisons (`< <= > >= == !=`) and `SUM`, `MIN`, `MAX`, `ROUND`, `IF` (lazy). An empty formula is `0`.
- [src/graph.ts](src/graph.ts): `TokenNode` (`row`, `column`, `section`, `constant`, `header_field`, `invoice_field`), `validateGraph` / `compileGraph` (unknown tokens, cycles with their path, reserved ids, duplicates) and the evaluation order.
- [src/evaluate.ts](src/evaluate.ts): `evaluate(nodes, { inputs, resolveExpenseCategory })` returns decimal strings keyed by token id.
- [src/decimal.ts](src/decimal.ts): the only `decimal.js` constructor (a private clone, `ROUND_HALF_UP`, 50 significant digits).
- Every call returns `Result<T>` with a typed `FormulaErrorCode` ([src/errors.ts](src/errors.ts)); user input never throws and never yields `Infinity`.

## How

- **Purity is enforced** by `pnpm lint:arch` (Boundary Rule 2b): no imports from `apps/*`, `@qrew/*`, Hono, Drizzle, `pg`, Zod or Node built-ins, and no Node/DOM globals. Only `decimal.js` is a runtime dependency. Use extensionless relative imports and no path aliases, so wiring can copy `src/` verbatim and hash-lock it.
- Rounding happens only on a node with `minorDigits` (half-up, ties away from zero); dependents read the rounded value. Everything else stays exact. Money values are strings, never numbers.
- Formulas store stable token ids. `label` is display-only and ignored by the engine.
- `EXP_<TOKEN>` ids are the reserved expense-category kind: they are not graph nodes and resolve through `resolveExpenseCategory`; without it, evaluation fails with `EXPENSE_RESOLVER_MISSING`.
- Evaluation is iterative (Kahn order); formula length and nesting depth are capped. Tests live next to the code in happy / edge / error sections: `pnpm --filter @qrew/formula test`.
- Any change here must be re-copied into wiring in the same release, or live previews will drift from the API.

## Why

- Server and editor must produce identical totals, so one dependency-free implementation runs in both.
- Exact decimals and one rounding point (the line total) make invoice totals reproducible and auditable.
- Ids instead of names keep formulas valid when rows are renamed or reordered.
- A tiny non-looping language keeps the engine total and safe to run on user-authored templates.
