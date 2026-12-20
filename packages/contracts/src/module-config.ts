import { z } from 'zod';
import { MAX_STOCK } from './commerce-products.js';
import { UuidV7Schema } from './common.js';
import {
  ACTIVE_OFFICE_MODULE_KEYS,
  type OfficeModuleKey,
  OfficeModuleKeySchema,
} from './modules.js';
import {
  NumberFormatSchema,
  NumberResetPeriodSchema,
  numberResetProblem,
  parseNumberFormat,
} from './numbering.js';

export const LabelValueSchema = z.string().trim().min(1).max(80);

/**
 * Default English labels per active module.
 * Office labels override tenant labels, which override these defaults.
 */
export const MODULE_LABEL_DEFAULTS = {
  orders: {
    nav: 'Orders',
    singular: 'Order',
    plural: 'Orders',
    'status.pending': 'Pending',
    'status.confirmed': 'Confirmed',
    'status.shipped': 'Shipped',
    'status.delivered': 'Delivered',
    'status.cancelled': 'Cancelled',
  },
  products: {
    nav: 'Products',
    singular: 'Product',
    plural: 'Products',
  },
  inventory: {
    nav: 'Inventory',
    singular: 'Stock Item',
    plural: 'Inventory',
  },
  clients: {
    nav: 'Clients',
    singular: 'Client',
    plural: 'Clients',
  },
  suppliers: {
    nav: 'Suppliers',
    singular: 'Supplier',
    plural: 'Suppliers',
  },
  channels: {
    nav: 'Channels',
    singular: 'Channel',
    plural: 'Channels',
  },
  ops_files: {
    nav: 'Files',
    singular: 'File',
    plural: 'Files',
  },
  workspace_tasks: {
    nav: 'Tasks',
    singular: 'Task',
    plural: 'Tasks',
  },
  office_config: { nav: 'Office Config' },
  roles: { nav: 'Roles' },
  members: { nav: 'Members' },
  custom_fields: { nav: 'Custom Fields' },
  settings: { nav: 'Settings' },
  theme: { nav: 'Theme' },
  invoice_templates: { nav: 'Invoice Templates' },
  dashboard_config: { nav: 'Dashboard' },
} as const satisfies Record<OfficeModuleKey, Readonly<Record<string, string>>>;

function buildLabelsSchema<TKeys extends readonly string[]>(keys: TKeys) {
  const shape: Record<string, z.ZodOptional<typeof LabelValueSchema>> = {};
  for (const key of keys) {
    shape[key] = LabelValueSchema.optional();
  }
  return z.strictObject(shape);
}

const OrdersLabelsSchema = buildLabelsSchema(
  Object.keys(MODULE_LABEL_DEFAULTS.orders) as Array<keyof typeof MODULE_LABEL_DEFAULTS.orders>,
);
const ProductsLabelsSchema = buildLabelsSchema(
  Object.keys(MODULE_LABEL_DEFAULTS.products) as Array<keyof typeof MODULE_LABEL_DEFAULTS.products>,
);
const InventoryLabelsSchema = buildLabelsSchema(
  Object.keys(MODULE_LABEL_DEFAULTS.inventory) as Array<
    keyof typeof MODULE_LABEL_DEFAULTS.inventory
  >,
);
const ClientsLabelsSchema = buildLabelsSchema(
  Object.keys(MODULE_LABEL_DEFAULTS.clients) as Array<keyof typeof MODULE_LABEL_DEFAULTS.clients>,
);
const SuppliersLabelsSchema = buildLabelsSchema(
  Object.keys(MODULE_LABEL_DEFAULTS.suppliers) as Array<
    keyof typeof MODULE_LABEL_DEFAULTS.suppliers
  >,
);
const ChannelsLabelsSchema = buildLabelsSchema(
  Object.keys(MODULE_LABEL_DEFAULTS.channels) as Array<keyof typeof MODULE_LABEL_DEFAULTS.channels>,
);
const OpsFilesLabelsSchema = buildLabelsSchema(
  Object.keys(MODULE_LABEL_DEFAULTS.ops_files) as Array<
    keyof typeof MODULE_LABEL_DEFAULTS.ops_files
  >,
);
const WorkspaceTasksLabelsSchema = buildLabelsSchema(
  Object.keys(MODULE_LABEL_DEFAULTS.workspace_tasks) as Array<
    keyof typeof MODULE_LABEL_DEFAULTS.workspace_tasks
  >,
);
const NavOnlyLabelsSchema = buildLabelsSchema(['nav'] as const);

export const MODULE_LABELS_SCHEMAS = {
  orders: OrdersLabelsSchema,
  products: ProductsLabelsSchema,
  inventory: InventoryLabelsSchema,
  clients: ClientsLabelsSchema,
  suppliers: SuppliersLabelsSchema,
  channels: ChannelsLabelsSchema,
  ops_files: OpsFilesLabelsSchema,
  workspace_tasks: WorkspaceTasksLabelsSchema,
  office_config: NavOnlyLabelsSchema,
  roles: NavOnlyLabelsSchema,
  members: NavOnlyLabelsSchema,
  custom_fields: NavOnlyLabelsSchema,
  settings: NavOnlyLabelsSchema,
  theme: NavOnlyLabelsSchema,
  invoice_templates: NavOnlyLabelsSchema,
  dashboard_config: NavOnlyLabelsSchema,
} as const satisfies Record<OfficeModuleKey, z.ZodType>;

/**
 * Numbering settings for a module. `prefix` alone keeps the legacy `PREFIX-1001` style;
 * `format` (tokens, see `numbering.ts`) and `resetPeriod` use the shared numbering service.
 */
export const ModuleNumberingConfigSchema = z
  .strictObject({
    prefix: z
      .string()
      .trim()
      .max(16)
      .regex(/^[A-Za-z0-9_-]*$/, 'Prefix may contain letters, numbers, hyphens, or underscores')
      .optional(),
    format: NumberFormatSchema.optional(),
    resetPeriod: NumberResetPeriodSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.format || !value.resetPeriod) {
      return;
    }
    const parsed = parseNumberFormat(value.format);
    const problem = parsed.ok ? numberResetProblem(parsed.parts, value.resetPeriod) : null;
    if (problem) {
      ctx.addIssue({ code: 'custom', path: ['resetPeriod'], message: problem });
    }
  });
export type ModuleNumberingConfig = z.infer<typeof ModuleNumberingConfigSchema>;

/** Format a sequential record number using an office's module numbering config. */
export function formatModuleNumber(seq: number, numbering?: { readonly prefix?: string }): string {
  const prefix = numbering?.prefix;
  if (!prefix) {
    return `#${seq}`;
  }
  if (
    prefix.endsWith('-') ||
    prefix.endsWith('_') ||
    prefix.endsWith('/') ||
    prefix.endsWith('#')
  ) {
    return `${prefix}${seq}`;
  }
  return `${prefix}-${seq}`;
}

export const OrdersModuleConfigSchema = z.strictObject({
  labels: OrdersLabelsSchema.optional(),
  numbering: ModuleNumberingConfigSchema.optional(),
  defaultDeliveryFeeMinor: z.number().int().min(0).max(1_000_000_000).optional(),
});
export type OrdersModuleConfig = z.infer<typeof OrdersModuleConfigSchema>;

export const InventoryModuleConfigSchema = z.strictObject({
  labels: InventoryLabelsSchema.optional(),
  defaultLowStockThreshold: z.number().int().min(0).max(MAX_STOCK).optional(),
});
export type InventoryModuleConfig = z.infer<typeof InventoryModuleConfigSchema>;

export const ProductsModuleConfigSchema = z.strictObject({
  labels: ProductsLabelsSchema.optional(),
});
export const ClientsModuleConfigSchema = z.strictObject({
  labels: ClientsLabelsSchema.optional(),
});
export const SuppliersModuleConfigSchema = z.strictObject({
  labels: SuppliersLabelsSchema.optional(),
});
export const ChannelsModuleConfigSchema = z.strictObject({
  labels: ChannelsLabelsSchema.optional(),
});
export const OpsFilesModuleConfigSchema = z.strictObject({
  labels: OpsFilesLabelsSchema.optional(),
});
export const WorkspaceTasksModuleConfigSchema = z.strictObject({
  labels: WorkspaceTasksLabelsSchema.optional(),
});
export const NavOnlyModuleConfigSchema = z.strictObject({
  labels: NavOnlyLabelsSchema.optional(),
});

/** Per-module strict config schemas (reject unknown keys). */
export const MODULE_CONFIG_SCHEMAS: Readonly<Record<OfficeModuleKey, z.ZodType>> = {
  orders: OrdersModuleConfigSchema,
  inventory: InventoryModuleConfigSchema,
  products: ProductsModuleConfigSchema,
  clients: ClientsModuleConfigSchema,
  suppliers: SuppliersModuleConfigSchema,
  channels: ChannelsModuleConfigSchema,
  ops_files: OpsFilesModuleConfigSchema,
  workspace_tasks: WorkspaceTasksModuleConfigSchema,
  office_config: NavOnlyModuleConfigSchema,
  roles: NavOnlyModuleConfigSchema,
  members: NavOnlyModuleConfigSchema,
  custom_fields: NavOnlyModuleConfigSchema,
  settings: NavOnlyModuleConfigSchema,
  theme: NavOnlyModuleConfigSchema,
  invoice_templates: NavOnlyModuleConfigSchema,
  dashboard_config: NavOnlyModuleConfigSchema,
};

export function parseModuleConfig(moduleKey: 'orders', raw: unknown): OrdersModuleConfig;
export function parseModuleConfig(moduleKey: 'inventory', raw: unknown): InventoryModuleConfig;
export function parseModuleConfig(
  moduleKey: OfficeModuleKey,
  raw: unknown,
): Record<string, unknown>;
export function parseModuleConfig(
  moduleKey: OfficeModuleKey,
  raw: unknown,
): Record<string, unknown> {
  return MODULE_CONFIG_SCHEMAS[moduleKey].parse(raw) as Record<string, unknown>;
}

export const TenantLabelsMapSchema = z.strictObject({
  orders: OrdersLabelsSchema.optional(),
  products: ProductsLabelsSchema.optional(),
  inventory: InventoryLabelsSchema.optional(),
  clients: ClientsLabelsSchema.optional(),
  suppliers: SuppliersLabelsSchema.optional(),
  channels: ChannelsLabelsSchema.optional(),
  ops_files: OpsFilesLabelsSchema.optional(),
  workspace_tasks: WorkspaceTasksLabelsSchema.optional(),
  office_config: NavOnlyLabelsSchema.optional(),
  roles: NavOnlyLabelsSchema.optional(),
  members: NavOnlyLabelsSchema.optional(),
  custom_fields: NavOnlyLabelsSchema.optional(),
  settings: NavOnlyLabelsSchema.optional(),
  theme: NavOnlyLabelsSchema.optional(),
  invoice_templates: NavOnlyLabelsSchema.optional(),
  dashboard_config: NavOnlyLabelsSchema.optional(),
});
export type TenantLabelsMap = z.infer<typeof TenantLabelsMapSchema>;

/** Merge labels with precedence: office -> tenant -> Qrew defaults. */
export function resolveEffectiveOfficeLabels(input: {
  readonly tenantLabels: Readonly<Record<string, Readonly<Record<string, string>> | undefined>>;
  readonly officeLabelsByModule: Readonly<
    Record<string, Readonly<Record<string, string>> | undefined>
  >;
}): Record<OfficeModuleKey, Record<string, string>> {
  const result = {} as Record<OfficeModuleKey, Record<string, string>>;
  for (const moduleKey of ACTIVE_OFFICE_MODULE_KEYS) {
    const defaults = MODULE_LABEL_DEFAULTS[moduleKey];
    const tenant = input.tenantLabels[moduleKey] ?? {};
    const office = input.officeLabelsByModule[moduleKey] ?? {};
    const merged: Record<string, string> = {};
    for (const [labelKey, defaultValue] of Object.entries(defaults)) {
      const officeVal = office[labelKey];
      const tenantVal = tenant[labelKey];
      merged[labelKey] = officeVal ?? tenantVal ?? defaultValue;
    }
    result[moduleKey] = merged;
  }
  return result;
}

export const OfficeModuleConfigDtoSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  moduleKey: OfficeModuleKeySchema,
  config: z.record(z.string(), z.unknown()),
  version: z.number().int().min(0),
  updatedAt: z.string().nullable(),
  updatedBy: UuidV7Schema.nullable(),
});
export type OfficeModuleConfigDto = z.infer<typeof OfficeModuleConfigDtoSchema>;

export const UpdateOfficeModuleConfigRequestSchema = z.strictObject({
  expectedVersion: z.number().int().min(0),
  config: z.record(z.string(), z.unknown()),
});
export type UpdateOfficeModuleConfigRequest = z.infer<typeof UpdateOfficeModuleConfigRequestSchema>;

export const TenantLabelsDtoSchema = z.object({
  tenantId: UuidV7Schema,
  labels: TenantLabelsMapSchema,
  version: z.number().int().min(0),
  updatedAt: z.string().nullable(),
  updatedBy: UuidV7Schema.nullable(),
});
export type TenantLabelsDto = z.infer<typeof TenantLabelsDtoSchema>;

export const UpdateTenantLabelsRequestSchema = z.strictObject({
  expectedVersion: z.number().int().min(0),
  labels: TenantLabelsMapSchema,
});
export type UpdateTenantLabelsRequest = z.infer<typeof UpdateTenantLabelsRequestSchema>;

export const EffectiveOfficeLabelsDtoSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  labels: z.record(OfficeModuleKeySchema, z.record(z.string(), z.string())),
});
export type EffectiveOfficeLabelsDto = z.infer<typeof EffectiveOfficeLabelsDtoSchema>;
