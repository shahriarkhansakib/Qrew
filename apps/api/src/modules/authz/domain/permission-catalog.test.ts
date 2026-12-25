import { describe, expect, it } from 'vitest';
import {
  deriveSystemRolePermissions,
  isPermissionEligibleForCustomRole,
  PERMISSION_CATALOG,
  PERMISSION_CATALOG_BY_KEY,
  PERMISSION_CATALOG_VERSION,
} from './permission-catalog.js';
import {
  PERMISSIONS,
  PLATFORM_ROLE_PERMISSIONS,
  type PlatformRoleKey,
  SYSTEM_ROLE_DEFINITIONS,
  type SystemTenantRoleKey,
} from './policy.js';

const DOT_KEY_REGEX = /^(platform|tenant|office|shared)\.[a-z_]+(\.[a-z_]+)*$/;

const TABLE_A_MAPPING: ReadonlyArray<readonly [colonKey: string, dotKeys: readonly string[]]> = [
  ['platform:status:read', ['platform.read']],
  [
    'platform:admins:manage',
    ['platform.member.add', 'platform.member.assign_role', 'platform.member.remove'],
  ],
  ['platform:tenants:read', ['platform.tenant.read']],
  ['platform:tenants:manage', ['platform.tenant.manage']],
  ['tenant:read', ['tenant.read']],
  ['tenant:manage', ['tenant.update']],
  ['office:create', ['office.create']],
  ['office:list', ['office.read']],
  ['office:read', ['office.profile.read']],
  ['office:manage', ['office.profile.update']],
];

const TABLE_B_PLATFORM_KEYS = [
  'platform.tenant.read_archived',
  'platform.office.manage',
  'platform.blueprint.read',
  'platform.theme.read',
  'platform.theme.manage',
  'platform.support.read',
] as const;

const TABLE_B_OFFICE_SETTINGS_KEYS = [
  'office.settings.read',
  'office.settings.update',
  'office.theme.read',
  'office.theme.update',
  'office.dashboard_config.read',
  'office.dashboard_config.update',
] as const;

const ADR_0008_PLATFORM_MODULE_KEYS = [
  'platform.tenant.module.read',
  'platform.tenant.module.update',
  'platform.office.module.read',
  'platform.office.module.update',
] as const;

const OPS_FILE_KEYS = [
  'office.ops.file.read',
  'office.ops.file.create',
  'office.ops.file.update',
  'office.ops.file.archive',
  'office.ops.file.advance_stage',
  'office.ops.file.complete',
  'office.ops.file.cancel',
  'office.ops.file.stages.configure',
] as const;

const INVOICE_KEYS = [
  'office.invoice.general.create',
  'office.invoice.general.update',
  'office.invoice.general.issue',
  'office.invoice.general.revise.values',
  'office.invoice.general.revise.structure',
  'office.invoice.general.void',
  'office.invoice.file.create',
  'office.invoice.file.update',
  'office.invoice.file.issue',
  'office.invoice.file.revise.values',
  'office.invoice.file.revise.structure',
  'office.invoice.file.void',
  'office.invoice.number.type',
  'office.invoice.read',
  'office.invoice.export',
  'office.invoice.rows.reserved',
  'office.invoice.rows.custom',
  'office.invoice.rows.arrange',
  'office.invoice.structure.formulas',
  'office.invoice.structure.sections',
  'office.invoice.structure.columns',
  'office.invoice_template.read',
  'office.invoice_template.create',
  'office.invoice_template.archive',
  'office.invoice_template.publish',
  'office.invoice_template.numbering',
  'office.invoice_template.layout',
  'office.invoice_template.rows',
  'office.invoice_template.reserved_items',
  'office.invoice_template.header_fields',
] as const;

const TABLE_B_UNGRANTED_KEYS = [
  'office.finance.requisition.read',
  'office.finance.requisition.create',
  'office.finance.requisition.update_amount',
  'office.finance.requisition.approve',
  'office.finance.requisition.reject',
  'office.finance.requisition.disburse',
  'office.finance.wallet.read',
  'office.commerce.supplier.read',
  'office.commerce.supplier.create',
  'office.commerce.supplier.update',
  'office.commerce.supplier.archive',
  'office.commerce.review.moderate',
  'office.workspace.read',
  'office.workspace.task.read',
  'office.workspace.task.create',
  'office.workspace.task.update',
  'office.workspace.activity.read',
] as const;

const PRIOR_SYSTEM_COLON_GRANTS: Readonly<
  Record<PlatformRoleKey | SystemTenantRoleKey, readonly string[]>
> = {
  super_admin: [
    'platform:status:read',
    'platform:admins:manage',
    'platform:tenants:read',
    'platform:tenants:manage',
  ],
  platform_admin: ['platform:status:read', 'platform:tenants:read', 'platform:tenants:manage'],
  tenant_owner: ['tenant:read', 'tenant:manage', 'office:create', 'office:list'],
  office_owner: ['office:read', 'office:manage'],
};

function getSystemRolePermissions(
  roleKey: PlatformRoleKey | SystemTenantRoleKey,
): ReadonlySet<string> {
  if (roleKey === 'super_admin' || roleKey === 'platform_admin') {
    return new Set(PLATFORM_ROLE_PERMISSIONS[roleKey]);
  }
  return new Set(SYSTEM_ROLE_DEFINITIONS[roleKey].permissions);
}

describe('Dot permission catalog (Phase 2: colon keys retired)', () => {
  describe('happy paths', () => {
    it('bumps PERMISSION_CATALOG_VERSION as a major version when keys are removed (5.0.0)', () => {
      expect(PERMISSION_CATALOG_VERSION).toBe('5.2.0');
    });

    it('includes all Table A and Table B dot keys in PERMISSION_CATALOG and PERMISSIONS with unique codes/keys', () => {
      const allTableADotKeys = TABLE_A_MAPPING.flatMap(([, dotKeys]) => dotKeys);
      const allRequiredDotKeys = [
        ...allTableADotKeys,
        ...TABLE_B_PLATFORM_KEYS,
        ...ADR_0008_PLATFORM_MODULE_KEYS,
        ...TABLE_B_OFFICE_SETTINGS_KEYS,
        ...OPS_FILE_KEYS,
        ...TABLE_B_UNGRANTED_KEYS,
      ];
      const permissionValues = new Set<string>(Object.values(PERMISSIONS));

      for (const key of allRequiredDotKeys) {
        const entry = PERMISSION_CATALOG_BY_KEY.get(key);
        expect(entry, `Missing catalog entry for ${key}`).toBeDefined();
        expect(entry?.isActive).toBe(true);
        expect(entry?.moduleKey.length).toBeGreaterThan(0);
        expect(entry?.description.length).toBeGreaterThan(0);
        expect(key).toMatch(DOT_KEY_REGEX);
        expect(permissionValues.has(key), `Missing PERMISSIONS entry for ${key}`).toBe(true);
      }

      const codes = PERMISSION_CATALOG.map((e) => e.catalogCode);
      const keys = PERMISSION_CATALOG.map((e) => e.key);
      expect(new Set(codes).size).toBe(codes.length);
      expect(new Set(keys).size).toBe(keys.length);
      for (const entry of PERMISSION_CATALOG) {
        expect(entry.key).toMatch(DOT_KEY_REGEX);
        // People read these texts, so they never name another permission by its key.
        expect(entry.description).not.toMatch(/\b(platform|tenant|office|shared)\.[a-z_]/);
      }
      for (const value of permissionValues) {
        expect(value).toMatch(DOT_KEY_REGEX);
      }
    });

    it('removes every colon key from every system role and keeps each replaced key dot equivalent(s)', () => {
      const roles = Object.keys(PRIOR_SYSTEM_COLON_GRANTS) as Array<
        PlatformRoleKey | SystemTenantRoleKey
      >;

      for (const roleKey of roles) {
        const granted = getSystemRolePermissions(roleKey);
        const expectedColons = PRIOR_SYSTEM_COLON_GRANTS[roleKey];

        for (const key of granted) {
          expect(key, `${roleKey} should not hold colon key ${key}`).toMatch(DOT_KEY_REGEX);
        }

        for (const colonKey of expectedColons) {
          expect(granted.has(colonKey), `${roleKey} should no longer hold ${colonKey}`).toBe(false);
          const mapping = TABLE_A_MAPPING.find(([c]) => c === colonKey);
          expect(mapping).toBeDefined();
          for (const dotKey of mapping?.[1] ?? []) {
            expect(granted.has(dotKey), `${roleKey} should hold ${dotKey}`).toBe(true);
          }
        }
      }
    });

    it('grants Table B platform keys only to platform admins and office.settings.* only to office:manage holders', () => {
      const roles = Object.keys(PRIOR_SYSTEM_COLON_GRANTS) as Array<
        PlatformRoleKey | SystemTenantRoleKey
      >;

      for (const roleKey of roles) {
        const granted = getSystemRolePermissions(roleKey);
        const isPlatform = roleKey === 'super_admin' || roleKey === 'platform_admin';
        const hasOfficeManage = PRIOR_SYSTEM_COLON_GRANTS[roleKey].includes('office:manage');

        for (const key of [...TABLE_B_PLATFORM_KEYS, ...ADR_0008_PLATFORM_MODULE_KEYS]) {
          expect(granted.has(key), `${roleKey} -> ${key}`).toBe(isPlatform);
        }
        for (const key of TABLE_B_OFFICE_SETTINGS_KEYS) {
          expect(granted.has(key), `${roleKey} -> ${key}`).toBe(hasOfficeManage);
        }
        for (const key of TABLE_B_UNGRANTED_KEYS) {
          expect(granted.has(key), `${roleKey} -> ${key}`).toBe(roleKey === 'office_owner');
        }
      }
    });

    it('grants every invoice key to office_owner and none to tenant_owner', () => {
      for (const key of INVOICE_KEYS) {
        expect(PERMISSION_CATALOG_BY_KEY.get(key)?.moduleKey, key).toBe('Invoices');
        expect(getSystemRolePermissions('office_owner').has(key), key).toBe(true);
        expect(getSystemRolePermissions('tenant_owner').has(key), key).toBe(false);
      }
      const invoiceEntries = PERMISSION_CATALOG.filter((e) => e.moduleKey === 'Invoices');
      expect(invoiceEntries.map((e) => e.key).sort()).toEqual([...INVOICE_KEYS].sort());
    });

    it('derives new catalog keys automatically into office_owner without editing a hardcoded list', () => {
      const syntheticKey = 'office.analytics.dashboard.read';
      const extendedCatalog = [
        ...PERMISSION_CATALOG,
        {
          catalogCode: 'PER_099999',
          key: syntheticKey,
          scopeType: 'office' as const,
          moduleKey: 'Analytics',
          description: 'Synthetic test permission',
          isActive: true,
          ownerOnly: false,
        },
      ];
      expect(deriveSystemRolePermissions('office', extendedCatalog)).toContain(syntheticKey);
      expect(deriveSystemRolePermissions('tenant', extendedCatalog)).not.toContain(syntheticKey);
    });

    it('includes tenant.office.member.assign in tenant_owner (not office_owner) and allows it in custom tenant roles only', () => {
      expect(PERMISSION_CATALOG_BY_KEY.get('tenant.office.member.assign')?.isActive).toBe(true);
      expect(PERMISSIONS.TENANT_OFFICE_MEMBER_ASSIGN).toBe('tenant.office.member.assign');
      expect(getSystemRolePermissions('tenant_owner').has('tenant.office.member.assign')).toBe(
        true,
      );
      expect(getSystemRolePermissions('office_owner').has('tenant.office.member.assign')).toBe(
        false,
      );
      expect(isPermissionEligibleForCustomRole('tenant.office.member.assign', 'tenant')).toBe(true);
      expect(isPermissionEligibleForCustomRole('tenant.office.member.assign', 'office')).toBe(
        false,
      );
    });

    it('keeps no retired office.finance.invoice* key', () => {
      const keys = [...PERMISSION_CATALOG.map((e) => e.key), ...Object.values(PERMISSIONS)];
      expect(keys.filter((key) => key.startsWith('office.finance.invoice'))).toEqual([]);
    });
  });

  describe('edge cases', () => {
    it('enforces single-scope custom role eligibility, allows shared keys in both, and rejects ownerOnly/platform/colon keys', () => {
      expect(isPermissionEligibleForCustomRole('office.settings.read', 'office')).toBe(true);
      expect(isPermissionEligibleForCustomRole('office.settings.read', 'tenant')).toBe(false);
      expect(isPermissionEligibleForCustomRole('office.module.read', 'office')).toBe(true);
      expect(isPermissionEligibleForCustomRole('office.module.read', 'tenant')).toBe(false);
      expect(isPermissionEligibleForCustomRole('tenant.read', 'tenant')).toBe(true);
      expect(isPermissionEligibleForCustomRole('tenant.read', 'office')).toBe(false);
      expect(isPermissionEligibleForCustomRole('shared.audit.event.read', 'tenant')).toBe(true);
      expect(isPermissionEligibleForCustomRole('shared.audit.event.read', 'office')).toBe(true);
      expect(isPermissionEligibleForCustomRole('office.ops.file.advance_stage', 'office')).toBe(
        true,
      );
      expect(isPermissionEligibleForCustomRole('office.workspace.read', 'office')).toBe(true);
      expect(isPermissionEligibleForCustomRole('tenant.owner.transfer', 'tenant')).toBe(false);
      expect(isPermissionEligibleForCustomRole('tenant.owner.manage', 'tenant')).toBe(false);
      expect(isPermissionEligibleForCustomRole('tenant.office.assign_owner', 'tenant')).toBe(false);
      expect(isPermissionEligibleForCustomRole('office.delete', 'tenant')).toBe(false);
      expect(isPermissionEligibleForCustomRole('office.owner.transfer', 'office')).toBe(false);
      expect(isPermissionEligibleForCustomRole('office.owner.manage', 'office')).toBe(false);
      expect(isPermissionEligibleForCustomRole('platform.office.manage', 'tenant')).toBe(false);
      expect(isPermissionEligibleForCustomRole('platform.office.manage', 'office')).toBe(false);
      expect(isPermissionEligibleForCustomRole('office:read', 'office')).toBe(false);
      expect(isPermissionEligibleForCustomRole('tenant:read', 'tenant')).toBe(false);
    });
  });

  describe('error cases', () => {
    it('rejects unknown, retired colon, or malformed keys', () => {
      expect(PERMISSION_CATALOG_BY_KEY.get('office.nonexistent.read')).toBeUndefined();
      expect(PERMISSION_CATALOG_BY_KEY.get('office:read')).toBeUndefined();
      expect(isPermissionEligibleForCustomRole('office.nonexistent.read', 'office')).toBe(false);
      expect(
        isPermissionEligibleForCustomRole('office.finance.requisition.teleport', 'tenant'),
      ).toBe(false);
      for (const [colonKey] of TABLE_A_MAPPING) {
        expect(PERMISSION_CATALOG_BY_KEY.get(colonKey)).toBeUndefined();
        expect(isPermissionEligibleForCustomRole(colonKey, 'tenant')).toBe(false);
        expect(isPermissionEligibleForCustomRole(colonKey, 'office')).toBe(false);
      }
    });
  });
});
