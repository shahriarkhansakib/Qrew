import { convertToInvoiceCurrency, formatNumber, parseNumberFormat } from '@qrew/contracts';
import { describe, expect, it } from 'vitest';
import { type NumberedTemplate, numberingsConflict } from './number-overlap.js';

const template = (
  code: string,
  format: string,
  series?: NumberedTemplate['series'],
): NumberedTemplate => ({
  code,
  numbering: {
    draft: { format: 'D-{PREFIX}-{SEQ}', resetPeriod: 'never' },
    issued: { format, resetPeriod: 'never' },
  },
  series,
});

const office = { id: 'office', prefix: 'Q' };

describe('invoice currency conversion', () => {
  describe('happy paths', () => {
    it('divides by the office currency per 1 unit of the invoice currency', () => {
      expect(convertToInvoiceCurrency('12200.00', '122', 2)).toBe('100.00');
      expect(convertToInvoiceCurrency('100', '0.5', 2)).toBe('200.00');
    });
  });

  describe('edge cases', () => {
    it('rounds half up to the invoice currency, away from zero', () => {
      expect(convertToInvoiceCurrency('0.01', '2', 2)).toBe('0.01');
      expect(convertToInvoiceCurrency('-0.01', '2', 2)).toBe('-0.01');
      expect(convertToInvoiceCurrency('100', '3', 2)).toBe('33.33');
      expect(convertToInvoiceCurrency('1000', '3', 0)).toBe('333');
    });
  });

  describe('errors', () => {
    it('refuses a rate of zero or below', () => {
      for (const rate of ['0', '-1']) {
        expect(() => convertToInvoiceCurrency('1', rate, 2)).toThrow('above 0');
      }
    });
  });
});

describe('month name and day in a number format', () => {
  describe('happy paths', () => {
    it('prints JAN and a two-digit day', () => {
      const now = new Date('2026-01-05T00:00:00Z');
      expect(formatNumber('{DD}{MMM}{YY}-{SEQ}', { seq: 3, now })).toBe('05JAN26-3');
    });
  });

  describe('errors', () => {
    it('takes no argument', () => {
      expect(parseNumberFormat('{MMM:3}-{SEQ}').ok).toBe(false);
      expect(parseNumberFormat('{DD:2}-{SEQ}').ok).toBe(false);
    });
  });
});

describe('numbers of templates on a series', () => {
  describe('happy paths', () => {
    it('lets templates on one series print the same format', () => {
      const a = template('A', '{PREFIX}{SEQ}', office);
      const b = template('B', '{PREFIX}{SEQ}', office);
      expect(numberingsConflict(a, b)).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('tells a month name from digits', () => {
      expect(numberingsConflict(template('A', '{MMM}-{SEQ}'), template('B', '{DD}-{SEQ}'))).toBe(
        false,
      );
    });
  });

  describe('errors', () => {
    it('sees two series, or a series and a code, printing the same numbers', () => {
      const a = template('A', '{PREFIX}{SEQ}', office);
      expect(
        numberingsConflict(a, template('B', '{PREFIX}{SEQ}', { id: 'other', prefix: 'Q' })),
      ).toBe(true);
      expect(numberingsConflict(a, template('Q', '{PREFIX}{SEQ}'))).toBe(true);
    });
  });
});
