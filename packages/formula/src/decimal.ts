import Decimal from 'decimal.js';

/**
 * The only Decimal constructor the engine uses. A clone keeps these settings private, so
 * nothing else in the process can change them. Division keeps 50 significant digits (so
 * `1/3*3` is not rounded early) and ties round half-up, away from zero.
 */
export const D = Decimal.clone({
  precision: 50,
  rounding: Decimal.ROUND_HALF_UP,
  toExpNeg: -1_000_000,
  toExpPos: 1_000_000,
});

export type Dec = InstanceType<typeof D>;

/** A plain decimal; `.5` and `12.` count too. */
const DECIMAL_LITERAL = /^-?(\d+(\.\d*)?|\.\d+)$/;

export function isDecimalLiteral(value: string): boolean {
  return DECIMAL_LITERAL.test(value);
}

/** `.5` as `0.5` and `12.` as `12`; every other digit stays as typed. */
export function plainDecimal(value: string): string {
  return value.replace(/^(-?)\./, (_, sign: string) => `${sign}0.`).replace(/\.$/, '');
}

/** Canonical string for a decimal: no exponent, no `-0`. */
export function formatDecimal(value: Dec, minorDigits?: number): string {
  if (minorDigits === undefined) {
    return value.isZero() ? '0' : value.toFixed();
  }
  const rounded = value.toDecimalPlaces(minorDigits, D.ROUND_HALF_UP);
  return rounded.isZero() ? D(0).toFixed(minorDigits) : rounded.toFixed(minorDigits);
}
