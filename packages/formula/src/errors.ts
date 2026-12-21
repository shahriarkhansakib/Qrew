/** Stable, machine-readable error codes. The API maps these; never match on `message`. */
export const FORMULA_ERROR_CODES = [
  'SYNTAX_ERROR',
  'FORMULA_TOO_LONG',
  'FORMULA_TOO_DEEP',
  'UNKNOWN_FUNCTION',
  'WRONG_ARITY',
  'TYPE_MISMATCH',
  'INVALID_NUMBER',
  'INVALID_ARGUMENT',
  'INVALID_NODE',
  'DUPLICATE_TOKEN',
  'RESERVED_TOKEN_ID',
  'UNKNOWN_TOKEN',
  'CYCLE',
  'MISSING_VALUE',
  'DIVISION_BY_ZERO',
  'EXPENSE_RESOLVER_MISSING',
  'EXPENSE_TOKEN_UNRESOLVED',
  'EXPENSE_TOKEN_NOT_ALLOWED',
  'UNKNOWN_NAME',
  'AMBIGUOUS_NAME',
] as const;

export type FormulaErrorCode = (typeof FORMULA_ERROR_CODES)[number];

export interface FormulaError {
  code: FormulaErrorCode;
  message: string;
  /** The graph node being validated or evaluated when the error happened. */
  nodeId?: string;
  /** The token the error is about (unknown token, unresolved expense token). */
  tokenId?: string;
  /** For `CYCLE`: node ids in order, first id repeated at the end. */
  path?: string[];
  /** Character offset in the formula source (syntax errors). */
  position?: number;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: FormulaError };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function fail<T = never>(error: FormulaError): Result<T> {
  return { ok: false, error };
}
