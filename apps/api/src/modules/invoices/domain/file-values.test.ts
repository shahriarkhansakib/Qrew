import { describe, expect, it } from 'vitest';
import { blankInvoiceDocument } from './documents.js';
import { isNumericValue, minorToDecimal, referencedTokens, usesFileValues } from './file-values.js';

const reservedRow = (formula: string) => {
  const document = blankInvoiceDocument();
  document.reservedRows.push({
    id: 'reserved',
    origin: 'reserved',
    locked: false,
    cells: {},
    formula,
  });
  return document;
};

describe('file values', () => {
  describe('happy path', () => {
    it('writes minor units with the decimals of the currency', () => {
      expect(minorToDecimal(123_456, 'BDT')).toBe('1234.56');
      expect(minorToDecimal(5, 'BDT')).toBe('0.05');
      expect(minorToDecimal(0, 'BDT')).toBe('0.00');
    });
  });

  describe('edge cases', () => {
    it('handles currencies with no or three decimals', () => {
      expect(minorToDecimal(1_500, 'JPY')).toBe('1500');
      expect(minorToDecimal(1_500, 'KWD')).toBe('1.500');
    });

    it('sees an expense token of a reserved row, which is not computed', () => {
      const document = reservedRow('{{$tok:EXP_TAX}}');
      expect(usesFileValues(document)).toBe(true);
      expect(referencedTokens(document).has('EXP_TAX')).toBe(false);
    });
  });

  describe('error cases', () => {
    it('takes only plain decimals as numbers', () => {
      expect(isNumericValue(' -12.5 ')).toBe(true);
      for (const value of ['', 'Yes', '1,000', '1e21', '12%']) {
        expect(isNumericValue(value), value).toBe(false);
      }
    });
  });
});
