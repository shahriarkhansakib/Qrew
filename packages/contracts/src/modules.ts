import { z } from 'zod';
import { UuidV7Schema } from './common.js';

/** Active atomic office module keys (feature modules + admin-panel/config modules). */
export const ACTIVE_OFFICE_MODULE_KEYS = [
  'clients',
  'finances',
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
  'settings',
  'theme',
  'invoice_templates',
  'dashboard_config',
  'wallets',
  'expenses',
  'invoices',
] as const;

/** Reserved module keys that cannot be granted yet. */
export const RESERVED_OFFICE_MODULE_KEYS = [
  'analytics',
  'reviews',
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
  clients: [],
  finances: ['clients'],
  orders: ['products', 'inventory', 'clients'],
  channels: ['products', 'orders'],
  suppliers: ['products'],
  ops_files: [],
  workspace_tasks: [],
  office_config: [],
  roles: ['members'],
  members: [],
  settings: [],
  theme: [],
  invoice_templates: ['invoices'],
  dashboard_config: [],
  wallets: [],
  expenses: ['wallets'],
  invoices: [],
};

/** Required dependencies for reserved office modules (ADR-0008). */
export const RESERVED_OFFICE_MODULE_DEPENDENCIES: Readonly<
  Record<ReservedOfficeModuleKey, readonly AnyOfficeModuleKey[]>
> = {
  analytics: ['orders', 'inventory'],
  reviews: ['products'],
  delivery: ['orders'],
  returns: ['orders'],
  promotions: ['orders'],
  quotations: ['clients'],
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
  granted: z.array(OfficeModuleKeySchema),
});
export type PlatformTenantModulesDto = z.infer<typeof PlatformTenantModulesDtoSchema>;

/** Replaces the full `granted` module set for the tenant; always send the complete desired list. */
export const UpdatePlatformTenantModulesRequestSchema = z.strictObject({
  granted: UniqueOfficeModuleKeyArraySchema,
});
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
 * Replaces the full `granted` and `enabled` module sets for the office. Granting does not enable:
 * callers always send both complete lists.
 */
export const UpdatePlatformOfficeModulesRequestSchema = z.strictObject({
  granted: UniqueOfficeModuleKeyArraySchema,
  enabled: UniqueOfficeModuleKeyArraySchema,
});
export type UpdatePlatformOfficeModulesRequest = z.infer<
  typeof UpdatePlatformOfficeModulesRequestSchema
>;
