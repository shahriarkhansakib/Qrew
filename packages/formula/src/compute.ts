import { type BuiltDocument, buildGraph, headerValue, own } from './build';
import { findCycles } from './cycles';
import { D, type Dec } from './decimal';
import {
  type ComputedDocument,
  type DocumentError,
  type DocumentLocation,
  EXCHANGE_RATE_TOKEN,
  type InvoiceDocument,
  type InvoiceFields,
  type InvoiceKind,
  type TokenId,
} from './document';
import type { FormulaError } from './errors';
import { evaluate } from './evaluate';

export interface ComputeOptions {
  /** Typed values of `input` header cells and resolved values of `client` cells, by cell id. */
  headerValues?: Readonly<Record<TokenId, string>>;
  invoiceFields?: InvoiceFields;
  /** The currency's minor unit. */
  minorDigits: number;
  resolveExpenseCategory?: (tokenId: string) => string | undefined;
}

export type ComputeResult =
  | { ok: true; value: ComputedDocument }
  | { ok: false; error: DocumentError };

/** The document ids a cycle runs through, without internal nodes and repeats. */
function cycleError(built: BuiltDocument, nodePath: readonly string[]): DocumentError {
  const steps = nodePath.flatMap((id) => {
    const entry = built.info.get(id);
    return entry?.docId ? [{ docId: entry.docId, location: entry.location }] : [];
  });
  const path = steps.map((s) => s.docId).filter((id, i, all) => id !== all[i - 1]);
  if (path.length === 1 || path[0] !== path[path.length - 1]) path.push(path[0] as string);
  return {
    code: 'CYCLE',
    message: `Circular reference: ${path.join(' -> ')}`,
    nodeId: path[0],
    path,
    location: withoutStandIn(steps[0]?.location ?? { kind: 'document' }),
  };
}

/** The blank row validation adds has no id of its own, so its cells are just their column. */
function withoutStandIn(location: DocumentLocation): DocumentLocation {
  return location.kind === 'cell' && location.rowId === ''
    ? { kind: 'column', columnId: location.columnId }
    : location;
}

/** Puts an error from `evaluate`, which speaks in node ids, back in document terms. */
function toDocumentError(built: BuiltDocument, error: FormulaError): DocumentError {
  if (error.path) return cycleError(built, error.path);
  const entry = error.nodeId ? built.info.get(error.nodeId) : undefined;
  return {
    ...error,
    nodeId: entry?.docId ?? undefined,
    message: error.message.replace(/'(n\d+)'/g, (match, id: string) => {
      const docId = built.info.get(id)?.docId;
      return docId ? `'${docId}'` : match;
    }),
    location: entry?.location ?? { kind: 'document' },
  };
}

/** Computes every number of an invoice. Returns the first problem as a typed error. */
export function computeDocument(document: InvoiceDocument, options: ComputeOptions): ComputeResult {
  const built = buildGraph(document, options);
  const first = built.errors[0];
  if (first) return { ok: false, error: first };

  const result = evaluate(built.nodes, {
    resolveExpenseCategory: options.resolveExpenseCategory,
  });
  if (!result.ok) return { ok: false, error: toDocumentError(built, result.error) };
  const values = result.value;
  const value = (nodeId: string) => values[nodeId] as string;

  const { minorDigits } = options;
  const total = value(built.grandTotal);
  const totalMinor = new D(total).times((new D(10) as Dec).pow(minorDigits)).toNumber();
  if (!Number.isSafeInteger(totalMinor)) {
    return {
      ok: false,
      error: {
        code: 'INVALID_NUMBER',
        message: `The grand total ${total} is too large`,
        nodeId: document.grandTotal.id,
        location: { kind: 'grandTotal' },
      },
    };
  }

  let serial = 0;
  const sections = built.sections.map(({ section, rows, base, charges, subtotal }) => ({
    id: section.id,
    title: section.title,
    rows: rows.map(({ row, cells }) => {
      serial++;
      return {
        id: row.id,
        origin: row.origin,
        locked: row.locked,
        cells: Object.fromEntries(
          document.columns.map((column) => {
            if (column.type === 'serial') return [column.id, String(serial)];
            const raw = own(row.cells, column.id) ?? '';
            const node = cells.get(column.id);
            if (node === undefined) return [column.id, raw];
            const blank = raw.trim() === '' && column.formula === null && column.role !== 'amount';
            return [column.id, blank ? '' : value(node)];
          }),
        ),
      };
    }),
    charges: section.charges.map((charge, i) => ({
      id: charge.id,
      label: charge.label,
      amount: value(charges[i] as string),
    })),
    base: value(base),
    subtotal: { label: section.subtotal.label, amount: value(subtotal) },
  }));

  return {
    ok: true,
    value: {
      minorDigits,
      header: {
        cols: document.header.cols,
        rows: document.header.rows,
        cells: document.header.cells.map((cell) => ({
          id: cell.id,
          row: cell.row,
          col: cell.col,
          rowspan: cell.rowspan,
          colspan: cell.colspan,
          label: cell.label,
          value: headerValue(cell, options.headerValues, options.invoiceFields),
        })),
      },
      columns: document.columns.map(({ id, label, type, role, align, width, totaled }) => ({
        id,
        label,
        type,
        role,
        align,
        width,
        totaled,
      })),
      sections,
      columnTotals: Object.fromEntries(
        [...built.columnTotals].map(([columnId, node]) => [columnId, value(node)]),
      ),
      grandTotal: { label: document.grandTotal.label, amount: total },
      totalMinor,
    },
  };
}

/** Identifies a cycle node; the rows of one column formula count as the same place. */
function place(location: DocumentLocation): string {
  if (location.kind === 'cell') return `column:${location.columnId}`;
  return JSON.stringify(location);
}

/**
 * Every formula problem of a template document, each with its location. Runtime problems such as
 * division by zero depend on the values, so only `computeDocument` finds those.
 */
export function validateDocument(
  document: InvoiceDocument,
  { kind }: { kind: InvoiceKind },
): DocumentError[] {
  // The currency does not affect which formulas are valid.
  const built = buildGraph(document, { minorDigits: 2, validate: { kind } });
  const deps = new Map([...built.info].map(([id, entry]) => [id, entry.deps]));
  const seen = new Set<string>();
  const cycles: DocumentError[] = [];
  for (const nodePath of findCycles(deps)) {
    const places = nodePath.flatMap((id) => {
      const entry = built.info.get(id);
      return entry?.docId && entry.docId !== EXCHANGE_RATE_TOKEN ? [place(entry.location)] : [];
    });
    const key = [...new Set(places)].sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    cycles.push(cycleError(built, nodePath));
  }
  return [...built.errors, ...cycles];
}
