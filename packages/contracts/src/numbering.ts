import { z } from 'zod';

/** Longest number format a config may hold. */
export const MAX_NUMBER_FORMAT_LENGTH = 64;
/** Widest zero-padding `{SEQ:n}` accepts. */
export const MAX_SEQ_PADDING = 12;

export const NUMBER_RESET_PERIODS = ['never', 'yearly', 'monthly'] as const;
export const NumberResetPeriodSchema = z.enum(NUMBER_RESET_PERIODS);
export type NumberResetPeriod = z.infer<typeof NumberResetPeriodSchema>;

/** One piece of a parsed number format. */
export type NumberFormatPart =
  | { readonly kind: 'literal'; readonly text: string }
  | { readonly kind: 'prefix' }
  | { readonly kind: 'year'; readonly digits: 2 | 4 }
  | { readonly kind: 'month' }
  | { readonly kind: 'monthName' }
  | { readonly kind: 'day' }
  | { readonly kind: 'seq'; readonly padding: number }
  | { readonly kind: 'fileNo' };

export type ParsedNumberFormat =
  | { readonly ok: true; readonly parts: readonly NumberFormatPart[] }
  | { readonly ok: false; readonly error: string };

const TOKEN = /^\{([A-Z_]+)(?::(\d+))?\}/;

/**
 * Parse a format such as `INV-{YYYY}-{SEQ:4}`.
 * Tokens: `{PREFIX}`, `{YYYY}`, `{YY}`, `{MM}`, `{MMM}` (`JAN`), `{DD}`, `{SEQ}` / `{SEQ:n}`
 * (exactly one), `{FILE_NO}`.
 * Everything else is literal text; braces are only valid as part of a token.
 */
export function parseNumberFormat(format: string): ParsedNumberFormat {
  if (format.length === 0 || format.length > MAX_NUMBER_FORMAT_LENGTH) {
    return { ok: false, error: `Format must be 1 to ${MAX_NUMBER_FORMAT_LENGTH} characters` };
  }
  const parts: NumberFormatPart[] = [];
  let literal = '';
  let seqCount = 0;
  let i = 0;
  while (i < format.length) {
    const char = format.charAt(i);
    if (char === '}') {
      return { ok: false, error: 'Unmatched "}" in format' };
    }
    if (char !== '{') {
      literal += char;
      i += 1;
      continue;
    }
    const match = TOKEN.exec(format.slice(i));
    if (!match) {
      return { ok: false, error: 'Malformed token in format' };
    }
    const [whole, name, arg] = match as unknown as [string, string, string | undefined];
    let part: NumberFormatPart;
    if (name === 'SEQ') {
      const padding = arg === undefined ? 1 : Number(arg);
      if (padding < 1 || padding > MAX_SEQ_PADDING) {
        return { ok: false, error: `{SEQ:n} needs n between 1 and ${MAX_SEQ_PADDING}` };
      }
      seqCount += 1;
      part = { kind: 'seq', padding };
    } else if (arg !== undefined) {
      return { ok: false, error: `Token {${name}} takes no argument` };
    } else if (name === 'PREFIX') {
      part = { kind: 'prefix' };
    } else if (name === 'YYYY') {
      part = { kind: 'year', digits: 4 };
    } else if (name === 'YY') {
      part = { kind: 'year', digits: 2 };
    } else if (name === 'MM') {
      part = { kind: 'month' };
    } else if (name === 'MMM') {
      part = { kind: 'monthName' };
    } else if (name === 'DD') {
      part = { kind: 'day' };
    } else if (name === 'FILE_NO') {
      part = { kind: 'fileNo' };
    } else {
      return { ok: false, error: `Unknown token {${name}}` };
    }
    if (literal) {
      parts.push({ kind: 'literal', text: literal });
      literal = '';
    }
    parts.push(part);
    i += whole.length;
  }
  if (literal) {
    parts.push({ kind: 'literal', text: literal });
  }
  if (seqCount !== 1) {
    return { ok: false, error: 'Format must contain exactly one {SEQ} token' };
  }
  return { ok: true, parts };
}

export const NumberFormatSchema = z
  .string()
  .max(MAX_NUMBER_FORMAT_LENGTH)
  .superRefine((value, ctx) => {
    const parsed = parseNumberFormat(value);
    if (!parsed.ok) {
      ctx.addIssue({ code: 'custom', message: parsed.error });
    }
  });

/** What `{MMM}` prints, January first. */
export const NUMBER_MONTH_NAMES = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const;

export interface NumberFormatInput {
  readonly seq: number;
  readonly now: Date;
  readonly prefix?: string | undefined;
  readonly fileNo?: string | undefined;
}

/** Whether the format needs the caller to supply `{FILE_NO}`. */
export function numberFormatNeedsFileNo(parts: readonly NumberFormatPart[]): boolean {
  return parts.some((part) => part.kind === 'fileNo');
}

function renderPart(part: NumberFormatPart, input: NumberFormatInput): string {
  const year = String(input.now.getUTCFullYear()).padStart(4, '0');
  switch (part.kind) {
    case 'literal':
      return part.text;
    case 'prefix':
      return input.prefix ?? '';
    case 'year':
      return part.digits === 4 ? year : year.slice(-2);
    case 'month':
      return String(input.now.getUTCMonth() + 1).padStart(2, '0');
    case 'monthName':
      return NUMBER_MONTH_NAMES[input.now.getUTCMonth()] as string;
    case 'day':
      return String(input.now.getUTCDate()).padStart(2, '0');
    case 'seq':
      return String(input.seq).padStart(part.padding, '0');
    case 'fileNo':
      return input.fileNo ?? '';
  }
}

/**
 * Render parsed parts. A `{SEQ:n}` wider than its padding grows; it is never truncated. The date
 * parts are read from `now` as UTC, so the caller passes the office's calendar date at midnight UTC.
 */
export function renderNumber(parts: readonly NumberFormatPart[], input: NumberFormatInput): string {
  let out = '';
  for (const part of parts) {
    out += renderPart(part, input);
  }
  return out;
}

/** Render a number for a format, or throw when the format is invalid. */
export function formatNumber(format: string, input: NumberFormatInput): string {
  const parsed = parseNumberFormat(format);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return renderNumber(parsed.parts, input);
}

/** The counter period a date falls in: `all`, `YYYY` or `YYYY-MM`, read as `renderNumber` does. */
export function numberPeriodKey(resetPeriod: NumberResetPeriod, now: Date): string {
  const year = String(now.getUTCFullYear()).padStart(4, '0');
  if (resetPeriod === 'yearly') {
    return year;
  }
  if (resetPeriod === 'monthly') {
    return `${year}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  return 'all';
}

/**
 * Why a reset period cannot work with a format, or null when it can.
 * A yearly reset needs `{YYYY}` or `{YY}` and a monthly one also `{MM}`, or restarted
 * sequences would repeat the same number.
 */
export function numberResetProblem(
  parts: readonly NumberFormatPart[],
  resetPeriod: NumberResetPeriod,
): string | null {
  const hasYear = parts.some((part) => part.kind === 'year');
  const hasMonth = parts.some((part) => part.kind === 'month' || part.kind === 'monthName');
  if (resetPeriod === 'yearly' && !hasYear) {
    return 'A yearly reset needs {YYYY} or {YY} in the format';
  }
  if (resetPeriod === 'monthly' && !(hasYear && hasMonth)) {
    return 'A monthly reset needs {YYYY} or {YY}, and {MM} or {MMM}, in the format';
  }
  return null;
}
