/** What a `file` document reads from its file: header cells and `EXP_<TOKEN>` expense totals. */
import { CURRENCY_MINOR_UNITS, DecimalStringSchema, type InvoiceDocument } from '@qrew/contracts';
import { EXCHANGE_RATE_TOKEN } from '@qrew/formula';

/** The live values of the invoice's file. */
export interface InvoiceFile {
  /** The office currency, which `expenses` are in. */
  readonly currency: string;
  readonly number: string;
  readonly title: string;
  readonly stage: string;
  readonly clientName: string | null;
  readonly fields: Readonly<Record<string, unknown>>;
  /** `EXP_<TOKEN>` to a decimal string, for every expense category of the office. */
  readonly expenses: Readonly<Record<string, string>>;
}

const BUILT_IN = ['number', 'title', 'stage', 'client_name'] as const;
type BuiltIn = (typeof BUILT_IN)[number];

export const isBuiltInFileField = (field: string): field is BuiltIn =>
  (BUILT_IN as readonly string[]).includes(field);

export function builtInFileValue(field: BuiltIn, file: InvoiceFile): string {
  if (field === 'client_name') return file.clientName ?? '';
  return file[field];
}

const TOKEN_REF = /\{\{\$tok:([A-Za-z0-9_-]+)\}\}/g;

/** Every formula of the document; reserved rows are not computed, so they are optional. */
function formulasOf(document: InvoiceDocument, reserved: boolean): string[] {
  const rows = [
    ...document.sections.flatMap((section) => section.rows),
    ...(reserved ? document.reservedRows : []),
  ];
  return [
    ...document.columns.map((column) => column.formula),
    ...rows.map((row) => row.formula),
    ...document.sections.flatMap((section) => [
      ...section.charges.map((charge) => charge.formula),
      section.subtotal.formula,
    ]),
    document.grandTotal.formula,
  ].filter((formula): formula is string => formula !== null);
}

/** The token ids the formulas name. */
export function referencedTokens(
  document: InvoiceDocument,
  { reserved = false }: { readonly reserved?: boolean } = {},
): Set<string> {
  return new Set(
    formulasOf(document, reserved).flatMap((formula) =>
      [...formula.matchAll(TOKEN_REF)].map((match) => match[1] as string),
    ),
  );
}

/** Whether a formula names an id the document does not hold, such as a removed row. */
export function namesMissingToken(document: InvoiceDocument): boolean {
  const known = new Set<string>([
    EXCHANGE_RATE_TOKEN,
    document.grandTotal.id,
    ...document.header.cells.map((cell) => cell.id),
    ...document.constants.map((constant) => constant.id),
    ...document.columns.map((column) => column.id),
    ...document.sections.flatMap((section) => [
      section.id,
      section.baseId,
      ...section.rows.map((row) => row.id),
      ...section.charges.map((charge) => charge.id),
    ]),
  ]);
  return [...referencedTokens(document)].some(
    (token) => !token.startsWith('EXP_') && !known.has(token),
  );
}

export const expenseTokens = (tokens: ReadonlySet<string>): string[] =>
  [...tokens].filter((token) => token.startsWith('EXP_'));

export function fileCellFields(document: InvoiceDocument): string[] {
  return document.header.cells.flatMap((cell) =>
    cell.source.kind === 'file' ? [cell.source.field] : [],
  );
}

/** A file header cell or an `EXP_` token: only a `file` document may hold either. */
export function usesFileValues(document: InvoiceDocument): boolean {
  return (
    fileCellFields(document).length > 0 ||
    expenseTokens(referencedTokens(document, { reserved: true })).length > 0
  );
}

/**
 * The engine knows no `file` source, so such a cell is handed to it as an `input` cell: a
 * numeric one when `isNumber` says so, which is what lets a formula read it.
 */
export function toEngineDocument(
  document: InvoiceDocument,
  isNumber: (cellId: string, field: string) => boolean,
) {
  return {
    ...document,
    header: {
      ...document.header,
      cells: document.header.cells.map((cell) => {
        const { source } = cell;
        if (source.kind !== 'file') return { ...cell, source };
        const type = isNumber(cell.id, source.field) ? ('number' as const) : ('text' as const);
        return { ...cell, source: { kind: 'input' as const, type, defaultValue: '' } };
      }),
    },
  };
}

/** For validating formulas with no file at hand: every custom field may turn out to be a number. */
export const toValidationDocument = (document: InvoiceDocument) =>
  toEngineDocument(document, (_cellId, field) => !isBuiltInFileField(field));

export const isNumericValue = (value: string): boolean =>
  DecimalStringSchema.safeParse(value.trim()).success;

/** An integer of minor units as a decimal string, with no floating point on the way. */
export function minorToDecimal(minor: number, currency: string): string {
  const places = CURRENCY_MINOR_UNITS[currency] ?? 2;
  const digits = String(Math.abs(minor)).padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  const fraction = places === 0 ? '' : `.${digits.slice(-places)}`;
  return `${minor < 0 ? '-' : ''}${whole}${fraction}`;
}
