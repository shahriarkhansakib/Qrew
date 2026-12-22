import { ALL_OFFICE_MODULE_KEYS } from '@qrew/contracts';
import { describe, expect, it } from 'vitest';
import { PERMISSION_CATALOG, type PermissionCatalogEntry } from './permission-catalog.js';
import {
  CORE_OFFICE_PERMISSIONS,
  moduleOfPermission,
  OFFICE_MODULE_PERMISSIONS,
} from './permission-modules.js';

const officeKeys = (catalog: readonly PermissionCatalogEntry[]) =>
  catalog
    .filter((e) => e.isActive && (e.scopeType === 'office' || e.scopeType === 'shared'))
    .map((e) => e.key);

const unmapped = (keys: readonly string[]) =>
  keys.filter((key) => !CORE_OFFICE_PERMISSIONS.has(key) && moduleOfPermission(key) === null);

const mapped = Object.values(OFFICE_MODULE_PERMISSIONS).flat();

describe('office permission to module map', () => {
  describe('happy paths', () => {
    it('maps every active office and shared key to a module or lists it as core', () => {
      expect(unmapped(officeKeys(PERMISSION_CATALOG))).toEqual([]);
    });

    it('treats ownership transfer as core', () => {
      expect(CORE_OFFICE_PERMISSIONS.has('office.owner.transfer')).toBe(true);
      expect(CORE_OFFICE_PERMISSIONS.has('office.owner.manage')).toBe(true);
    });
  });

  describe('edge cases', () => {
    it('lists each key once, and only keys the catalog has', () => {
      const all = [...mapped, ...CORE_OFFICE_PERMISSIONS];
      expect(new Set(all).size).toBe(all.length);
      const known = new Set(officeKeys(PERMISSION_CATALOG));
      expect(all.filter((key) => !known.has(key))).toEqual([]);
    });

    it('uses only real module keys, and never the office_config switch', () => {
      for (const moduleKey of Object.keys(OFFICE_MODULE_PERMISSIONS)) {
        expect(ALL_OFFICE_MODULE_KEYS).toContain(moduleKey);
        expect(moduleKey).not.toBe('office_config');
      }
    });
  });

  describe('error cases', () => {
    it('reports an office key that has no mapping', () => {
      expect(unmapped([...officeKeys(PERMISSION_CATALOG), 'office.newthing.read'])).toEqual([
        'office.newthing.read',
      ]);
    });
  });
});
