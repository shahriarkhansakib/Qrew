import { z } from 'zod';
import { UuidV7Schema } from './common.js';

/** Active atomic office module keys (8 feature modules + 8 admin-panel/config modules). */
export const ACTIVE_OFFICE_MODULE_KEYS = [
  'customers',
  'orders',
  'inventory',
  'products',
  'suppliers',
  'channels',
  'ops_files',
  'workspace_tasks',
  'office_config',
  'roles',
  'members',
  'custom_fields',
  'settings',
  'theme',
  'invoice_templates',
  'dashboard_config',
] as const;

/** Reserved module keys that cannot be granted yet. */
export const RESERVED_OFFICE_MODULE_KEYS = [
  'analytics',
  'reviews',
  'crm',
  'finances',
  'invoices',
  'expenses',
  'wallets',
  'delivery',
  'returns',
  'promotions',
  'quotations',
] as const;

export const ALL_OFFICE_MODULE_KEYS = [
  ...ACTIVE_OFFICE_MODULE_KEYS,
  ...RESERVED_OFFICE_MODULE_KEYS,
] as const;

export const OfficeModuleKeySchema = z.enum(ACTIVE_OFFICE_MODULE_KEYS);
export type OfficeModuleKey = z.infer<typeof OfficeModuleKeySchema>;

export const ReservedOfficeModuleKeySchema = z.enum(RESERVED_OFFICE_MODULE_KEYS);
export type ReservedOfficeModuleKey = z.infer<typeof ReservedOfficeModuleKeySchema>;

export const AnyOfficeModuleKeySchema = z.enum(ALL_OFFICE_MODULE_KEYS);
export type AnyOfficeModuleKey = z.infer<typeof AnyOfficeModuleKeySchema>;

/** Required dependencies for each active office module (ADR-0008). */
export const OFFICE_MODULE_DEPENDENCIES: Readonly<
  Record<OfficeModuleKey, readonly OfficeModuleKey[]>
> = {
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
};

/** Required dependencies for reserved office modules (ADR-0008). */
export const RESERVED_OFFICE_MODULE_DEPENDENCIES: Readonly<
  Record<ReservedOfficeModuleKey, readonly AnyOfficeModuleKey[]>
> = {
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
};

/** Combined dependency map across active and reserved modules. */
export const ALL_OFFICE_MODULE_DEPENDENCIES: Readonly<
  Record<AnyOfficeModuleKey, readonly AnyOfficeModuleKey[]>
> = {
  ...OFFICE_MODULE_DEPENDENCIES,
  ...RESERVED_OFFICE_MODULE_DEPENDENCIES,
};

function uniqueModuleKeys(keys: readonly OfficeModuleKey[]): boolean {
  return new Set(keys).size === keys.length;
}

const UniqueOfficeModuleKeyArraySchema = z
  .array(OfficeModuleKeySchema)
  .refine(uniqueModuleKeys, 'Module keys must be unique');

export const PlatformTenantModulesDtoSchema = z.object({
  tenantId: UuidV7Schema,
  allowModuleToggle: z.boolean(),
  granted: z.array(OfficeModuleKeySchema),
});
export type PlatformTenantModulesDto = z.infer<typeof PlatformTenantModulesDtoSchema>;

/**
 * Replaces the full `granted` module set for the tenant (when provided) and/or updates
 * `allowModuleToggle`. Callers must always send the complete desired `granted` list.
 */
export const UpdatePlatformTenantModulesRequestSchema = z
  .strictObject({
    granted: UniqueOfficeModuleKeyArraySchema.optional(),
    allowModuleToggle: z.boolean().optional(),
  })
  .refine(
    (body) => body.granted !== undefined || body.allowModuleToggle !== undefined,
    'Provide at least one property to update',
  );
export type UpdatePlatformTenantModulesRequest = z.infer<
  typeof UpdatePlatformTenantModulesRequestSchema
>;

export const PlatformOfficeModulesDtoSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  tenantGranted: z.array(OfficeModuleKeySchema),
  granted: z.array(OfficeModuleKeySchema),
  enabled: z.array(OfficeModuleKeySchema),
});
export type PlatformOfficeModulesDto = z.infer<typeof PlatformOfficeModulesDtoSchema>;

/**
 * Replaces the full `granted` (and optionally `enabled`) module set for the office.
 * Callers must always send the complete desired `granted` (and `enabled`) list.
 */
export const UpdatePlatformOfficeModulesRequestSchema = z.strictObject({
  granted: UniqueOfficeModuleKeyArraySchema,
  enabled: UniqueOfficeModuleKeyArraySchema.optional(),
});
export type UpdatePlatformOfficeModulesRequest = z.infer<
  typeof UpdatePlatformOfficeModulesRequestSchema
>;

export const OfficeConfigSettingsDtoSchema = z.object({
  officeAdminRoleManagement: z.boolean(),
});
export type OfficeConfigSettingsDto = z.infer<typeof OfficeConfigSettingsDtoSchema>;

export const UpdateOfficeConfigSettingsRequestSchema = z.strictObject({
  officeAdminRoleManagement: z.boolean(),
});
export type UpdateOfficeConfigSettingsRequest = z.infer<
  typeof UpdateOfficeConfigSettingsRequestSchema
>;
