import { z } from 'zod';

/**
 * Circulating ISO 4217 currencies and their minor-unit exponent (how many decimal places one
 * major unit has: USD 2 -> cents, JPY 0, KWD 3). Amounts in the API are always integers in
 * minor units of the plan's currency.
 */
const THREE_DECIMAL = ['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'] as const;

const ZERO_DECIMAL = [
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'ISK',
  'JPY',
  'KMF',
  'KRW',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
] as const;

const TWO_DECIMAL = [
  'AED',
  'AFN',
  'ALL',
  'AMD',
  'AOA',
  'ARS',
  'AUD',
  'AWG',
  'AZN',
  'BAM',
  'BBD',
  'BDT',
  'BGN',
  'BMD',
  'BND',
  'BOB',
  'BRL',
  'BSD',
  'BTN',
  'BWP',
  'BYN',
  'BZD',
  'CAD',
  'CDF',
  'CHF',
  'CNY',
  'COP',
  'CRC',
  'CUP',
  'CVE',
  'CZK',
  'DKK',
  'DOP',
  'DZD',
  'EGP',
  'ERN',
  'ETB',
  'EUR',
  'FJD',
  'FKP',
  'GBP',
  'GEL',
  'GHS',
  'GIP',
  'GMD',
  'GTQ',
  'GYD',
  'HKD',
  'HNL',
  'HTG',
  'HUF',
  'IDR',
  'ILS',
  'INR',
  'IRR',
  'JMD',
  'KES',
  'KGS',
  'KHR',
  'KPW',
  'KYD',
  'KZT',
  'LAK',
  'LBP',
  'LKR',
  'LRD',
  'LSL',
  'MAD',
  'MDL',
  'MGA',
  'MKD',
  'MMK',
  'MNT',
  'MOP',
  'MRU',
  'MUR',
  'MVR',
  'MWK',
  'MXN',
  'MYR',
  'MZN',
  'NAD',
  'NGN',
  'NIO',
  'NOK',
  'NPR',
  'NZD',
  'PAB',
  'PEN',
  'PGK',
  'PHP',
  'PKR',
  'PLN',
  'QAR',
  'RON',
  'RSD',
  'RUB',
  'SAR',
  'SBD',
  'SCR',
  'SDG',
  'SEK',
  'SGD',
  'SHP',
  'SLE',
  'SOS',
  'SRD',
  'SSP',
  'STN',
  'SVC',
  'SYP',
  'SZL',
  'THB',
  'TJS',
  'TMT',
  'TOP',
  'TRY',
  'TTD',
  'TWD',
  'TZS',
  'UAH',
  'USD',
  'UYU',
  'UZS',
  'VED',
  'VES',
  'WST',
  'XCD',
  'XCG',
  'YER',
  'ZAR',
  'ZMW',
  'ZWG',
] as const;

export const CURRENCY_MINOR_UNITS: Readonly<Record<string, number>> = Object.freeze({
  ...Object.fromEntries(TWO_DECIMAL.map((code) => [code, 2])),
  ...Object.fromEntries(ZERO_DECIMAL.map((code) => [code, 0])),
  ...Object.fromEntries(THREE_DECIMAL.map((code) => [code, 3])),
});

export const CURRENCY_CODES: readonly string[] = Object.freeze(
  Object.keys(CURRENCY_MINOR_UNITS).sort(),
);

export function isCurrencyCode(value: string): boolean {
  return Object.hasOwn(CURRENCY_MINOR_UNITS, value);
}

/** An upper-case ISO 4217 code from the circulating currencies table (`BDT`, `USD`). */
export const Iso4217CurrencyCodeSchema = z
  .string()
  .regex(/^[A-Z]{3}$/, 'Expected an upper-case ISO 4217 currency code')
  .refine(isCurrencyCode, 'Unknown ISO 4217 currency code');

export type Iso4217CurrencyCode = z.infer<typeof Iso4217CurrencyCodeSchema>;

/** Largest accepted amount: 10^12 minor units, safely inside Number.MAX_SAFE_INTEGER. */
export const MAX_MINOR_AMOUNT = 1_000_000_000_000;

/** An amount in integer minor units (poisha, cents), never a float. */
export const MinorAmountSchema = z.int().min(0).max(MAX_MINOR_AMOUNT);

/**
 * An office-currency amount in an invoice's currency: `amount / rate`, rounded half up (ties away
 * from zero) to `minorDigits`. `rate` is the office currency per 1 unit of the invoice currency
 * (BDT per 1 USD) and is above 0. Both are plain decimal strings; no floating point is used.
 */
export function convertToInvoiceCurrency(
  amount: string,
  rate: string,
  minorDigits: number,
): string {
  const parse = (text: string) => {
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
    if (!match) throw new Error('Expected a plain decimal number');
    const fraction = match[3] ?? '';
    return {
      negative: match[1] === '-',
      units: BigInt(`${match[2]}${fraction}`),
      scale: fraction.length,
    };
  };
  const dividend = parse(amount);
  const divisor = parse(rate);
  if (divisor.negative || divisor.units === 0n)
    throw new Error('The exchange rate must be above 0');
  const numerator = dividend.units * 10n ** BigInt(divisor.scale + minorDigits);
  const denominator = divisor.units * 10n ** BigInt(dividend.scale);
  const rounded = (numerator * 2n + denominator) / (denominator * 2n);
  const digits = String(rounded).padStart(minorDigits + 1, '0');
  const whole = digits.slice(0, digits.length - minorDigits);
  const fraction = minorDigits === 0 ? '' : `.${digits.slice(-minorDigits)}`;
  return `${dividend.negative && rounded !== 0n ? '-' : ''}${whole}${fraction}`;
}
