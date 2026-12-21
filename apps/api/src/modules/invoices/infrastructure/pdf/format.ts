/** String formatting of computed decimals. No number conversion, so no precision is lost. */

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * `1234567.5` to `1,234,567.50` with `minDecimals` 2. Pads, never rounds: the engine already
 * rounded. Anything that is not a plain decimal comes back unchanged.
 */
export function groupDecimal(value: string, minDecimals = 0): string {
  const match = DECIMAL.exec(value);
  if (!match) return value;
  const [, sign, whole = '', fraction = ''] = match;
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, ',');
  const decimals = fraction.padEnd(minDecimals, '0');
  return `${sign}${grouped}${decimals ? `.${decimals}` : ''}`;
}

/** `BDT 12,500.00`. */
export function money(value: string, currency: string, minorDigits: number): string {
  return `${currency} ${groupDecimal(value, minorDigits)}`;
}
