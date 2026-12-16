import { z } from 'zod';
import { AuthenticatedUserDtoSchema } from './auth.js';
import { UuidV7Schema } from './common.js';
import { TenantDtoSchema } from './tenancy.js';

export const PrincipalTypeSchema = z.enum(['admin', 'user']);
export type PrincipalType = z.infer<typeof PrincipalTypeSchema>;

export const EntryScopeSchema = z.enum(['platform', 'tenant', 'office']);
export type EntryScope = z.infer<typeof EntryScopeSchema>;

export const PlatformRoleKeySchema = z.enum(['super_admin', 'platform_admin']);
export type PlatformRoleKeyDto = z.infer<typeof PlatformRoleKeySchema>;

export const AccessContextDtoSchema = z.object({
  principalType: PrincipalTypeSchema,
  platformRoleKey: PlatformRoleKeySchema.nullable(),
  requirePlatformMfa: z.boolean(),
  mfaRequired: z.boolean(),
  entryScope: EntryScopeSchema,
  defaultTenantId: UuidV7Schema.nullable(),
  defaultOfficeId: UuidV7Schema.nullable(),
  defaultRedirectPath: z.string(),
  user: AuthenticatedUserDtoSchema,
});

export type AccessContextDto = z.infer<typeof AccessContextDtoSchema>;

export const PlatformStatusDtoSchema = z.object({
  status: z.literal('ok'),
  actorUserId: UuidV7Schema,
  roleKey: PlatformRoleKeySchema,
  totalTenants: z.number().int().nonnegative(),
  requirePlatformMfa: z.boolean(),
});

export type PlatformStatusDto = z.infer<typeof PlatformStatusDtoSchema>;

export const UpdatePlatformSecuritySettingsRequestSchema = z.object({
  requirePlatformMfa: z.boolean(),
});

export type UpdatePlatformSecuritySettingsRequest = z.infer<
  typeof UpdatePlatformSecuritySettingsRequestSchema
>;

export const PlatformSecuritySettingsDtoSchema = z.object({
  requirePlatformMfa: z.boolean(),
  updatedAt: z.string().nullable(),
});

export type PlatformSecuritySettingsDto = z.infer<typeof PlatformSecuritySettingsDtoSchema>;

export const ProvisionPlatformAdminRequestSchema = z.object({
  email: z.string().trim().email(),
  roleKey: z.enum(['platform_admin']),
});

export type ProvisionPlatformAdminRequest = z.infer<typeof ProvisionPlatformAdminRequestSchema>;

export const PlatformAdminAssignmentDtoSchema = z.object({
  id: UuidV7Schema,
  userId: UuidV7Schema,
  roleKey: PlatformRoleKeySchema,
  status: z.enum(['active', 'revoked']),
  createdAt: z.string(),
});

export type PlatformAdminAssignmentDto = z.infer<typeof PlatformAdminAssignmentDtoSchema>;

export const PlatformAdminListItemDtoSchema = z.object({
  id: UuidV7Schema,
  userId: UuidV7Schema,
  email: z.string().email(),
  name: z.string(),
  emailVerified: z.boolean(),
  mfaEnabled: z.boolean(),
  roleKey: PlatformRoleKeySchema,
  status: z.enum(['active', 'revoked']),
  createdAt: z.string(),
});

export type PlatformAdminListItemDto = z.infer<typeof PlatformAdminListItemDtoSchema>;

export const UpdatePlatformAdminStatusRequestSchema = z.object({
  status: z.enum(['active', 'revoked']),
});

export type UpdatePlatformAdminStatusRequest = z.infer<
  typeof UpdatePlatformAdminStatusRequestSchema
>;

export const PlatformTenantSummaryDtoSchema = z.object({
  id: UuidV7Schema,
  name: z.string(),
  slug: z.string(),
  status: z.enum(['active', 'suspended']),
  memberCount: z.number().int().nonnegative(),
  officeCount: z.number().int().nonnegative(),
  createdAt: z.string(),
});

export type PlatformTenantSummaryDto = z.infer<typeof PlatformTenantSummaryDtoSchema>;

export const UpdatePlatformTenantStatusRequestSchema = z.object({
  status: z.enum(['active', 'suspended']),
  reason: z.string().trim().min(3).max(500).optional(),
});

export type UpdatePlatformTenantStatusRequest = z.infer<
  typeof UpdatePlatformTenantStatusRequestSchema
>;

export const PlatformSummaryDtoSchema = z.object({
  tenants: z.object({
    total: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    suspended: z.number().int().nonnegative(),
  }),
  /** Active (non-archived) offices across all tenants. */
  officeCount: z.number().int().nonnegative(),
  /** Up to 5 most recently created tenants. */
  recentTenants: z.array(TenantDtoSchema),
});

export type PlatformSummaryDto = z.infer<typeof PlatformSummaryDtoSchema>;
