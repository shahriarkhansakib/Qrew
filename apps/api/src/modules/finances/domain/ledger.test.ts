import { describe, expect, it } from 'vitest';
import { availableCredit } from './ledger.js';

describe('availableCredit', () => {
  describe('happy paths', () => {
    it('is the credit the client holds less what has been set aside', () => {
      expect(availableCredit({ balanceMinor: -2_500, appliedMinor: 1_000 })).toBe(1_500);
    });
  });

  describe('edge cases', () => {
    it('is 0 when the client owes money', () => {
      expect(availableCredit({ balanceMinor: 400, appliedMinor: 0 })).toBe(0);
    });

    it('never goes below 0 when a void removed credit that was already set aside', () => {
      expect(availableCredit({ balanceMinor: -100, appliedMinor: 500 })).toBe(0);
    });
  });
});
