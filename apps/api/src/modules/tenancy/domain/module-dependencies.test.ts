import type { OfficeModuleKey } from '@qrew/contracts';
import { describe, expect, it } from 'vitest';
import { ConflictError } from '../../../shared/errors.js';
import { validateModuleTransition } from './module-dependencies.js';

function expectConflict(fn: () => void, code: string, extraKey: string, expected: string[]) {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ConflictError);
  const err = caught as ConflictError;
  expect(err.statusCode).toBe(409);
  expect(err.code).toBe(code);
  expect(err.extra?.[extraKey]).toEqual(expected);
}

describe('validateModuleTransition', () => {
  describe('happy paths', () => {
    it('allows granting independent modules and dependent modules with dependencies present', () => {
      expect(() =>
        validateModuleTransition(new Set(), new Set<OfficeModuleKey>(['products', 'customers'])),
      ).not.toThrow();

      expect(() =>
        validateModuleTransition(
          new Set<OfficeModuleKey>(['products', 'customers']),
          new Set<OfficeModuleKey>(['products', 'customers', 'inventory', 'orders']),
        ),
      ).not.toThrow();
    });

    it('allows revoking a leaf module or batch-revoking parent and dependent together', () => {
      expect(() =>
        validateModuleTransition(
          new Set<OfficeModuleKey>(['products', 'inventory']),
          new Set<OfficeModuleKey>(['products']),
        ),
      ).not.toThrow();

      expect(() =>
        validateModuleTransition(
          new Set<OfficeModuleKey>(['products', 'inventory']),
          new Set<OfficeModuleKey>(),
        ),
      ).not.toThrow();
    });
  });

  describe('edge cases', () => {
    it('allows no-op transitions and full multi-level dependency chains', () => {
      expect(() => validateModuleTransition(new Set(), new Set())).not.toThrow();
      expect(() =>
        validateModuleTransition(
          new Set<OfficeModuleKey>(['products', 'inventory']),
          new Set<OfficeModuleKey>(['products', 'inventory']),
        ),
      ).not.toThrow();
      expect(() =>
        validateModuleTransition(
          new Set(),
          new Set<OfficeModuleKey>(['products', 'inventory', 'customers', 'orders', 'channels']),
        ),
      ).not.toThrow();
    });
  });

  describe('error cases', () => {
    it('throws 409 MODULE_DEPENDENCY_MISSING when required dependencies are absent', () => {
      expectConflict(
        () => validateModuleTransition(new Set(), new Set<OfficeModuleKey>(['orders'])),
        'MODULE_DEPENDENCY_MISSING',
        'missingDependencies',
        ['customers', 'inventory', 'products'],
      );
    });

    it('throws 409 MODULE_HAS_DEPENDENTS when removing a module while a dependent remains', () => {
      expectConflict(
        () =>
          validateModuleTransition(
            new Set<OfficeModuleKey>(['products', 'inventory']),
            new Set<OfficeModuleKey>(['inventory']),
          ),
        'MODULE_HAS_DEPENDENTS',
        'dependents',
        ['inventory'],
      );
    });
  });
});
