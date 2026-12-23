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
 * An office's own labels override these defaults; labels do not inherit between tenant and office.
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
  finances: {
    nav: 'Finances',
    singular: 'Ledger',
    plural: 'Ledgers',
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
  settings: { nav: 'Settings' },
  theme: { nav: 'Theme' },
  invoice_templates: { nav: 'Invoice Templates' },
  dashboard_config: { nav: 'Dashboard' },
  wallets: { nav: 'Wallets', singular: 'Wallet', plural: 'Wallets' },
  expenses: { nav: 'Expenses', singular: 'Expense', plural: 'Expenses' },
  invoices: { nav: 'Invoices', singular: 'Invoice', plural: 'Invoices' },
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
const FinancesLabelsSchema = buildLabelsSchema(
  Object.keys(MODULE_LABEL_DEFAULTS.finances) as Array<keyof typeof MODULE_LABEL_DEFAULTS.finances>,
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
const WalletsLabelsSchema = buildLabelsSchema(
  Object.keys(MODULE_LABEL_DEFAULTS.wallets) as Array<keyof typeof MODULE_LABEL_DEFAULTS.wallets>,
);
const ExpensesLabelsSchema = buildLabelsSchema(
  Object.keys(MODULE_LABEL_DEFAULTS.expenses) as Array<keyof typeof MODULE_LABEL_DEFAULTS.expenses>,
);
const InvoicesLabelsSchema = buildLabelsSchema(
  Object.keys(MODULE_LABEL_DEFAULTS.invoices) as Array<keyof typeof MODULE_LABEL_DEFAULTS.invoices>,
);
const NavOnlyLabelsSchema = buildLabelsSchema(['nav'] as const);

export const MODULE_LABELS_SCHEMAS = {
  orders: OrdersLabelsSchema,
  products: ProductsLabelsSchema,
  inventory: InventoryLabelsSchema,
  clients: ClientsLabelsSchema,
  finances: FinancesLabelsSchema,
  suppliers: SuppliersLabelsSchema,
  channels: ChannelsLabelsSchema,
  ops_files: OpsFilesLabelsSchema,
  workspace_tasks: WorkspaceTasksLabelsSchema,
  office_config: NavOnlyLabelsSchema,
  roles: NavOnlyLabelsSchema,
  members: NavOnlyLabelsSchema,
  settings: NavOnlyLabelsSchema,
  theme: NavOnlyLabelsSchema,
  invoice_templates: NavOnlyLabelsSchema,
  dashboard_config: NavOnlyLabelsSchema,
  wallets: WalletsLabelsSchema,
  expenses: ExpensesLabelsSchema,
  invoices: InvoicesLabelsSchema,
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
export const FinancesModuleConfigSchema = z.strictObject({
  labels: FinancesLabelsSchema.optional(),
  /** Money-receipt numbers (scope `payments`); the default format is `MR-{SEQ:4}`. */
  numbering: ModuleNumberingConfigSchema.optional(),
});
export type FinancesModuleConfig = z.infer<typeof FinancesModuleConfigSchema>;
export const SuppliersModuleConfigSchema = z.strictObject({
  labels: SuppliersLabelsSchema.optional(),
});
export const ChannelsModuleConfigSchema = z.strictObject({
  labels: ChannelsLabelsSchema.optional(),
});
export const OpsFilesModuleConfigSchema = z.strictObject({
  labels: OpsFilesLabelsSchema.optional(),
  numbering: ModuleNumberingConfigSchema.optional(),
});
export type OpsFilesModuleConfig = z.infer<typeof OpsFilesModuleConfigSchema>;
export const WorkspaceTasksModuleConfigSchema = z.strictObject({
  labels: WorkspaceTasksLabelsSchema.optional(),
});
/** `numbering` formats requisition numbers (default `REQ-{SEQ:4}`). */
export const WalletsModuleConfigSchema = z.strictObject({
  labels: WalletsLabelsSchema.optional(),
  numbering: ModuleNumberingConfigSchema.optional(),
});
export type WalletsModuleConfig = z.infer<typeof WalletsModuleConfigSchema>;
/** `numbering` formats expense numbers (default `EXP-{SEQ:4}`). */
export const ExpensesModuleConfigSchema = z.strictObject({
  labels: ExpensesLabelsSchema.optional(),
  numbering: ModuleNumberingConfigSchema.optional(),
});
export type ExpensesModuleConfig = z.infer<typeof ExpensesModuleConfigSchema>;
/** Numbering is set per invoice template, not here. */
export const InvoicesModuleConfigSchema = z.strictObject({
  labels: InvoicesLabelsSchema.optional(),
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
  finances: FinancesModuleConfigSchema,
  suppliers: SuppliersModuleConfigSchema,
  channels: ChannelsModuleConfigSchema,
  ops_files: OpsFilesModuleConfigSchema,
  workspace_tasks: WorkspaceTasksModuleConfigSchema,
  office_config: NavOnlyModuleConfigSchema,
  roles: NavOnlyModuleConfigSchema,
  members: NavOnlyModuleConfigSchema,
  settings: NavOnlyModuleConfigSchema,
  theme: NavOnlyModuleConfigSchema,
  invoice_templates: NavOnlyModuleConfigSchema,
  dashboard_config: NavOnlyModuleConfigSchema,
  wallets: WalletsModuleConfigSchema,
  expenses: ExpensesModuleConfigSchema,
  invoices: InvoicesModuleConfigSchema,
};

export function parseModuleConfig(moduleKey: 'orders', raw: unknown): OrdersModuleConfig;
export function parseModuleConfig(moduleKey: 'inventory', raw: unknown): InventoryModuleConfig;
export function parseModuleConfig(moduleKey: 'ops_files', raw: unknown): OpsFilesModuleConfig;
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
  finances: FinancesLabelsSchema.optional(),
  suppliers: SuppliersLabelsSchema.optional(),
  channels: ChannelsLabelsSchema.optional(),
  ops_files: OpsFilesLabelsSchema.optional(),
  workspace_tasks: WorkspaceTasksLabelsSchema.optional(),
  office_config: NavOnlyLabelsSchema.optional(),
  roles: NavOnlyLabelsSchema.optional(),
  members: NavOnlyLabelsSchema.optional(),
  settings: NavOnlyLabelsSchema.optional(),
  theme: NavOnlyLabelsSchema.optional(),
  invoice_templates: NavOnlyLabelsSchema.optional(),
  dashboard_config: NavOnlyLabelsSchema.optional(),
  wallets: WalletsLabelsSchema.optional(),
  expenses: ExpensesLabelsSchema.optional(),
  invoices: InvoicesLabelsSchema.optional(),
});
export type TenantLabelsMap = z.infer<typeof TenantLabelsMapSchema>;

function mergeLabelsOverDefaults(
  overrides: Readonly<Record<string, Readonly<Record<string, string>> | undefined>>,
): Record<OfficeModuleKey, Record<string, string>> {
  const result = {} as Record<OfficeModuleKey, Record<string, string>>;
  for (const moduleKey of ACTIVE_OFFICE_MODULE_KEYS) {
    const defaults = MODULE_LABEL_DEFAULTS[moduleKey];
    const own = overrides[moduleKey] ?? {};
    const merged: Record<string, string> = {};
    for (const [labelKey, defaultValue] of Object.entries(defaults)) {
      merged[labelKey] = own[labelKey] ?? defaultValue;
    }
    result[moduleKey] = merged;
  }
  return result;
}

/** An office's effective labels: its own labels over Qrew defaults. No tenant layer. */
export function resolveEffectiveOfficeLabels(input: {
  readonly officeLabelsByModule: Readonly<
    Record<string, Readonly<Record<string, string>> | undefined>
  >;
}): Record<OfficeModuleKey, Record<string, string>> {
  return mergeLabelsOverDefaults(input.officeLabelsByModule);
}

/** The tenant interface's labels: the tenant's own labels over Qrew defaults. */
export function resolveTenantLabels(input: {
  readonly tenantLabels: Readonly<Record<string, Readonly<Record<string, string>> | undefined>>;
}): Record<OfficeModuleKey, Record<string, string>> {
  return mergeLabelsOverDefaults(input.tenantLabels);
}

/** Structure words a platform admin can rename for a tenant (canonical word stays `member`). */
export const STRUCTURE_TERM_KEYS = ['tenant', 'office', 'member'] as const;
export type StructureTermKey = (typeof STRUCTURE_TERM_KEYS)[number];

export const StructureTermSchema = z.strictObject({
  singular: LabelValueSchema,
  plural: LabelValueSchema,
});
export type StructureTerm = z.infer<typeof StructureTermSchema>;

export const STRUCTURE_TERM_DEFAULTS: Readonly<Record<StructureTermKey, StructureTerm>> = {
  tenant: { singular: 'Tenant', plural: 'Tenants' },
  office: { singular: 'Office', plural: 'Offices' },
  member: { singular: 'Member', plural: 'Members' },
};

/** Stored overrides: any subset of the structure words. */
export const TenantTermsSchema = z.strictObject({
  tenant: StructureTermSchema.optional(),
  office: StructureTermSchema.optional(),
  member: StructureTermSchema.optional(),
});
export type TenantTerms = z.infer<typeof TenantTermsSchema>;

export const EffectiveTermsSchema = z.strictObject({
  tenant: StructureTermSchema,
  office: StructureTermSchema,
  member: StructureTermSchema,
});
export type EffectiveTerms = z.infer<typeof EffectiveTermsSchema>;

/** Structure words with stored overrides over the defaults. */
export function resolveStructureTerms(overrides: TenantTerms | undefined): EffectiveTerms {
  return {
    tenant: overrides?.tenant ?? STRUCTURE_TERM_DEFAULTS.tenant,
    office: overrides?.office ?? STRUCTURE_TERM_DEFAULTS.office,
    member: overrides?.member ?? STRUCTURE_TERM_DEFAULTS.member,
  };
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
  terms: TenantTermsSchema,
  version: z.number().int().min(0),
  updatedAt: z.string().nullable(),
  updatedBy: UuidV7Schema.nullable(),
});
export type TenantLabelsDto = z.infer<typeof TenantLabelsDtoSchema>;

export const UpdateTenantLabelsRequestSchema = z.strictObject({
  expectedVersion: z.number().int().min(0),
  labels: TenantLabelsMapSchema,
  /** Omitted leaves the stored structure words unchanged; present replaces them. */
  terms: TenantTermsSchema.optional(),
});
export type UpdateTenantLabelsRequest = z.infer<typeof UpdateTenantLabelsRequestSchema>;

export const EffectiveOfficeLabelsDtoSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  labels: z.partialRecord(OfficeModuleKeySchema, z.record(z.string(), z.string())),
  terms: EffectiveTermsSchema,
});
export type EffectiveOfficeLabelsDto = z.infer<typeof EffectiveOfficeLabelsDtoSchema>;

/** What the tenant interface reads: the tenant's module labels and structure words, over defaults. */
export const TenantInterfaceLabelsDtoSchema = z.object({
  tenantId: UuidV7Schema,
  labels: z.partialRecord(OfficeModuleKeySchema, z.record(z.string(), z.string())),
  terms: EffectiveTermsSchema,
});
export type TenantInterfaceLabelsDto = z.infer<typeof TenantInterfaceLabelsDtoSchema>;

export const MODULE_SECTION_KEYS = [
  'labels',
  'defaults',
  'numbering',
  'payment_methods',
  'stages',
  'categories',
  'custom_fields',
  'currency',
] as const;

export const ModuleSectionKeySchema = z.enum(MODULE_SECTION_KEYS);
export type ModuleSectionKey = z.infer<typeof ModuleSectionKeySchema>;

/** Setup sections belonging to each office module (aligned with existing schemas & routes). */
export const MODULE_SECTIONS: Readonly<Record<OfficeModuleKey, readonly ModuleSectionKey[]>> = {
  orders: ['labels', 'defaults', 'numbering'],
  inventory: ['labels', 'defaults'],
  products: ['labels', 'custom_fields'],
  clients: ['labels', 'custom_fields'],
  finances: ['labels', 'numbering', 'payment_methods'],
  suppliers: ['labels'],
  channels: ['labels'],
  ops_files: ['labels', 'numbering', 'stages', 'custom_fields'],
  workspace_tasks: ['labels'],
  office_config: ['labels'],
  roles: ['labels'],
  members: ['labels'],
  settings: ['labels', 'currency'],
  theme: ['labels'],
  invoice_templates: ['labels'],
  dashboard_config: ['labels'],
  wallets: ['labels', 'numbering'],
  expenses: ['labels', 'numbering', 'categories'],
  invoices: ['labels'],
};

export const OfficeModuleSectionSwitchesDtoSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  moduleKey: OfficeModuleKeySchema,
  sections: z.partialRecord(ModuleSectionKeySchema, z.boolean()),
  version: z.number().int().min(0),
  updatedAt: z.string().nullable(),
  updatedBy: UuidV7Schema.nullable(),
});
export type OfficeModuleSectionSwitchesDto = z.infer<typeof OfficeModuleSectionSwitchesDtoSchema>;

export const UpdateOfficeModuleSectionSwitchesRequestSchema = z.strictObject({
  expectedVersion: z.number().int().min(0),
  sections: z.partialRecord(ModuleSectionKeySchema, z.boolean()),
});
export type UpdateOfficeModuleSectionSwitchesRequest = z.infer<
  typeof UpdateOfficeModuleSectionSwitchesRequestSchema
>;

export const ClientOfficeConfigSectionsDtoSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  officeConfigEnabled: z.boolean(),
  modules: z.array(
    z.object({
      moduleKey: OfficeModuleKeySchema,
      sections: z.partialRecord(ModuleSectionKeySchema, z.boolean()),
    }),
  ),
});
export type ClientOfficeConfigSectionsDto = z.infer<typeof ClientOfficeConfigSectionsDtoSchema>;
