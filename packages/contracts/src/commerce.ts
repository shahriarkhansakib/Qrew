import { z } from 'zod';
import { UuidV7Schema } from './common.js';

export const OfficeModuleKeySchema = z.enum(['commerce']);
export type OfficeModuleKey = z.infer<typeof OfficeModuleKeySchema>;

export const OfficeModuleDtoSchema = z.object({
  moduleKey: OfficeModuleKeySchema,
  enabledAt: z.string(),
  /** Tenant membership id of the actor who enabled the module. */
  enabledBy: UuidV7Schema.nullable(),
});
export type OfficeModuleDto = z.infer<typeof OfficeModuleDtoSchema>;

export const CommerceOfficeSettingsDtoSchema = z.object({
  /** ISO 4217 code of the office's money. Set when the office is created, never changed. */
  currency: z.string().regex(/^[A-Z]{3}$/),
});
export type CommerceOfficeSettingsDto = z.infer<typeof CommerceOfficeSettingsDtoSchema>;

export const CustomFieldEntitySchema = z.enum(['product', 'variant', 'customer']);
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
