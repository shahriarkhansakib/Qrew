# ADR-0010: Finance Area, Invoice Template Engine and the Shared Formula Engine

- **Date:** 2026-12-21
- **Status:** accepted
- **Deciders:** Project Owner

## Context

Qrew #96 recorded the owner's answers (2026-12-20) for the finance area: invoices, finances, wallets, expenses and files. The owner then settled the invoice build plan on 2026-12-21 (comment on #96). This ADR is the single source of truth for both. Implementation is split into build issues; the first is #101, the shared formula engine in `packages/formula`.

## Decision

### 1. Modules

Five module keys (ADR-0008) stay **reserved** (not grantable) until built:

| Key | Scope | Depends on |
| :--- | :--- | :--- |
| `wallets` | Staff wallets, requisitions, disbursements, settlements | — |
| `expenses` | Expense entries and categories | `wallets` |
| `invoices` | Invoices (`invoice_templates` depends on it and `office_config`) | — |
| `finances` | Client ledger, payments, dues, aging | — |
| `ops_files` | Client files / jobs with configurable stages | — |

Activating a key changes the strict active-key enum in response schemas, so it needs a wiring re-sync merged at the same time (as #99 did with wiring #239).

### 2. Invoices

- An invoice attaches to a **file, a client, or nothing** (free-standing, recipient typed on it).
- **One template engine, three kinds:** `general` (client or typed recipient), `file` (file header table plus expense-category tokens) and `order` (order lines fill the rows; a minimal default template for shops). Build order: general → file → order. Expense tokens are required in the first version of the file kind, so wallets and expenses come first.
- Templates have **custom column configuration**, **reserved line items**, a **file header table** and the formula engine below.
- **Templates are versioned.** An invoice keeps its version; a draft may opt in to the latest after a preview. Issued invoices never change silently.
- **Numbering:** two counters per template, a draft reference and an issued number, each with its own format on the template config page. The issued number is taken on issue, with no gaps; the draft keeps its reference. All numbering uses the shared numbering service (tokens such as `{YYYY}`, `{SEQ:4}`, `{FILE_NO}`, optional yearly reset, numbers never reused).
- **Always editable after issue, with history.** Each post-issue edit makes a numbered revision shown on the printed copy. **Void only**, with a reason (no credit notes for now). Client and file header values are **frozen on issue**; a revision may refresh them after a preview of the differences.
- **Due date and payment terms** live on the invoice. Paid or partial status comes only from finances.
- **Output:** English-only PDF from a light JS PDF library behind a renderer interface (no headless browser); the print view renders from the same computed invoice. Email later.
- **Permissions** are atomic and in their own catalog group; adding them bumps `PERMISSION_CATALOG_VERSION`. Per-invoice changes are split by kind: `office.invoice.{general|file|order}.{create,update,issue,revise.values,revise.structure,void}`, plus `office.invoice.read/export`, `office.invoice.rows.{reserved,custom,arrange}`, `office.invoice.structure.{formulas,sections,columns}` and `office.invoice_template.{read,create,archive,publish,numbering,layout,rows,reserved_items,header_fields}`.
- **Publishing** (2026-12-21): a template has one autosaved working draft. An explicit **Publish** (its own permission, `office.invoice_template.publish`) validates it and freezes the next version. New invoices use the latest published version.
- **Per-invoice changes** (2026-12-21): values, reserved rows, one-off rows, arranging, formulas, sections and columns are all in Phase 1.
- **Header** (2026-12-21): the configurable header table on each template is the invoice header. No separate letterhead, logo or office profile. A cell can hold fixed text, so an office can put its address or bank details there.
- **PDF and Bangla** (2026-12-21): the PDF is English-only. Characters the font does not cover print as `?`, with a warning naming the fields. Issuing is never blocked for this.
- **Module dependencies** (2026-12-21): `invoices` depends on nothing (not on `orders` or `clients`, since an invoice may be free-standing); `invoice_templates` depends on `office_config` and `invoices`.
- **Expense sheets** come later as another document type on the same template engine.

#### Currency, estimates and number series (2026-12-22, Qrew #181)

- **Currency per template.** A template has one currency (the office currency by default) and its invoices take it. It can change only while the template has no invoices. One currency per invoice still holds.
- **The exchange rate** on an invoice is **office currency per 1 unit of the invoice currency** (BDT per 1 USD). `EXP_<TOKEN>` totals are recorded in the office currency, so in an invoice of another currency they are **divided** by the rate and rounded half up to that currency's minor unit, before the formulas read them. Without a rate the invoice does not compute (`EXCHANGE_RATE_MISSING`). The formula engine is unchanged.
- **Amounts in the office currency name no currency.** Ledger entries, payments and templates store none for it, and an invoice is flagged `in_office_currency`, so a relabel (ADR-0011 §7) moves them and leaves other currencies alone.
- **Bill or estimate.** A template is one or the other, chosen for `general` and `file` alike. An estimate is drafted, numbered, issued, revised, voided and printed the same way and **never posts to the ledger**. There is no link or conversion between the two. Each kind and type has its own default template.
- **Number series.** An office names series (prefix, reset never / yearly / monthly, next number). A template takes its issued numbers from one series, keeping its own format, or counts on its own. A number's year and month are the office date of the issue, so a backdated invoice counts in its own period.
- **Typed numbers.** With `office.invoice.number.type`, an issue may carry a typed number. No counter moves, the counter steps over it later, and only a number another invoice has is refused. The audit log records it.

### 3. Finances

- A **client ledger** (running balance) and optional matching of payments to invoices; partial payments.
- Balances, payments and credit are kept **per client and currency**. A payment never settles another currency.
- Advances and overpayments are held as **client credit** (the balance may be negative) and applied later.
- Dues per client and per file with basic aging. Ledger and payments come before invoices get payment status; matching comes after Phase 1.

### 4. Wallets and expenses

- Requisition flow **pending → approved / rejected → disbursed**; approve and disburse are separate, audited permissions. The design leaves room for a configurable approval chain (steps, amount thresholds), which is not built now.
- **Every expense is paid from a wallet** (it debits it); office costs go through an owner or accountant wallet. Expenses may link to a file and client.
- Expense categories carry a **token** (`EXP_<TOKEN>`) so file-bound templates can bill category totals in formulas.
- **Settlement entries:** `return` (staff gives cash back) and `reimbursement` (office pays staff who overspent). Manual adjustment only for corrections, with a reason. Wallets may go negative.

### 5. Files

Stages are configured per office: stages, allowed transitions, per-stage required fields and stage history (who, when, field values); lifecycle open / completed / cancelled / archived.

### 6. The shared formula engine (`packages/formula`, `@qrew/formula`)

One pure TypeScript package that the server (authoritative) and wiring (live previews) both run, so editor totals equal what the API stores. Wiring copies it verbatim and hash-locks it, like the contracts.

- **Purity:** no I/O, no Node or DOM APIs, no Drizzle or Hono, no workspace dependencies. Enforced by `pnpm lint:arch` (Boundary Rule 2b). The only runtime dependency is `decimal.js`.
- **Exact decimals:** `decimal.js` through a private cloned constructor (`ROUND_HALF_UP`, 50 significant digits). No floating point. Values enter and leave as decimal strings.
- **Rounding:** half-up to the currency's minor unit **on each line total** (`minorDigits` on the node; ties round away from zero). Intermediate steps stay exact, and dependents read the rounded line.
- **One currency per invoice.** A second-currency column is a formula using an exchange-rate invoice field.
- **DAG of named tokens:** rows, columns, section totals, constants, header fields and invoice fields. Cycles (with the path), unknown tokens and type errors are typed error codes; evaluation runs in topological order, iteratively.
- **A removed row counts as zero (2026-12-24):** a formula naming a row of the invoice's template version that is not on the invoice reads `0` and returns a warning that names the line, on preview, issue and revision. It never blocks. An id the template never had is still an error, and a template cannot name a reserved row until inserted copies remember their source.
- **Blank is not zero in print (2026-12-24):** a row's number that is zero because something it reads in its own row was left empty prints blank; a typed `0` prints `0.00`. Totals are the same either way.
- **Stable ids:** formulas store token ids (`{{$tok:<id>}}`), never display names, so renaming or reordering never breaks a formula (the v1 `{{$tok:UUID}}` idea, Qrew1 ADR-0015 §2.2).
- **Reserved `expense category` token** `EXP_<TOKEN>`, resolved through an injected resolver, so the file kind can add it without changing the engine. Without a resolver evaluation fails with `EXPENSE_RESOLVER_MISSING`.
- **Language:** `+ - * /`, parentheses, `SUM`, `MIN`, `MAX`, `ROUND`, `IF` with `< <= > >= == !=`. Nothing that loops or reaches the outside world; formula length and nesting depth are capped. Division by zero is a typed error.

### 7. Phasing

Phase 0 runs in parallel, one worktree each, no dependencies between issues: #101 formula engine + this ADR, #102 numbering, #103 Files backend, #104 Wallets + Expenses, #105 Finances part 1. Phase 1 is the invoice engine and general kind. Phase 2 is the file kind, finances part 2 (matching, dues, aging) and the order kind.

## Alternatives Considered

### Floating-point or integer-minor-unit arithmetic
- **Pros:** No dependency.
- **Cons:** Floats give `0.1 + 0.2 ≠ 0.3`; integer minor units cannot hold exchange rates or percentages exactly without a second scale.
- **Why rejected:** Money needs exact decimals with rounding only at the line.

### Evaluate formulas on the server only
- **Pros:** One implementation.
- **Cons:** The invoice editor could not preview totals, or would need a round trip per keystroke.
- **Why rejected:** One shared pure package gives live previews that match stored totals.

### Store display names in formulas
- **Pros:** Human-readable source.
- **Cons:** Renaming or reordering a row breaks every formula that uses it.
- **Why rejected:** Stable ids are resolved to names in the studio only.

### A general expression library (`mathjs`, `expr-eval`)
- **Pros:** Less parser code.
- **Cons:** Large surface (units, user functions, sometimes `eval`-like paths) and floating point by default.
- **Why rejected:** The language must be tiny, total (cannot loop) and exact.

## Consequences

- **Positive:** Server and wiring cannot disagree on totals; formulas survive renames; the file kind can add expense tokens without an engine change.
- **Negative / Trade-offs:** One extra dependency (`decimal.js`) and one package that wiring must re-copy on every change; `ROUND_HALF_UP` rounds negative ties away from zero.
- **Verification:** `packages/formula/src/engine.test.ts` (happy, edge and error sections) and `pnpm lint:arch` for the import boundary.
