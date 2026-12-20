import { describe, expect, it } from 'vitest';
import { availableCredit } from './ledger.js';

describe('availableCredit', () => {
  describe('happy paths', () => {
    it('is the balance below zero as a positive number', () => {
      expect(availableCredit(-2_500)).toBe(2_500);
    });
  });

  describe('edge cases', () => {
    it('is 0 at a zero balance', () => {
      expect(availableCredit(0)).toBe(0);
    });
  });

  describe('error cases', () => {
    it('is 0 when the client owes money', () => {
      expect(availableCredit(400)).toBe(0);
    });
  });
});
