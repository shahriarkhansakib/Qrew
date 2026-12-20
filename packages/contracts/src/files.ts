import { z } from 'zod';
import { CustomFieldKeySchema } from './commerce.js';
import { createPaginatedResponseSchema, PaginationQuerySchema, UuidV7Schema } from './common.js';

export const FileLifecycleSchema = z.enum(['open', 'completed', 'cancelled']);
export type FileLifecycle = z.infer<typeof FileLifecycleSchema>;

export const FileLifecycleFilterSchema = z.enum(['open', 'completed', 'cancelled', 'archived']);
export type FileLifecycleFilter = z.infer<typeof FileLifecycleFilterSchema>;

export const FileStageKeySchema = z
  .string()
  .trim()
  .regex(
    /^[a-z][a-z0-9_-]{0,63}$/,
    'Stage key must start with a letter and contain lowercase letters, numbers, hyphens or underscores',
  );

const StageNameSchema = z.string().trim().min(1).max(120);
const StageColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex color')
  .nullable();

const FileTitleSchema = z.string().trim().min(1).max(200);
const MoveNoteSchema = z.string().trim().min(1).max(500);
const CustomFieldsSchema = z.record(z.string(), z.unknown());

export const FileStageDtoSchema = z.object({
  id: UuidV7Schema,
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  key: z.string(),
  name: z.string(),
  color: z.string().nullable(),
  position: z.number().int().nonnegative(),
  retiredAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FileStageDto = z.infer<typeof FileStageDtoSchema>;

export const CreateFileStageRequestSchema = z.strictObject({
  key: FileStageKeySchema,
  name: StageNameSchema,
  color: StageColorSchema.default(null),
  position: z.number().int().min(0).max(100_000).optional(),
});
export type CreateFileStageRequest = z.infer<typeof CreateFileStageRequestSchema>;

export const UpdateFileStageRequestSchema = z
  .strictObject({
    name: StageNameSchema.optional(),
    color: StageColorSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one property to update');
export type UpdateFileStageRequest = z.infer<typeof UpdateFileStageRequestSchema>;

export const ReorderFileStagesRequestSchema = z.strictObject({
  stageIds: z
    .array(UuidV7Schema)
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, 'Stage IDs must be unique'),
});
export type ReorderFileStagesRequest = z.infer<typeof ReorderFileStagesRequestSchema>;

export const FileStageTransitionDtoSchema = z.object({
  id: UuidV7Schema,
  fromStageId: UuidV7Schema,
  toStageId: UuidV7Schema,
  createdAt: z.string(),
});
export type FileStageTransitionDto = z.infer<typeof FileStageTransitionDtoSchema>;

export const ReplaceFileStageTransitionsRequestSchema = z.strictObject({
  transitions: z.array(
    z.strictObject({
      fromStageId: UuidV7Schema,
      toStageId: UuidV7Schema,
    }),
  ),
});
export type ReplaceFileStageTransitionsRequest = z.infer<
  typeof ReplaceFileStageTransitionsRequestSchema
>;

export const FileStageRequiredFieldDtoSchema = z.object({
  id: UuidV7Schema,
  stageId: UuidV7Schema,
  fieldKey: z.string(),
  createdAt: z.string(),
});
export type FileStageRequiredFieldDto = z.infer<typeof FileStageRequiredFieldDtoSchema>;

export const SetStageRequiredFieldsRequestSchema = z.strictObject({
  fieldKeys: z
    .array(CustomFieldKeySchema)
    .refine((keys) => new Set(keys).size === keys.length, 'Field keys must be unique'),
});
export type SetStageRequiredFieldsRequest = z.infer<typeof SetStageRequiredFieldsRequestSchema>;

export const FileWorkflowDtoSchema = z.object({
  stages: z.array(FileStageDtoSchema),
  transitions: z.array(FileStageTransitionDtoSchema),
  requiredFields: z.array(FileStageRequiredFieldDtoSchema),
});
export type FileWorkflowDto = z.infer<typeof FileWorkflowDtoSchema>;

export const FileDtoSchema = z.object({
  id: UuidV7Schema,
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  number: z.number().int().positive(),
  displayNumber: z.string(),
  title: z.string(),
  clientId: UuidV7Schema.nullable(),
  clientName: z.string().nullable(),
  stageId: UuidV7Schema,
  stageName: z.string(),
  lifecycle: FileLifecycleSchema,
  fields: CustomFieldsSchema,
  createdBy: UuidV7Schema.nullable(),
  completedAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FileDto = z.infer<typeof FileDtoSchema>;

export const FileListDtoSchema = createPaginatedResponseSchema(FileDtoSchema);
export type FileListDto = z.infer<typeof FileListDtoSchema>;

export const ListFilesQuerySchema = PaginationQuerySchema.extend({
  stageId: UuidV7Schema.optional(),
  lifecycle: FileLifecycleFilterSchema.optional(),
  includeArchived: z.coerce.boolean().default(false),
  clientId: UuidV7Schema.optional(),
  search: z.string().trim().max(200).optional(),
});
export type ListFilesQuery = z.infer<typeof ListFilesQuerySchema>;

export const CreateFileRequestSchema = z.strictObject({
  title: FileTitleSchema,
  clientId: UuidV7Schema.nullable().default(null),
  stageId: UuidV7Schema.optional(),
  fields: CustomFieldsSchema.default({}),
});
export type CreateFileRequest = z.infer<typeof CreateFileRequestSchema>;

export const UpdateFileRequestSchema = z
  .strictObject({
    title: FileTitleSchema.optional(),
    clientId: UuidV7Schema.nullable().optional(),
    fields: CustomFieldsSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one property to update');
export type UpdateFileRequest = z.infer<typeof UpdateFileRequestSchema>;

export const MoveFileStageRequestSchema = z.strictObject({
  toStageId: UuidV7Schema,
  note: MoveNoteSchema.nullable().optional(),
  fields: CustomFieldsSchema.optional(),
});
export type MoveFileStageRequest = z.infer<typeof MoveFileStageRequestSchema>;

export const FileStageHistoryEntryDtoSchema = z.object({
  id: UuidV7Schema,
  fileId: UuidV7Schema,
  fromStageId: UuidV7Schema.nullable(),
  fromStageName: z.string().nullable(),
  toStageId: UuidV7Schema,
  toStageName: z.string(),
  movedBy: UuidV7Schema.nullable(),
  note: z.string().nullable(),
  fieldsSnapshot: CustomFieldsSchema,
  movedAt: z.string(),
});
export type FileStageHistoryEntryDto = z.infer<typeof FileStageHistoryEntryDtoSchema>;

export const FileStageHistoryListDtoSchema = z.object({
  items: z.array(FileStageHistoryEntryDtoSchema),
});
export type FileStageHistoryListDto = z.infer<typeof FileStageHistoryListDtoSchema>;
