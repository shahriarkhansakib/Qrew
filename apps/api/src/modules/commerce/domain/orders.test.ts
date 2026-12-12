import { describe, expect, it } from 'vitest';
import { assertCancellable, assertNextStatus, mergeLines, orderTotals } from './orders.js';

describe('order rules', () => {
  describe('happy paths', () => {
    it('steps forward one status at a time and totals the lines', () => {
      expect(() => assertNextStatus('pending', 'confirmed')).not.toThrow();
      expect(() => assertNextStatus('shipped', 'delivered')).not.toThrow();
      expect(() => assertCancellable('confirmed')).not.toThrow();
      expect(orderTotals([200, 300], 100, 60)).toEqual({ subtotalMinor: 500, totalMinor: 460 });
    });
  });

  describe('edge cases', () => {
    it('merges a variant named twice and allows a discount equal to the subtotal', () => {
      const lines = mergeLines([
        { variantId: 'a', quantity: 1 },
        { variantId: 'b', quantity: 2 },
        { variantId: 'a', quantity: 3 },
      ]);
      expect(lines).toEqual([
        { variantId: 'a', quantity: 4, index: 0 },
        { variantId: 'b', quantity: 2, index: 1 },
      ]);
      expect(orderTotals([500], 500, 0).totalMinor).toBe(0);
    });
  });

  describe('error cases', () => {
    it('refuses skipping, going back and late cancellation', () => {
      for (const [from, to] of [
        ['pending', 'shipped'],
        ['delivered', 'pending'],
        ['pending', 'pending'],
        ['confirmed', 'cancelled'],
        ['cancelled', 'confirmed'],
      ] as const) {
        expect(() => assertNextStatus(from, to)).toThrow(/cannot become/);
      }
      expect(() => assertCancellable('shipped')).toThrow(/cannot become/);
      expect(() => assertCancellable('cancelled')).toThrow(/cannot become/);
    });

    it('refuses a discount above the subtotal and unsafe totals', () => {
      expect(() => orderTotals([100], 101, 0)).toThrow('Request validation failed');
      expect(() => orderTotals([Number.MAX_SAFE_INTEGER, 1], 0, 0)).toThrow();
      expect(() => orderTotals([1], 0, Number.MAX_SAFE_INTEGER)).toThrow();
    });
  });
});
