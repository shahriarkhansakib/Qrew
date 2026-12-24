/**
 * Structural types of an invoice document and its computed form (ADR-0010). The Zod schema in
 * `packages/contracts` is the validator; this package may not import it, so keep them in step.
 */
import type { FormulaError } from './errors';

export type Decimal = string;
/** Stable id (UUIDv7 in stored documents). Never reused for another thing. */
export type TokenId = string;

/**
 * The token a formula uses for the invoice's exchange rate: `{{$tok:exchange_rate}}`. A header
 * cell bound to the exchange rate can be used by its own id as well.
 */
export const EXCHANGE_RATE_TOKEN = 'exchange_rate';

export type InvoiceKind = 'general' | 'file' | 'order';
export type InvoiceField = 'number' | 'issue_date' | 'due_date' | 'payment_terms' | 'exchange_rate';
export type InvoiceFields = Partial<Record<InvoiceField, string>>;

export type HeaderSource =
  | { kind: 'empty' }
  | { kind: 'text'; text: string }
  | { kind: 'input'; type: 'text' | 'number' | 'date'; defaultValue: string }
  | { kind: 'client'; field: string }
  | { kind: 'invoice'; field: InvoiceField };

export interface HeaderCell {
  id: TokenId;
  row: number;
  col: number;
  rowspan: number;
  colspan: number;
  label: string;
  source: HeaderSource;
}

export interface Column {
  id: TokenId;
  label: string;
  type: 'serial' | 'text' | 'number' | 'date' | 'select';
  role: 'description' | 'amount' | null;
  align: 'left' | 'center' | 'right';
  width: number | null;
  options: string[];
  /** Number columns only. A column id in it means this row's cell. */
  formula: string | null;
  totaled: boolean;
  /**
   * Number columns only, 0 to 6: rounds the column's cells and total half-up, so the printed total
   * is the sum of the printed cells. `null` stays exact. Always `null` on the amount column, which
   * follows the currency.
   */
  decimals: number | null;
}

export interface Row {
  id: TokenId;
  origin: 'template' | 'reserved' | 'custom';
  locked: boolean;
  cells: Record<TokenId, string>;
  /** Sets the amount cell; wins over the amount column's formula. */
  formula: string | null;
}

export interface Charge {
  id: TokenId;
  label: string;
  formula: string;
}

export interface Section {
  /** Also the token of the section's subtotal. */
  id: TokenId;
  title: string;
  rows: Row[];
  charges: Charge[];
  /** Token of the sum of the rows, before charges. */
  baseId: TokenId;
  /** `formula: null` means base + charges. */
  subtotal: { label: string; formula: string | null };
}

export interface InvoiceDocument {
  header: { cols: number; rows: number; cells: HeaderCell[] };
  constants: { id: TokenId; label: string; value: Decimal }[];
  columns: Column[];
  sections: Section[];
  /** Catalog a user can insert rows from. Not computed until inserted into a section. */
  reservedRows: Row[];
  /** `formula: null` means the sum of the section subtotals. */
  grandTotal: { id: TokenId; label: string; formula: string | null };
}

export interface ComputedHeaderCell {
  id: TokenId;
  row: number;
  col: number;
  rowspan: number;
  colspan: number;
  label: string;
  value: string;
}

export type ComputedColumn = Pick<
  Column,
  'id' | 'label' | 'type' | 'role' | 'align' | 'width' | 'totaled'
>;

export interface ComputedSection {
  id: TokenId;
  title: string;
  rows: {
    id: TokenId;
    origin: Row['origin'];
    locked: boolean;
    cells: Record<TokenId, string>;
  }[];
  charges: { id: TokenId; label: string; amount: Decimal }[];
  base: Decimal;
  subtotal: { label: string; amount: Decimal };
}

export interface ComputedDocument {
  minorDigits: number;
  header: { cols: number; rows: number; cells: ComputedHeaderCell[] };
  columns: ComputedColumn[];
  sections: ComputedSection[];
  /** Keyed by column id; only totaled number columns. */
  columnTotals: Record<TokenId, Decimal>;
  grandTotal: { label: string; amount: Decimal };
  /** The grand total in the currency's minor unit. */
  totalMinor: number;
}

/** Which part of the document an error belongs to. */
export type DocumentLocation =
  | { kind: 'document' }
  | { kind: 'header'; cellId: TokenId }
  | { kind: 'constant'; constantId: TokenId }
  | { kind: 'column'; columnId: TokenId }
  | { kind: 'row'; sectionId: TokenId | null; rowId: TokenId }
  | { kind: 'cell'; sectionId: TokenId | null; rowId: TokenId; columnId: TokenId }
  | { kind: 'charge'; sectionId: TokenId; chargeId: TokenId }
  | { kind: 'base'; sectionId: TokenId }
  | { kind: 'subtotal'; sectionId: TokenId }
  | { kind: 'grandTotal' };

/** `nodeId`, `tokenId` and `path` hold document ids. `sectionId: null` is a reserved row. */
export interface DocumentError extends FormulaError {
  location: DocumentLocation;
}

/** Something worth telling the user that does not stop the computation. */
export interface DocumentWarning {
  code: 'ROW_NOT_ON_INVOICE';
  message: string;
  /** The row the formula names. */
  tokenId: TokenId;
  /** Where the formula is. */
  location: DocumentLocation;
}
