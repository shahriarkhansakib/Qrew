import {
  formatNumber,
  ModuleNumberingConfigSchema,
  numberPeriodKey,
  parseNumberFormat,
} from '@qrew/contracts';
import { describe, expect, it } from 'vitest';

const JAN_2026 = new Date('2026-01-15T10:00:00Z');

describe('number formats', () => {
  describe('happy paths', () => {
    it('renders every token', () => {
      expect(formatNumber('INV-{YYYY}-{SEQ:4}', { seq: 1, now: JAN_2026 })).toBe('INV-2026-0001');
      expect(
        formatNumber('{PREFIX}/{YY}{MM}/{SEQ}', { seq: 7, now: JAN_2026, prefix: 'ORD' }),
      ).toBe('ORD/2601/7');
      expect(formatNumber('{FILE_NO}-D{SEQ:3}', { seq: 2, now: JAN_2026, fileNo: 'F-88' })).toBe(
        'F-88-D002',
      );
    });

    it('names the counter period for each reset period', () => {
      expect(numberPeriodKey('never', JAN_2026)).toBe('all');
      expect(numberPeriodKey('yearly', JAN_2026)).toBe('2026');
      expect(numberPeriodKey('monthly', JAN_2026)).toBe('2026-01');
    });

    it('accepts format and resetPeriod next to the legacy prefix', () => {
      expect(
        ModuleNumberingConfigSchema.parse({
          prefix: 'ORD',
          format: '{PREFIX}-{YYYY}-{SEQ:4}',
          resetPeriod: 'yearly',
        }),
      ).toEqual({ prefix: 'ORD', format: '{PREFIX}-{YYYY}-{SEQ:4}', resetPeriod: 'yearly' });
      expect(ModuleNumberingConfigSchema.parse({ prefix: 'ORD' })).toEqual({ prefix: 'ORD' });
    });
  });

  describe('edge cases', () => {
    it('grows past its padding instead of truncating', () => {
      expect(formatNumber('N{SEQ:2}', { seq: 12345, now: JAN_2026 })).toBe('N12345');
    });

    it('uses UTC for the year and month', () => {
      const edge = new Date('2026-12-31T23:30:00Z');
      expect(formatNumber('{YYYY}{MM}-{SEQ}', { seq: 1, now: edge })).toBe('202612-1');
      expect(numberPeriodKey('monthly', new Date('2027-01-01T00:00:00Z'))).toBe('2027-01');
    });
  });

  describe('error cases', () => {
    it.each([
      ['no {SEQ}', 'INV-{YYYY}'],
      ['two {SEQ}', '{SEQ}-{SEQ:3}'],
      ['an unknown token', 'INV-{NOPE}-{SEQ}'],
      ['an unclosed brace', 'INV-{SEQ'],
      ['a stray closing brace', 'INV}-{SEQ}'],
      ['an argument on another token', '{YYYY:2}-{SEQ}'],
      ['zero padding', '{SEQ:0}'],
      ['huge padding', '{SEQ:40}'],
      ['an empty format', ''],
      ['a lowercase token', '{seq}'],
    ])('rejects %s', (_name, format) => {
      expect(parseNumberFormat(format).ok).toBe(false);
      expect(ModuleNumberingConfigSchema.safeParse({ format }).success).toBe(false);
    });

    it.each([
      ['yearly', 'ORD-{SEQ}'],
      ['monthly', 'ORD-{YYYY}-{SEQ}'],
      ['monthly', 'ORD-{MM}-{SEQ}'],
    ] as const)('rejects a %s reset with %s', (resetPeriod, format) => {
      expect(ModuleNumberingConfigSchema.safeParse({ format, resetPeriod }).success).toBe(false);
    });

    it('accepts resets the format can show', () => {
      expect(
        ModuleNumberingConfigSchema.safeParse({ format: '{YY}{MM}-{SEQ}', resetPeriod: 'monthly' })
          .success,
      ).toBe(true);
    });

    it('rejects an unknown reset period', () => {
      expect(
        ModuleNumberingConfigSchema.safeParse({ format: '{SEQ}', resetPeriod: 'weekly' }).success,
      ).toBe(false);
    });
  });
});
