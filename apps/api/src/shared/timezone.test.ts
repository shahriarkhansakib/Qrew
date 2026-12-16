import { describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  enumerateDateRange,
  getDateRangeBoundsUtc,
  getDayBoundsUtc,
  getTodayDateString,
} from './timezone.js';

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

describe('analytics calendar helpers', () => {
  it('computes today date string around Asia/Dhaka midnight', () => {
    expect(getTodayDateString(new Date('2026-12-16T17:59:59.999Z'))).toBe('2026-12-16');
    expect(getTodayDateString(new Date('2026-12-16T18:00:00.000Z'))).toBe('2026-12-17');
  });

  it('adds calendar days across month and leap-year boundaries', () => {
    expect(addCalendarDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addCalendarDays('2024-02-29', 1)).toBe('2024-03-01');
    expect(addCalendarDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(addCalendarDays('2026-12-16', -29)).toBe('2026-11-17');
  });

  it('enumerates inclusive date ranges chronologically', () => {
    expect(enumerateDateRange('2026-11-29', '2026-12-02')).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
    ]);
    expect(enumerateDateRange('2026-12-16', '2026-12-16')).toEqual(['2026-12-16']);
    expect(enumerateDateRange('2026-12-17', '2026-12-16')).toEqual([]);
  });

  it('computes inclusive start and exclusive end UTC bounds for Asia/Dhaka date ranges', () => {
    const bounds = getDateRangeBoundsUtc('2026-12-14', '2026-12-16');
    expect(bounds.timeZone).toBe('Asia/Dhaka');
    expect(bounds.start.toISOString()).toBe('2026-12-13T18:00:00.000Z');
    expect(bounds.end.toISOString()).toBe('2026-12-16T18:00:00.000Z');
  });
});
