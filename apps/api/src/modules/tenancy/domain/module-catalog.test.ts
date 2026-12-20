import {
  ACTIVE_OFFICE_MODULE_KEYS,
  ALL_OFFICE_MODULE_DEPENDENCIES,
  ALL_OFFICE_MODULE_KEYS,
  OFFICE_MODULE_DEPENDENCIES,
  OfficeModuleKeySchema,
  RESERVED_OFFICE_MODULE_DEPENDENCIES,
  RESERVED_OFFICE_MODULE_KEYS,
} from '@qrew/contracts';
import { describe, expect, it } from 'vitest';

describe('module catalog and dependency map', () => {
  describe('happy paths', () => {
    it('validates all 16 active module keys', () => {
      expect(ACTIVE_OFFICE_MODULE_KEYS).toHaveLength(16);
      for (const key of ACTIVE_OFFICE_MODULE_KEYS) {
        expect(OfficeModuleKeySchema.parse(key)).toBe(key);
      }
    });

    it('maps every active module to its ADR-0008 dependencies', () => {
      expect(Object.keys(OFFICE_MODULE_DEPENDENCIES).sort()).toEqual(
        [...ACTIVE_OFFICE_MODULE_KEYS].sort(),
      );
      expect(OFFICE_MODULE_DEPENDENCIES).toEqual({
        products: [],
        inventory: ['products'],
        customers: [],
        orders: ['products', 'inventory', 'customers'],
        channels: ['products', 'orders'],
        suppliers: ['products'],
        ops_files: [],
        workspace_tasks: [],
        office_config: [],
        roles: ['office_config'],
        members: [],
        custom_fields: ['office_config'],
        settings: [],
        theme: ['office_config'],
        invoice_templates: ['office_config'],
        dashboard_config: ['office_config'],
      });
    });

    it('maps every reserved module to its ADR-0008 dependencies', () => {
      expect(RESERVED_OFFICE_MODULE_KEYS).toHaveLength(11);
      expect(Object.keys(RESERVED_OFFICE_MODULE_DEPENDENCIES).sort()).toEqual(
        [...RESERVED_OFFICE_MODULE_KEYS].sort(),
      );
      expect(RESERVED_OFFICE_MODULE_DEPENDENCIES).toEqual({
        analytics: ['orders', 'inventory'],
        reviews: ['products'],
        crm: ['customers'],
        finances: [],
        invoices: ['orders', 'customers'],
        expenses: ['finances'],
        wallets: [],
        delivery: ['orders'],
        returns: ['orders'],
        promotions: ['orders'],
        quotations: ['customers'],
      });
    });
  });

  describe('edge cases', () => {
    it('keeps active and reserved key sets disjoint and complete in ALL_OFFICE_MODULE_KEYS', () => {
      const activeSet = new Set<string>(ACTIVE_OFFICE_MODULE_KEYS);
      const reservedSet = new Set<string>(RESERVED_OFFICE_MODULE_KEYS);

      for (const key of reservedSet) {
        expect(activeSet.has(key)).toBe(false);
      }
      expect(ALL_OFFICE_MODULE_KEYS).toHaveLength(27);
      expect(new Set(ALL_OFFICE_MODULE_KEYS).size).toBe(27);
    });

    it('contains no self-dependencies or cycles across the dependency graph', () => {
      const visiting = new Set<string>();
      const visited = new Set<string>();

      const visit = (node: string): void => {
        if (visited.has(node)) return;
        expect(visiting.has(node)).toBe(false);
        visiting.add(node);
        const deps =
          ALL_OFFICE_MODULE_DEPENDENCIES[node as keyof typeof ALL_OFFICE_MODULE_DEPENDENCIES];
        for (const dep of deps) {
          expect(dep).not.toBe(node);
          visit(dep);
        }
        visiting.delete(node);
        visited.add(node);
      };

      for (const key of ALL_OFFICE_MODULE_KEYS) {
        visit(key);
      }
    });
  });

  describe('error cases', () => {
    it('rejects reserved, retired, and unknown module keys', () => {
      for (const reserved of RESERVED_OFFICE_MODULE_KEYS) {
        expect(OfficeModuleKeySchema.safeParse(reserved).success).toBe(false);
      }
      expect(OfficeModuleKeySchema.safeParse('commerce').success).toBe(false);
      expect(OfficeModuleKeySchema.safeParse('office_admin').success).toBe(false);
      expect(OfficeModuleKeySchema.safeParse('requisitions').success).toBe(false);
      expect(OfficeModuleKeySchema.safeParse('unknown_module').success).toBe(false);
    });
  });
});
