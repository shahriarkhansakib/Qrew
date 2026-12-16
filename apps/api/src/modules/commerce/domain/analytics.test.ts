import { describe, expect, it } from 'vitest';
import { ValidationError } from '../../../shared/errors.js';
import { MAX_ANALYTICS_DAYS, resolveAnalyticsDateRange } from './analytics.js';

describe('resolveAnalyticsDateRange', () => {
  const NOW = new Date('2026-12-16T12:00:00.000Z'); // 2026-12-16 18:00 Asia/Dhaka

  describe('happy paths', () => {
    it('defaults to 30 inclusive days ending today in Asia/Dhaka', () => {
      const range = resolveAnalyticsDateRange({ now: NOW });
      expect(range).toEqual({
        from: '2026-11-17',
        to: '2026-12-16',
        timeZone: 'Asia/Dhaka',
      });
    });

    it('uses today when only from is provided', () => {
      const range = resolveAnalyticsDateRange({ from: '2026-12-01', now: NOW });
      expect(range).toEqual({
        from: '2026-12-01',
        to: '2026-12-16',
        timeZone: 'Asia/Dhaka',
      });
    });

    it('uses a 30-day window ending at to when only to is provided', () => {
      const range = resolveAnalyticsDateRange({ to: '2026-03-01', now: NOW });
      expect(range).toEqual({
        from: '2026-01-31',
        to: '2026-03-01',
        timeZone: 'Asia/Dhaka',
      });
    });

    it('allows a single-day range', () => {
      const range = resolveAnalyticsDateRange({
        from: '2026-12-10',
        to: '2026-12-10',
        now: NOW,
      });
      expect(range).toEqual({
        from: '2026-12-10',
        to: '2026-12-10',
        timeZone: 'Asia/Dhaka',
      });
    });

    it('allows the maximum 366-day range across a leap year', () => {
      const range = resolveAnalyticsDateRange({
        from: '2024-01-01',
        to: '2024-12-31',
        now: NOW,
      });
      expect(range).toEqual({
        from: '2024-01-01',
        to: '2024-12-31',
        timeZone: 'Asia/Dhaka',
      });
    });
  });

  describe('edge cases', () => {
    it('respects Asia/Dhaka midnight rollover when defaulting to', () => {
      const justAfterDhakaMidnight = new Date('2026-12-16T18:00:00.000Z');
      const range = resolveAnalyticsDateRange({ now: justAfterDhakaMidnight });
      expect(range.to).toBe('2026-12-17');
      expect(range.from).toBe('2026-11-18');
    });
  });

  describe('error cases', () => {
    it('throws ValidationError when from is after to', () => {
      expect(() =>
        resolveAnalyticsDateRange({ from: '2026-12-17', to: '2026-12-16', now: NOW }),
      ).toThrowError(ValidationError);

      try {
        resolveAnalyticsDateRange({ from: '2026-12-17', to: '2026-12-16', now: NOW });
      } catch (err) {
        expect(err).toBeInstanceOf(ValidationError);
        const validation = err as ValidationError;
        expect(validation.statusCode).toBe(422);
        expect(validation.code).toBe('VALIDATION_ERROR');
        expect(validation.details?.[0]?.field).toBe('from');
      }
    });

    it(`throws ValidationError when range exceeds ${MAX_ANALYTICS_DAYS} days`, () => {
      try {
        resolveAnalyticsDateRange({ from: '2025-01-01', to: '2026-01-02', now: NOW });
        expect.unreachable('Expected ValidationError');
      } catch (err) {
        expect(err).toBeInstanceOf(ValidationError);
        const validation = err as ValidationError;
        expect(validation.statusCode).toBe(422);
        expect(validation.code).toBe('VALIDATION_ERROR');
        expect(validation.details?.[0]?.field).toBe('to');
      }
    });
  });
});
