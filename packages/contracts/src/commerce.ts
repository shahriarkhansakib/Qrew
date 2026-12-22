import { z } from 'zod';
import { UuidV7Schema } from './common.js';
import { Iso4217CurrencyCodeSchema } from './currency.js';
import { OfficeModuleKeySchema } from './modules.js';

export const OfficeModuleDtoSchema = z.object({
  moduleKey: OfficeModuleKeySchema,
  enabledAt: z.string(),
  /** Tenant membership id of the actor who enabled the module. */
  enabledBy: UuidV7Schema.nullable(),
});
export type OfficeModuleDto = z.infer<typeof OfficeModuleDtoSchema>;

export const OfficeModuleStateDtoSchema = z.object({
  moduleKey: OfficeModuleKeySchema,
  /** The platform granted the module to the office (an `office_module_grants` row exists). */
  granted: z.boolean(),
  /** The module is switched on for the office (an `office_modules` row exists). */
  enabled: z.boolean(),
  /** Null while the module is not enabled. */
  enabledAt: z.string().nullable(),
  /** Tenant membership id of the actor who enabled the module; null while not enabled. */
  enabledBy: UuidV7Schema.nullable(),
});
export type OfficeModuleStateDto = z.infer<typeof OfficeModuleStateDtoSchema>;

export const OfficeModulesDtoSchema = z.object({
  /** `tenants.allow_module_toggle`: when false, enabling or disabling answers 403 MODULE_TOGGLE_DISABLED. */
  allowModuleToggle: z.boolean(),
  /** `offices.office_admin_role_management`: when false, only Office Config (`office.settings.update`) may write office roles. */
  officeAdminRoleManagement: z.boolean(),
  /** One entry per active module key, so clients need no catalog of their own. */
  modules: z.array(OfficeModuleStateDtoSchema),
});
export type OfficeModulesDto = z.infer<typeof OfficeModulesDtoSchema>;

export const CommerceOfficeSettingsDtoSchema = z.object({
  /** ISO 4217 code of the office's money. */
  currency: Iso4217CurrencyCodeSchema,
  /** Number of decimal places (minor-unit exponent) of `currency` (e.g. 2 for BDT/USD, 0 for JPY). */
  minorUnits: z.number().int().min(0).max(4),
});
export type CommerceOfficeSettingsDto = z.infer<typeof CommerceOfficeSettingsDtoSchema>;

export const UpdateOfficeCurrencyRequestSchema = z.strictObject({
  currency: Iso4217CurrencyCodeSchema,
});
export type UpdateOfficeCurrencyRequest = z.infer<typeof UpdateOfficeCurrencyRequestSchema>;

export const CustomFieldEntitySchema = z.enum(['product', 'variant', 'customer', 'file']);
export type CustomFieldEntity = z.infer<typeof CustomFieldEntitySchema>;

export const CustomFieldTypeSchema = z.enum([
  'text',
  'textarea',
  'number',
  'checkbox',
  'date',
  'select',
  'multiselect',
  'url',
  'email',
  'tel',
]);
export type CustomFieldType = z.infer<typeof CustomFieldTypeSchema>;

export const CustomFieldKeySchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]{0,63}$/,
    'Field key must start with a letter and contain lowercase letters, numbers or underscores',
  );

const FieldLabelSchema = z.string().trim().min(1).max(120);
const FieldSortOrderSchema = z.number().int().min(0).max(100_000);
const FieldOptionsSchema = z
  .array(z.string().trim().min(1).max(120))
  .max(200)
  .refine((options) => new Set(options).size === options.length, 'Options must be unique');

export const CreateFieldDefinitionRequestSchema = z.strictObject({
  entity: CustomFieldEntitySchema,
  key: CustomFieldKeySchema,
  label: FieldLabelSchema,
  type: CustomFieldTypeSchema,
  required: z.boolean().default(false),
  /** Required for select and multiselect, not allowed for other types. */
  options: FieldOptionsSchema.optional(),
  sortOrder: FieldSortOrderSchema.default(0),
});
export type CreateFieldDefinitionRequest = z.infer<typeof CreateFieldDefinitionRequestSchema>;

/** `entity`, `key` and `type` are immutable, so sending one is a validation error. */
export const UpdateFieldDefinitionRequestSchema = z
  .strictObject({
    label: FieldLabelSchema.optional(),
    required: z.boolean().optional(),
    options: FieldOptionsSchema.optional(),
    sortOrder: FieldSortOrderSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one property to update');
export type UpdateFieldDefinitionRequest = z.infer<typeof UpdateFieldDefinitionRequestSchema>;

export const ListFieldDefinitionsQuerySchema = z.object({
  entity: CustomFieldEntitySchema.optional(),
});

export const FieldDefinitionDtoSchema = z.object({
  id: UuidV7Schema,
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  entity: CustomFieldEntitySchema,
  key: z.string(),
  label: z.string(),
  type: CustomFieldTypeSchema,
  required: z.boolean(),
  options: z.array(z.string()),
  sortOrder: z.number().int(),
  retiredAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FieldDefinitionDto = z.infer<typeof FieldDefinitionDtoSchema>;

export const TodayOrdersByStatusDtoSchema = z.object({
  pending: z.number().int().nonnegative(),
  confirmed: z.number().int().nonnegative(),
  shipped: z.number().int().nonnegative(),
  delivered: z.number().int().nonnegative(),
  cancelled: z.number().int().nonnegative(),
});
export type TodayOrdersByStatusDto = z.infer<typeof TodayOrdersByStatusDtoSchema>;

export const TodayOrdersBySourceDtoSchema = z.object({
  web: z.number().int().nonnegative(),
  admin: z.number().int().nonnegative(),
});
export type TodayOrdersBySourceDto = z.infer<typeof TodayOrdersBySourceDtoSchema>;

export const OfficeSummaryDtoSchema = z.object({
  /** IANA time zone used to compute "today" boundaries (defaults to `Asia/Dhaka`). */
  timeZone: z.string(),
  /**
   * Orders created "today" in the office's time zone (default `Asia/Dhaka`), grouped by status.
   * Omitted without `office.commerce.order.read`.
   */
  todayOrdersByStatus: TodayOrdersByStatusDtoSchema.optional(),
  /**
   * Total currently pending orders in this office.
   * Omitted without `office.commerce.order.read`.
   */
  pendingOrders: z.number().int().nonnegative().optional(),
  /**
   * Orders created "today" in the office's time zone (default `Asia/Dhaka`), grouped by source.
   * Omitted without `office.commerce.order.read`.
   */
  todayOrdersBySource: TodayOrdersBySourceDtoSchema.optional(),
  /**
   * Active variants whose `stockOnHand <= lowStockThreshold`.
   * Omitted without `office.commerce.stock.read`.
   */
  lowStockVariantCount: z.number().int().nonnegative().optional(),
});
export type OfficeSummaryDto = z.infer<typeof OfficeSummaryDtoSchema>;
