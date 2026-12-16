import { describe, expect, it } from 'vitest';
import { getDayBoundsUtc } from './timezone.js';

describe('getDayBoundsUtc', () => {
  describe('happy paths', () => {
    it('computes UTC bounds for Asia/Dhaka (UTC+6) by default', () => {
      const now = new Date('2026-12-16T12:00:00.000Z'); // 18:00 in Asia/Dhaka
      const bounds = getDayBoundsUtc(now);

      expect(bounds.timeZone).toBe('Asia/Dhaka');
      expect(bounds.start.toISOString()).toBe('2026-12-15T18:00:00.000Z');
      expect(bounds.end.toISOString()).toBe('2026-12-16T18:00:00.000Z');
    });
  });

  describe('edge cases', () => {
    it('flips the Dhaka day at 18:00:00Z rather than 00:00:00Z', () => {
      const beforeMidnightDhaka = getDayBoundsUtc(new Date('2026-12-16T17:59:59.999Z'));
      expect(beforeMidnightDhaka.start.toISOString()).toBe('2026-12-15T18:00:00.000Z');
      expect(beforeMidnightDhaka.end.toISOString()).toBe('2026-12-16T18:00:00.000Z');

      const afterMidnightDhaka = getDayBoundsUtc(new Date('2026-12-16T18:00:00.000Z'));
      expect(afterMidnightDhaka.start.toISOString()).toBe('2026-12-16T18:00:00.000Z');
      expect(afterMidnightDhaka.end.toISOString()).toBe('2026-12-17T18:00:00.000Z');
    });

    it('handles DST fall-back day length (25h) in America/New_York', () => {
      const dstFallBack = getDayBoundsUtc(new Date('2026-11-01T15:00:00.000Z'), 'America/New_York');
      expect(dstFallBack.start.toISOString()).toBe('2026-11-01T04:00:00.000Z');
      expect(dstFallBack.end.toISOString()).toBe('2026-11-02T05:00:00.000Z');
    });
  });

  describe('error cases', () => {
    it('throws RangeError for an invalid IANA time zone', () => {
      expect(() => getDayBoundsUtc(new Date(), 'Mars/Olympus')).toThrow(RangeError);
    });
  });
});
