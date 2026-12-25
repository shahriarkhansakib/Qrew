import { z } from 'zod';
import { UuidV7Schema } from './common.js';

export const SlugSchema = z
  .string()
  .trim()
  .min(2)
  .max(63)
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    'Slug must contain lowercase letters, numbers, and single hyphens',
  );

export const CreateTenantRequestSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: SlugSchema,
});

export type CreateTenantRequest = z.infer<typeof CreateTenantRequestSchema>;

export const TenantDtoSchema = z.object({
  id: UuidV7Schema,
  name: z.string(),
  slug: z.string(),
  status: z.enum(['active', 'suspended']),
  createdAt: z.string(),
});

export type TenantDto = z.infer<typeof TenantDtoSchema>;

export const TenantWithRoleDtoSchema = TenantDtoSchema.extend({
  roleKey: z.string().nullable(),
  membershipStatus: z.enum(['active', 'suspended', 'revoked']),
});

export type TenantWithRoleDto = z.infer<typeof TenantWithRoleDtoSchema>;

export const CurrencyCodeSchema = z
  .string()
  .refine(
    (code) => Intl.supportedValuesOf('currency').includes(code),
    'Must be an ISO 4217 currency code such as BDT',
  );

export const CreateOfficeRequestSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: SlugSchema,
  /** @deprecated Accepted and ignored until shahriarkhansakib/wiring.qrew#273 is merged; new offices always start with BDT. */
  currency: CurrencyCodeSchema.optional(),
});

export type CreateOfficeRequest = z.infer<typeof CreateOfficeRequestSchema>;

export const OfficeDtoSchema = z.object({
  id: UuidV7Schema,
  tenantId: UuidV7Schema,
  name: z.string(),
  slug: z.string(),
  status: z.enum(['active', 'archived']),
  createdAt: z.string(),
});

export type OfficeDto = z.infer<typeof OfficeDtoSchema>;

export const OfficeOwnerDtoSchema = z.object({
  membershipId: UuidV7Schema,
  name: z.string(),
  email: z.string(),
});

export type OfficeOwnerDto = z.infer<typeof OfficeOwnerDtoSchema>;

/** An office in the tenant's office list. `owner` is `null` until one is assigned. */
export const OfficeWithOwnerDtoSchema = OfficeDtoSchema.extend({
  owner: OfficeOwnerDtoSchema.nullable(),
});

export type OfficeWithOwnerDto = z.infer<typeof OfficeWithOwnerDtoSchema>;

export const AssignOfficeOwnerRequestSchema = z.object({
  membershipId: UuidV7Schema,
});

export type AssignOfficeOwnerRequest = z.infer<typeof AssignOfficeOwnerRequestSchema>;

export const TransferOfficeOwnershipRequestSchema = z.object({
  targetMembershipId: UuidV7Schema,
});

export type TransferOfficeOwnershipRequest = z.infer<typeof TransferOfficeOwnershipRequestSchema>;

export const OfficeOwnershipResponseDtoSchema = z.object({
  officeId: UuidV7Schema,
  owner: OfficeOwnerDtoSchema,
  previousOwnerMembershipId: UuidV7Schema.nullable(),
});

export type OfficeOwnershipResponseDto = z.infer<typeof OfficeOwnershipResponseDtoSchema>;

/** A role the tenant side can give in one office, for the add-to-office picker. */
export const AssignableOfficeRoleDtoSchema = z.object({
  id: UuidV7Schema,
  key: z.string(),
  name: z.string(),
});

export type AssignableOfficeRoleDto = z.infer<typeof AssignableOfficeRoleDtoSchema>;

export const AddTenantMemberToOfficeRequestSchema = z.object({
  membershipId: UuidV7Schema,
  roleId: UuidV7Schema,
});

export type AddTenantMemberToOfficeRequest = z.infer<typeof AddTenantMemberToOfficeRequestSchema>;

export const InvitationStatusSchema = z.enum(['pending', 'accepted', 'revoked', 'expired']);
export type InvitationStatus = z.infer<typeof InvitationStatusSchema>;

export const MembershipStatusSchema = z.enum(['active', 'suspended', 'revoked']);
export type MembershipStatus = z.infer<typeof MembershipStatusSchema>;

export const TenantAccountTypeSchema = z.enum(['universal', 'tenant_local']);
export type TenantAccountType = z.infer<typeof TenantAccountTypeSchema>;

export const OfficeAssignmentStatusSchema = z.enum(['active', 'revoked']);
export type OfficeAssignmentStatus = z.infer<typeof OfficeAssignmentStatusSchema>;

export const AttachedRoleDtoSchema = z.object({
  id: UuidV7Schema,
  key: z.string(),
  name: z.string(),
  scopeType: z.enum(['tenant', 'office']),
  officeId: UuidV7Schema.nullable(),
});

export type AttachedRoleDto = z.infer<typeof AttachedRoleDtoSchema>;

export const AssignCustomRoleRequestSchema = z.object({
  roleId: UuidV7Schema,
});

export type AssignCustomRoleRequest = z.infer<typeof AssignCustomRoleRequestSchema>;

export const UpdateOfficeRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    slug: SlugSchema.optional(),
    status: z.enum(['active', 'archived']).optional(),
  })
  .refine(
    (data) => data.name !== undefined || data.slug !== undefined || data.status !== undefined,
    {
      message: 'At least one of name, slug, or status must be provided',
    },
  );

export type UpdateOfficeRequest = z.infer<typeof UpdateOfficeRequestSchema>;

export const OfficeWithRoleDtoSchema = OfficeDtoSchema.extend({
  tenantName: z.string(),
  tenantSlug: z.string(),
  effectiveRoleKey: z.string().nullable(),
  effectiveRoleName: z.string().nullable(),
  officeRoleKey: z.string().nullable(),
  assignmentId: UuidV7Schema.nullable(),
  assignmentStatus: OfficeAssignmentStatusSchema.nullable(),
  customRoles: z.array(AttachedRoleDtoSchema).default([]),
  permissions: z.array(z.string()),
});

export type OfficeWithRoleDto = z.infer<typeof OfficeWithRoleDtoSchema>;

export const OfficeDetailDtoSchema = OfficeWithRoleDtoSchema.extend({
  owner: OfficeOwnerDtoSchema.nullable(),
});

export type OfficeDetailDto = z.infer<typeof OfficeDetailDtoSchema>;

export const CreateInvitationRequestSchema = z
  .object({
    email: z.string().trim().email(),
    /** Required: only an office's own invitation comes without a tenant role. */
    roleId: UuidV7Schema,
    officeId: UuidV7Schema.optional(),
    officeRoleId: UuidV7Schema.nullable().optional(),
  })
  .refine((data) => !(data.officeRoleId && !data.officeId), {
    message: 'officeId is required when officeRoleId is specified',
    path: ['officeId'],
  });

export type CreateInvitationRequest = z.infer<typeof CreateInvitationRequestSchema>;

export const CreateOfficeInvitationRequestSchema = z.object({
  email: z.string().trim().email(),
  roleId: UuidV7Schema.nullable().optional(),
});

export type CreateOfficeInvitationRequest = z.infer<typeof CreateOfficeInvitationRequestSchema>;

export const TenantInvitationDtoSchema = z.object({
  id: UuidV7Schema,
  tenantId: UuidV7Schema,
  email: z.string().email(),
  roleId: UuidV7Schema.nullable(),
  roleKey: z.string().nullable(),
  roleName: z.string().nullable(),
  officeId: UuidV7Schema.nullable(),
  officeName: z.string().nullable(),
  officeRoleId: UuidV7Schema.nullable(),
  officeRoleKey: z.string().nullable(),
  status: InvitationStatusSchema,
  expiresAt: z.string(),
  acceptedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  createdAt: z.string(),
});

export type TenantInvitationDto = z.infer<typeof TenantInvitationDtoSchema>;

export const TenantPortalSummaryDtoSchema = z.object({
  id: UuidV7Schema,
  name: z.string(),
  slug: z.string(),
  status: z.enum(['active', 'suspended']),
});

export type TenantPortalSummaryDto = z.infer<typeof TenantPortalSummaryDtoSchema>;

export const InvitationPreviewDtoSchema = z.object({
  tenantId: UuidV7Schema,
  tenantName: z.string(),
  tenantSlug: z.string(),
  email: z.string().email(),
  roleName: z.string(),
  officeName: z.string().nullable(),
  status: InvitationStatusSchema,
  expiresAt: z.string(),
});

export type InvitationPreviewDto = z.infer<typeof InvitationPreviewDtoSchema>;

export const AcceptTenantInvitationRequestSchema = z.object({
  token: z.string().trim().min(16).max(512),
  name: z.string().trim().min(2).max(120).optional(),
  password: z.string().min(8).max(128).optional(),
});

export type AcceptTenantInvitationRequest = z.infer<typeof AcceptTenantInvitationRequestSchema>;

export const AcceptInvitationRequestSchema = z.object({
  token: z.string().trim().min(16).max(512),
});

export type AcceptInvitationRequest = z.infer<typeof AcceptInvitationRequestSchema>;

export const AcceptInvitationResponseDtoSchema = z.object({
  invitationId: UuidV7Schema,
  tenantId: UuidV7Schema,
  tenantName: z.string(),
  tenantSlug: z.string(),
  membershipId: UuidV7Schema,
  roleKey: z.string().nullable(),
  officeId: UuidV7Schema.nullable(),
  officeAssignmentId: UuidV7Schema.nullable(),
  accountType: TenantAccountTypeSchema,
  defaultRedirectPath: z.string(),
});

export type AcceptInvitationResponseDto = z.infer<typeof AcceptInvitationResponseDtoSchema>;

export const TenantMemberLoginRequestSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(128),
});

export type TenantMemberLoginRequest = z.infer<typeof TenantMemberLoginRequestSchema>;

export const TenantMemberForgotPasswordRequestSchema = z.object({
  email: z.string().trim().email(),
});

export type TenantMemberForgotPasswordRequest = z.infer<
  typeof TenantMemberForgotPasswordRequestSchema
>;

export const TenantMemberResetPasswordRequestSchema = z.object({
  token: z.string().trim().min(16).max(512),
  password: z.string().min(8).max(128),
});

export type TenantMemberResetPasswordRequest = z.infer<
  typeof TenantMemberResetPasswordRequestSchema
>;

export const TenantPortalAccessContextDtoSchema = z.object({
  actorKind: z.enum(['universal_user', 'tenant_member']),
  canReturnToUniversalHub: z.boolean(),
  tenant: TenantWithRoleDtoSchema,
  membership: z.object({
    id: UuidV7Schema,
    userId: UuidV7Schema.nullable(),
    email: z.string().email(),
    name: z.string(),
    accountType: TenantAccountTypeSchema,
    roleId: UuidV7Schema.nullable(),
    roleKey: z.string().nullable(),
    roleName: z.string().nullable(),
    customRoles: z.array(AttachedRoleDtoSchema).default([]),
    permissions: z.array(z.string()),
  }),
  entryScope: z.enum(['tenant', 'office']),
  defaultOfficeId: UuidV7Schema.nullable(),
  defaultRedirectPath: z.string(),
});

export type TenantPortalAccessContextDto = z.infer<typeof TenantPortalAccessContextDtoSchema>;

export const TenantMemberLoginResponseDtoSchema = z.union([
  z.object({ twoFactorRequired: z.literal(true) }),
  TenantPortalAccessContextDtoSchema,
]);

export type TenantMemberLoginResponseDto = z.infer<typeof TenantMemberLoginResponseDtoSchema>;

export const TenantMemberTwoFactorRequestSchema = z.object({
  code: z.string().trim().min(6).max(32),
  method: z.enum(['totp', 'backup_code']).default('totp'),
});

export type TenantMemberTwoFactorRequest = z.infer<typeof TenantMemberTwoFactorRequestSchema>;

export const OfficeAssignmentDtoSchema = z.object({
  id: UuidV7Schema,
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  officeName: z.string(),
  officeSlug: z.string(),
  membershipId: UuidV7Schema,
  userId: UuidV7Schema.nullable(),
  userName: z.string(),
  userEmail: z.string().email(),
  roleId: UuidV7Schema.nullable(),
  roleKey: z.string().nullable(),
  roleName: z.string().nullable(),
  customRoles: z.array(AttachedRoleDtoSchema).default([]),
  status: OfficeAssignmentStatusSchema,
  createdAt: z.string(),
});

export type OfficeAssignmentDto = z.infer<typeof OfficeAssignmentDtoSchema>;

export const TenantMemberDtoSchema = z.object({
  id: UuidV7Schema,
  tenantId: UuidV7Schema,
  userId: UuidV7Schema.nullable(),
  accountType: TenantAccountTypeSchema,
  email: z.string().email(),
  name: z.string(),
  roleId: UuidV7Schema.nullable(),
  roleKey: z.string().nullable(),
  roleName: z.string().nullable(),
  customRoles: z.array(AttachedRoleDtoSchema).default([]),
  status: MembershipStatusSchema,
  officeAssignments: z.array(OfficeAssignmentDtoSchema),
  createdAt: z.string(),
});

export type TenantMemberDto = z.infer<typeof TenantMemberDtoSchema>;

export const UpdateMemberRoleRequestSchema = z.object({
  roleId: UuidV7Schema.nullable(),
});

export type UpdateMemberRoleRequest = z.infer<typeof UpdateMemberRoleRequestSchema>;

export const UpdateMemberStatusRequestSchema = z.object({
  status: MembershipStatusSchema,
});

export type UpdateMemberStatusRequest = z.infer<typeof UpdateMemberStatusRequestSchema>;

export const AssignOfficeMemberRequestSchema = z
  .object({
    membershipId: UuidV7Schema.optional(),
    email: z.string().trim().email().optional(),
    roleId: UuidV7Schema.nullable().optional(),
  })
  .refine((data) => Boolean(data.membershipId) !== Boolean(data.email), {
    message: 'Provide either membershipId or email (not both)',
  });

export type AssignOfficeMemberRequest = z.infer<typeof AssignOfficeMemberRequestSchema>;

export const UpdateOfficeAssignmentRequestSchema = z
  .object({
    roleId: UuidV7Schema.nullable().optional(),
    status: OfficeAssignmentStatusSchema.optional(),
  })
  .refine((data) => data.roleId !== undefined || data.status !== undefined, {
    message: 'At least one of roleId or status must be provided',
  });

export type UpdateOfficeAssignmentRequest = z.infer<typeof UpdateOfficeAssignmentRequestSchema>;

export const TransferTenantOwnershipRequestSchema = z.object({
  targetMembershipId: UuidV7Schema,
  downgradeSelfToRoleId: UuidV7Schema.optional(),
});

export type TransferTenantOwnershipRequest = z.infer<typeof TransferTenantOwnershipRequestSchema>;

export const TransferTenantOwnershipResponseDtoSchema = z.object({
  promotedMembershipId: UuidV7Schema,
  downgradedMembershipId: UuidV7Schema,
  downgradeRoleKey: z.string().nullable(),
  promotedToUniversalUser: z.boolean(),
});

export type TransferTenantOwnershipResponseDto = z.infer<
  typeof TransferTenantOwnershipResponseDtoSchema
>;

/** Default IANA time zone used when an office has no configured time zone. */
export const DEFAULT_SUMMARY_TIMEZONE = 'Asia/Dhaka';

export const TenantSummaryDtoSchema = z.object({
  /** IANA time zone used to compute "today" boundaries (defaults to `Asia/Dhaka`). */
  timeZone: z.string(),
  /** Active (non-archived) offices in the tenant. Omitted without office read permission. */
  officeCount: z.number().int().nonnegative().optional(),
  /** Active memberships in the tenant. Omitted without `tenant.member.read`. */
  memberCount: z.number().int().nonnegative().optional(),
  /** Unexpired pending invitations in the tenant. Omitted without `tenant.member.read`. */
  pendingInvitations: z.number().int().nonnegative().optional(),
});

export type TenantSummaryDto = z.infer<typeof TenantSummaryDtoSchema>;
