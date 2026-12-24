/**
 * Turns an invoice document into the token graph `evaluate` runs. Every node gets a short
 * internal id (`n0`, `n1`, ...): expanding a column formula per row therefore never pushes a
 * formula past `MAX_FORMULA_LENGTH`, and errors are mapped back to document ids.
 */
import type { Expr } from './ast';
import { isDecimalLiteral } from './decimal';
import {
  type Column,
  type DocumentError,
  type DocumentLocation,
  type DocumentWarning,
  EXCHANGE_RATE_TOKEN,
  type HeaderCell,
  type InvoiceDocument,
  type InvoiceFields,
  type InvoiceKind,
  type Row,
  type Section,
  type TokenId,
} from './document';
import type { FormulaError, Result } from './errors';
import { isExpenseTokenId, type TokenKind, type TokenNode } from './graph';
import { collectTokenIds, parseFormula } from './parser';

/** Refs per `SUM`, so an automatic sum stays far below `MAX_FORMULA_LENGTH`. */
const SUM_CHUNK = 100;
const TOKEN_REF = /\{\{\$tok:([A-Za-z0-9_-]+)\}\}/g;
const ref = (nodeId: string) => `{{$tok:${nodeId}}}`;

export interface NodeInfo {
  location: DocumentLocation;
  /** The document id the node stands for; `null` for internal nodes such as partial sums. */
  docId: TokenId | null;
  deps: string[];
}

export interface BuildOptions {
  minorDigits: number;
  headerValues?: Readonly<Record<string, string>>;
  invoiceFields?: InvoiceFields;
  /**
   * Rows of the template that may be missing from this document, id to label. A formula that names
   * a missing one reads `0` and gives a warning; any other unknown id is an error.
   */
  templateRows?: Readonly<Record<TokenId, string>>;
  /**
   * Set when validating a template: the kind decides whether expense tokens are allowed, empty
   * sections get a stand-in row and the exchange rate need not be known.
   */
  validate?: { kind: InvoiceKind };
}

export interface BuiltRow {
  row: Row;
  /** Node id per number column. */
  cells: Map<TokenId, string>;
}

export interface BuiltDocument {
  nodes: TokenNode[];
  info: Map<string, NodeInfo>;
  errors: DocumentError[];
  warnings: DocumentWarning[];
  sections: {
    section: Section;
    rows: BuiltRow[];
    base: string;
    charges: string[];
    subtotal: string;
  }[];
  columnTotals: Map<TokenId, string>;
  grandTotal: string;
}

/** Own properties only, so an id such as `constructor` never reads from the prototype. */
export function own<T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

export function headerValue(
  cell: HeaderCell,
  headerValues: Readonly<Record<string, string>> | undefined,
  invoiceFields: InvoiceFields | undefined,
): string {
  const { source } = cell;
  switch (source.kind) {
    case 'empty':
      return '';
    case 'text':
      return source.text;
    case 'input':
      return own(headerValues, cell.id) ?? source.defaultValue;
    case 'client':
      return own(headerValues, cell.id) ?? '';
    case 'invoice':
      return invoiceFields?.[source.field] ?? '';
  }
}

function isNumericHeader(cell: HeaderCell): boolean {
  return cell.source.kind === 'input' && cell.source.type === 'number';
}

/** What a document id means inside a formula. */
type Token = { node: string } | { notNumeric: string };

export function buildGraph(document: InvoiceDocument, options: BuildOptions): BuiltDocument {
  const { minorDigits, validate } = options;
  const nodes: TokenNode[] = [];
  const info = new Map<string, NodeInfo>();
  const errors: DocumentError[] = [];
  const warnings = new Map<string, DocumentWarning>();
  const seenErrors = new Set<string>();
  const tokens = new Map<TokenId, Token>();
  const parsed = new Map<string, Result<Expr>>();
  let nextId = 0;

  const report = (error: FormulaError, location: DocumentLocation) => {
    const key = JSON.stringify([error.code, location, error.tokenId]);
    if (seenErrors.has(key)) return;
    seenErrors.add(key);
    errors.push({ ...error, location });
  };

  const newId = () => `n${nextId++}`;

  const define = (id: TokenId, token: Token, location: DocumentLocation) => {
    if (tokens.has(id)) {
      report(
        { code: 'DUPLICATE_TOKEN', message: `Id '${id}' is used more than once`, nodeId: id },
        location,
      );
      return;
    }
    tokens.set(id, token);
  };

  const add = (
    id: string,
    kind: TokenKind,
    body: { formula: string; deps: string[] } | { value: string },
    location: DocumentLocation,
    docId: TokenId | null,
    digits?: number,
  ) => {
    nodes.push({
      id,
      kind,
      ...('formula' in body ? { formula: body.formula } : { value: body.value }),
      ...(digits === undefined ? {} : { minorDigits: digits }),
    });
    info.set(id, { location, docId, deps: 'formula' in body ? body.deps : [] });
  };

  /** A typed value: blank is `0`, anything else must be a decimal number. */
  const literal = (raw: string, location: DocumentLocation, id: TokenId): string => {
    const value = raw.trim();
    if (value === '') return '0';
    if (isDecimalLiteral(value)) return value;
    report({ code: 'INVALID_NUMBER', message: `'${raw}' is not a number`, nodeId: id }, location);
    return '0';
  };

  /** Adds a node that sums `parts`, in chunks when there are many. */
  const addSum = (
    id: string,
    kind: TokenKind,
    parts: string[],
    location: DocumentLocation,
    docId: TokenId | null,
    digits?: number,
  ) => {
    let level = parts;
    while (level.length > SUM_CHUNK) {
      const next: string[] = [];
      for (let i = 0; i < level.length; i += SUM_CHUNK) {
        const chunk = level.slice(i, i + SUM_CHUNK);
        const partial = newId();
        add(partial, kind, { formula: `SUM(${chunk.map(ref)})`, deps: chunk }, location, null);
        next.push(partial);
      }
      level = next;
    }
    const body =
      level.length === 0 ? { value: '0' } : { formula: `SUM(${level.map(ref)})`, deps: level };
    add(id, kind, body, location, docId, digits);
  };

  // The exchange rate is one leaf shared by the reserved token and any header cell bound to it.
  const rate = (options.invoiceFields?.exchange_rate ?? '').trim();
  const rateNode = newId();
  const rateTokens = new Set<TokenId>([EXCHANGE_RATE_TOKEN]);
  add(
    rateNode,
    'invoice_field',
    { value: isDecimalLiteral(rate) ? rate : '1' },
    { kind: 'document' },
    EXCHANGE_RATE_TOKEN,
  );
  define(EXCHANGE_RATE_TOKEN, { node: rateNode }, { kind: 'document' });

  const amounts = document.columns.filter((c) => c.role === 'amount' && c.type === 'number');
  const amount = amounts[0];
  if (amounts.length !== 1) {
    report(
      { code: 'INVALID_NODE', message: 'A document needs exactly one number column as amount' },
      { kind: 'document' },
    );
  }
  const numberColumns = document.columns.filter((c) => c.type === 'number');
  const columns = new Map<TokenId, Column>(document.columns.map((c) => [c.id, c]));

  for (const column of document.columns) {
    define(
      column.id,
      { notNumeric: 'a column can only be used in a row or column formula' },
      { kind: 'column', columnId: column.id },
    );
  }

  for (const cell of document.header.cells) {
    const location: DocumentLocation = { kind: 'header', cellId: cell.id };
    if (isNumericHeader(cell)) {
      const id = newId();
      const raw = headerValue(cell, options.headerValues, options.invoiceFields);
      add(id, 'header_field', { value: literal(raw, location, cell.id) }, location, cell.id);
      define(cell.id, { node: id }, location);
    } else if (cell.source.kind === 'invoice' && cell.source.field === 'exchange_rate') {
      rateTokens.add(cell.id);
      define(cell.id, { node: rateNode }, location);
    } else {
      define(cell.id, { notNumeric: 'this header cell is not a number' }, location);
    }
  }

  for (const constant of document.constants) {
    const location: DocumentLocation = { kind: 'constant', constantId: constant.id };
    const id = newId();
    const value = literal(constant.value, location, constant.id);
    add(id, 'constant', { value }, location, constant.id);
    define(constant.id, { node: id }, location);
  }

  /** Allocates a node per number column; the amount cell is the row's token. */
  const planRow = (row: Row): BuiltRow => ({
    row,
    cells: new Map(numberColumns.map((c) => [c.id, newId()])),
  });

  // Allocate every referable node first: a formula may point forwards.
  const sections = document.sections.map((section) => {
    const rows = section.rows.map((row) => {
      const built = planRow(row);
      const node = amount && built.cells.get(amount.id);
      if (node) define(row.id, { node }, { kind: 'row', sectionId: section.id, rowId: row.id });
      return built;
    });
    const base = newId();
    define(section.baseId, { node: base }, { kind: 'base', sectionId: section.id });
    const charges = section.charges.map((charge) => {
      const id = newId();
      define(
        charge.id,
        { node: id },
        { kind: 'charge', sectionId: section.id, chargeId: charge.id },
      );
      return id;
    });
    const subtotal = newId();
    define(section.id, { node: subtotal }, { kind: 'subtotal', sectionId: section.id });
    return { section, rows, base, charges, subtotal };
  });
  const grandTotal = newId();
  define(document.grandTotal.id, { node: grandTotal }, { kind: 'grandTotal' });

  /** The zero that a formula reads for a template row that is not here. */
  let zero: string | undefined;
  const readMissingRow = (id: TokenId, label: string, location: DocumentLocation): string => {
    const name = label.trim() === '' ? 'A line of the template' : `'${label.trim()}'`;
    warnings.set(JSON.stringify([location, id]), {
      code: 'ROW_NOT_ON_INVOICE',
      message: `${name} is not on this invoice, so it counts as 0`,
      tokenId: id,
      location,
    });
    if (zero === undefined) {
      zero = newId();
      add(zero, 'constant', { value: '0' }, { kind: 'document' }, null);
    }
    return zero;
  };

  /**
   * Checks a formula and rewrites its token refs to node ids. `rowCells` is set for row and
   * column formulas. On any problem it reports and returns a zero leaf.
   */
  const translate = (
    source: string,
    location: DocumentLocation,
    rowCells: Map<TokenId, string> | null,
  ): { formula: string; deps: string[] } | { value: string } => {
    let result = parsed.get(source);
    if (!result) {
      result = parseFormula(source);
      parsed.set(source, result);
    }
    if (!result.ok) {
      report(result.error, location);
      return { value: '0' };
    }
    const targets = new Map<TokenId, string>();
    let broken = false;
    const reject = (error: FormulaError) => {
      broken = true;
      report(error, location);
    };
    for (const tokenId of collectTokenIds(result.value)) {
      if (isExpenseTokenId(tokenId)) {
        if (validate?.kind === 'general') {
          reject({
            code: 'EXPENSE_TOKEN_NOT_ALLOWED',
            message: `Expense token '${tokenId}' is not allowed on a general invoice`,
            tokenId,
          });
        }
        targets.set(tokenId, tokenId);
        continue;
      }
      const cell = rowCells?.get(tokenId);
      if (cell) {
        targets.set(tokenId, cell);
        continue;
      }
      const column = rowCells ? columns.get(tokenId) : undefined;
      const token: Token | undefined = column
        ? { notNumeric: `column '${column.label}' is not a number column` }
        : tokens.get(tokenId);
      const missing = token ? undefined : own(options.templateRows, tokenId);
      if (missing !== undefined) {
        targets.set(tokenId, readMissingRow(tokenId, missing, location));
        continue;
      }
      if (!token) {
        reject({ code: 'UNKNOWN_TOKEN', message: `Unknown token '${tokenId}'`, tokenId });
        continue;
      }
      if ('notNumeric' in token) {
        reject({
          code: 'TYPE_MISMATCH',
          message: `Cannot use '${tokenId}': ${token.notNumeric}`,
          tokenId,
        });
        continue;
      }
      if (rateTokens.has(tokenId) && !validate && !isDecimalLiteral(rate)) {
        reject(
          rate === ''
            ? { code: 'MISSING_VALUE', message: 'The exchange rate is not set', tokenId }
            : { code: 'INVALID_NUMBER', message: `'${rate}' is not a number`, tokenId },
        );
        continue;
      }
      targets.set(tokenId, token.node);
    }
    if (broken) return { value: '0' };
    return {
      formula: source.replace(TOKEN_REF, (_, id: string) => ref(targets.get(id) ?? id)),
      deps: [...targets].filter(([id]) => !isExpenseTokenId(id)).map(([, node]) => node),
    };
  };

  const digitsOf = (column: Column): number | undefined =>
    column === amount ? minorDigits : (column.decimals ?? undefined);

  const addRow = ({ row, cells }: BuiltRow, sectionId: TokenId | null) => {
    for (const column of numberColumns) {
      const id = cells.get(column.id) as string;
      const isAmount = column === amount;
      const digits = digitsOf(column);
      const docId = isAmount ? row.id : column.id;
      const cell: DocumentLocation = {
        kind: 'cell',
        sectionId,
        rowId: row.id,
        columnId: column.id,
      };
      if (isAmount && row.formula !== null) {
        const location: DocumentLocation = { kind: 'row', sectionId, rowId: row.id };
        add(id, 'row', translate(row.formula, location, cells), location, docId, digits);
      } else if (column.formula !== null) {
        const source: DocumentLocation = { kind: 'column', columnId: column.id };
        add(id, 'column', translate(column.formula, source, cells), cell, docId, digits);
      } else {
        const value = literal(own(row.cells, column.id) ?? '', cell, row.id);
        add(id, 'column', { value }, cell, docId, digits);
      }
    }
  };

  /** A blank row, so column formulas are checked even where a template has no rows yet. */
  const standIn = (): BuiltRow =>
    planRow({ id: '', origin: 'template', locked: false, cells: {}, formula: null });

  for (const built of sections) {
    const { section } = built;
    const rows = validate && built.rows.length === 0 ? [standIn()] : built.rows;
    for (const row of rows) addRow(row, section.id);
    const amountCells = amount ? rows.map((r) => r.cells.get(amount.id) as string) : [];
    addSum(
      built.base,
      'section',
      amountCells,
      { kind: 'base', sectionId: section.id },
      section.baseId,
      minorDigits,
    );
    section.charges.forEach((charge, i) => {
      const location: DocumentLocation = {
        kind: 'charge',
        sectionId: section.id,
        chargeId: charge.id,
      };
      const id = built.charges[i] as string;
      const body = translate(charge.formula, location, null);
      add(id, 'section', body, location, charge.id, minorDigits);
    });
    const location: DocumentLocation = { kind: 'subtotal', sectionId: section.id };
    if (section.subtotal.formula === null) {
      const parts = [built.base, ...built.charges];
      addSum(built.subtotal, 'section', parts, location, section.id, minorDigits);
    } else {
      const body = translate(section.subtotal.formula, location, null);
      add(built.subtotal, 'section', body, location, section.id, minorDigits);
    }
  }

  if (validate) {
    if (sections.length === 0) addRow(standIn(), null);
    for (const row of document.reservedRows) addRow(planRow(row), null);
  }

  const location: DocumentLocation = { kind: 'grandTotal' };
  if (document.grandTotal.formula === null) {
    const parts = sections.map((s) => s.subtotal);
    addSum(grandTotal, 'section', parts, location, document.grandTotal.id, minorDigits);
  } else {
    const body = translate(document.grandTotal.formula, location, null);
    add(grandTotal, 'section', body, location, document.grandTotal.id, minorDigits);
  }

  const columnTotals = new Map<TokenId, string>();
  for (const column of numberColumns) {
    if (!column.totaled) continue;
    const id = newId();
    const parts = sections.flatMap((s) => s.rows.map((r) => r.cells.get(column.id) as string));
    addSum(id, 'column', parts, { kind: 'column', columnId: column.id }, null, digitsOf(column));
    columnTotals.set(column.id, id);
  }

  return {
    nodes,
    info,
    errors,
    warnings: [...warnings.values()],
    sections,
    columnTotals,
    grandTotal,
  };
}
