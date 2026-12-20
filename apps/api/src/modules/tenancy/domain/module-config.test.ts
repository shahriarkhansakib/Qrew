import {
  ACTIVE_OFFICE_MODULE_KEYS,
  formatModuleNumber,
  MODULE_CONFIG_SCHEMAS,
  MODULE_LABEL_DEFAULTS,
  parseModuleConfig,
  resolveEffectiveOfficeLabels,
  resolveStructureTerms,
  resolveTenantLabels,
  STRUCTURE_TERM_DEFAULTS,
  TenantTermsSchema,
} from '@qrew/contracts';
import { describe, expect, it } from 'vitest';

describe('module config schemas, numbering, and labels', () => {
  describe('happy paths', () => {
    it('defines a config schema and label defaults for every active module', () => {
      for (const moduleKey of ACTIVE_OFFICE_MODULE_KEYS) {
        expect(MODULE_CONFIG_SCHEMAS[moduleKey]).toBeDefined();
        expect(MODULE_LABEL_DEFAULTS[moduleKey]).toBeDefined();
        expect(parseModuleConfig(moduleKey, {})).toEqual({});
      }
    });

    it('validates orders and inventory specific settings', () => {
      expect(
        parseModuleConfig('orders', {
          labels: { nav: 'Sales', 'status.pending': 'New' },
          numbering: { prefix: 'ORD' },
          defaultDeliveryFeeMinor: 6000,
        }),
      ).toEqual({
        labels: { nav: 'Sales', 'status.pending': 'New' },
        numbering: { prefix: 'ORD' },
        defaultDeliveryFeeMinor: 6000,
      });

      expect(
        parseModuleConfig('inventory', {
          labels: { singular: 'SKU' },
          defaultLowStockThreshold: 5,
        }),
      ).toEqual({
        labels: { singular: 'SKU' },
        defaultLowStockThreshold: 5,
      });
    });

    it('formats module numbers with and without prefixes', () => {
      expect(formatModuleNumber(1001)).toBe('#1001');
      expect(formatModuleNumber(1001, { prefix: '' })).toBe('#1001');
      expect(formatModuleNumber(1001, { prefix: 'ORD' })).toBe('ORD-1001');
      expect(formatModuleNumber(1001, { prefix: 'ORD-' })).toBe('ORD-1001');
      expect(formatModuleNumber(1001, { prefix: 'ORD_' })).toBe('ORD_1001');
    });

    it('resolves effective office labels from office labels over defaults, with no tenant layer', () => {
      const resolved = resolveEffectiveOfficeLabels({
        officeLabelsByModule: {
          orders: { nav: 'Office Sales' },
        },
      });

      expect(resolved.orders).toEqual({
        nav: 'Office Sales',
        singular: 'Order',
        plural: 'Orders',
        'status.pending': 'Pending',
        'status.confirmed': 'Confirmed',
        'status.shipped': 'Shipped',
        'status.delivered': 'Delivered',
        'status.cancelled': 'Cancelled',
      });
      expect(resolved.clients).toEqual(MODULE_LABEL_DEFAULTS.clients);
    });

    it('resolves tenant interface labels from tenant labels over defaults', () => {
      const resolved = resolveTenantLabels({
        tenantLabels: { clients: { nav: 'Customers' } },
      });
      expect(resolved.clients).toEqual({ ...MODULE_LABEL_DEFAULTS.clients, nav: 'Customers' });
      expect(resolved.orders).toEqual(MODULE_LABEL_DEFAULTS.orders);
    });

    it('resolves structure words with defaults for anything not overridden', () => {
      expect(resolveStructureTerms(undefined)).toEqual(STRUCTURE_TERM_DEFAULTS);
      expect(resolveStructureTerms({ office: { singular: 'Branch', plural: 'Branches' } })).toEqual(
        {
          tenant: { singular: 'Tenant', plural: 'Tenants' },
          office: { singular: 'Branch', plural: 'Branches' },
          member: { singular: 'Member', plural: 'Members' },
        },
      );
    });

    it('validates structure word limits and keys', () => {
      expect(
        TenantTermsSchema.safeParse({ member: { singular: 'Agent', plural: 'Agents' } }).success,
      ).toBe(true);
      expect(
        TenantTermsSchema.safeParse({ office: { singular: '', plural: 'Branches' } }).success,
      ).toBe(false);
      expect(
        TenantTermsSchema.safeParse({ office: { singular: 'x'.repeat(81), plural: 'Y' } }).success,
      ).toBe(false);
      expect(TenantTermsSchema.safeParse({ office: { singular: 'Branch' } }).success).toBe(false);
      expect(TenantTermsSchema.safeParse({ staff: { singular: 'A', plural: 'B' } }).success).toBe(
        false,
      );
    });
  });

  describe('error cases', () => {
    it('rejects unknown config keys and unknown label keys', () => {
      expect(() => parseModuleConfig('orders', { unknownKey: true })).toThrow();
      expect(() => parseModuleConfig('products', { defaultDeliveryFeeMinor: 100 })).toThrow();
      expect(() => parseModuleConfig('orders', { labels: { unknownLabel: 'X' } })).toThrow();
      expect(() => parseModuleConfig('orders', { numbering: { prefix: 'ORD$' } })).toThrow();
    });
  });
});
