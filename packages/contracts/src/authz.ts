import { z } from 'zod';
import { UuidV7Schema } from './common.js';

export const RoleKeySchema = z
  .string()
  .trim()
  .min(2)
  .max(63)
  .regex(
    /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/,
    'Role key must contain lowercase letters, numbers, hyphens, or underscores',
  );

export const PermissionScopeTypeSchema = z.enum(['platform', 'tenant', 'office', 'shared']);
export type PermissionScopeType = z.infer<typeof PermissionScopeTypeSchema>;

export const PermissionCatalogItemDtoSchema = z.object({
  id: UuidV7Schema,
  catalogCode: z.string(),
  key: z.string(),
  scopeType: PermissionScopeTypeSchema,
  moduleKey: z.string(),
  description: z.string(),
  isActive: z.boolean(),
});

export type PermissionCatalogItemDto = z.infer<typeof PermissionCatalogItemDtoSchema>;

export const RoleScopeTypeSchema = z.enum(['platform', 'tenant', 'office']);
export type RoleScopeType = z.infer<typeof RoleScopeTypeSchema>;

export const RoleDtoSchema = z.object({
  id: UuidV7Schema,
  tenantId: UuidV7Schema.nullable(),
  officeId: UuidV7Schema.nullable(),
  scopeType: RoleScopeTypeSchema,
  key: z.string(),
  name: z.string(),
  isSystem: z.boolean(),
  permissions: z.array(z.string()),
  createdAt: z.string(),
});

export type RoleDto = z.infer<typeof RoleDtoSchema>;

export const CreateCustomRoleRequestSchema = z.object({
  key: RoleKeySchema,
  name: z.string().trim().min(2).max(100),
  scopeType: z.enum(['tenant', 'office']),
  officeId: UuidV7Schema.optional(),
  permissions: z.array(z.string().trim().min(1)).default([]),
});

export type CreateCustomRoleRequest = z.infer<typeof CreateCustomRoleRequestSchema>;

export const CreateOfficeCustomRoleRequestSchema = z.object({
  key: RoleKeySchema,
  name: z.string().trim().min(2).max(100),
  permissions: z.array(z.string().trim().min(1)).default([]),
});

export type CreateOfficeCustomRoleRequest = z.infer<typeof CreateOfficeCustomRoleRequestSchema>;

export const UpdateCustomRoleRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    permissions: z.array(z.string().trim().min(1)).optional(),
  })
  .refine((data) => data.name !== undefined || data.permissions !== undefined, {
    message: 'At least one of name or permissions must be provided',
  });

export type UpdateCustomRoleRequest = z.infer<typeof UpdateCustomRoleRequestSchema>;

export const AuditScopeTypeSchema = z.enum(['authn', 'platform', 'tenant', 'office']);
export type AuditScopeType = z.infer<typeof AuditScopeTypeSchema>;

export const AuditLogDtoSchema = z.object({
  id: UuidV7Schema,
  actorUserId: UuidV7Schema.nullable(),
  actorEmail: z.string().nullable(),
  actorName: z.string().nullable(),
  tenantId: UuidV7Schema.nullable(),
  officeId: UuidV7Schema.nullable(),
  scopeType: AuditScopeTypeSchema,
  action: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});

export type AuditLogDto = z.infer<typeof AuditLogDtoSchema>;

export const AuditLogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  action: z.string().trim().max(120).optional(),
  scopeType: AuditScopeTypeSchema.optional(),
});

export type AuditLogQuery = z.infer<typeof AuditLogQuerySchema>;

export const AccessScopeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('platform') }),
  z.object({ type: z.literal('tenant'), tenantId: UuidV7Schema }),
  z.object({ type: z.literal('office'), tenantId: UuidV7Schema, officeId: UuidV7Schema }),
  z.object({
    type: z.literal('department'),
    tenantId: UuidV7Schema,
    officeId: UuidV7Schema,
    departmentId: UuidV7Schema,
  }),
  z.object({
    type: z.literal('member'),
    tenantId: UuidV7Schema.optional(),
    officeId: UuidV7Schema.optional(),
    userId: UuidV7Schema,
  }),
]);

export type AccessScope = z.infer<typeof AccessScopeSchema>;

export const AccessSubjectSchema = z.object({
  /** The universal user id, or the membership id for a tenant-member session. */
  userId: UuidV7Schema,
  email: z.email(),
  name: z.string().trim().min(1).max(160),
});

export type AccessSubject = z.infer<typeof AccessSubjectSchema>;

export const AccessGrantSchema = z.object({
  scope: AccessScopeSchema,
  permissions: z.array(z.string()),
});

export type AccessGrant = z.infer<typeof AccessGrantSchema>;

export const AccessEntitlementSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  modules: z.array(z.string()),
});

export type AccessEntitlement = z.infer<typeof AccessEntitlementSchema>;

export const AccessSnapshotDtoSchema = z.object({
  catalogVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
  subject: AccessSubjectSchema,
  grants: z.array(AccessGrantSchema),
  entitlements: z.array(AccessEntitlementSchema),
  issuedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});

export type AccessSnapshotDto = z.infer<typeof AccessSnapshotDtoSchema>;

export const OfficeAuditLogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  action: z.string().trim().max(120).optional(),
});

export type OfficeAuditLogQuery = z.infer<typeof OfficeAuditLogQuerySchema>;
