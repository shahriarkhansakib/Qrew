import { ConflictError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { UserId } from '../../authn/index.js';
import type { OfficeId, TenantId } from '../../authz/index.js';

export interface TenantEntity {
  readonly id: TenantId;
  readonly name: string;
  readonly slug: string;
  readonly status: 'active' | 'suspended';
  readonly createdAt: Date;
}

export interface TenantMembershipRow {
  readonly id: TenantId;
  readonly name: string;
  readonly slug: string;
  readonly status: 'active' | 'suspended';
  readonly createdAt: Date;
  readonly roleId: string | null;
  readonly membershipStatus: 'active' | 'suspended' | 'revoked';
}

export interface TenantWithRole {
  readonly id: TenantId;
  readonly name: string;
  readonly slug: string;
  readonly status: 'active' | 'suspended';
  readonly createdAt: Date;
  readonly roleKey: string | null;
  readonly membershipStatus: 'active' | 'suspended' | 'revoked';
}

export interface OfficeEntity {
  readonly id: OfficeId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly slug: string;
  readonly status: 'active' | 'archived';
  readonly createdAt: Date;
}

export interface AttachedRoleRecord {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly scopeType: 'tenant' | 'office';
  readonly officeId: OfficeId | null;
}

export interface OfficeWithRole {
  readonly id: OfficeId;
  readonly tenantId: TenantId;
  readonly tenantName: string;
  readonly tenantSlug: string;
  readonly name: string;
  readonly slug: string;
  readonly status: 'active' | 'archived';
  readonly createdAt: Date;
  readonly effectiveRoleKey: string | null;
  readonly effectiveRoleName: string | null;
  readonly officeRoleKey: string | null;
  readonly assignmentId: string | null;
  readonly assignmentStatus: 'active' | 'revoked' | null;
  readonly customRoles: readonly AttachedRoleRecord[];
  readonly permissions: readonly string[];
}

export interface TenantMembershipRecord {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly userId: UserId | null;
  readonly email: string;
  readonly name: string;
  readonly passwordHash: string | null;
  readonly emailVerifiedAt: Date | null;
  readonly roleId: string | null;
  readonly status: 'active' | 'suspended' | 'revoked';
  readonly createdAt: Date;
}

export interface TenantMemberSessionRecord {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly membershipId: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly createdAt: Date;
}

export interface TenantMemberSessionWithContext {
  readonly sessionId: string;
  readonly tenantId: TenantId;
  readonly tenantSlug: string;
  readonly tenantStatus: 'active' | 'suspended';
  readonly membershipId: string;
  readonly email: string;
  readonly name: string;
  readonly membershipStatus: 'active' | 'suspended' | 'revoked';
  readonly userId: UserId | null;
  readonly expiresAt: Date;
}

export interface TenantMemberPasswordResetRecord {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly membershipId: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly usedAt: Date | null;
  readonly createdAt: Date;
}

export interface ActiveOfficeMemberRolesRecord {
  readonly membershipId: string;
  readonly email: string;
  readonly roleIds: readonly string[];
}

export interface OfficeAssignmentRecord {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
  readonly membershipId: string;
  readonly roleId: string | null;
  readonly status: 'active' | 'revoked';
  /** True for the office's one Office Owner. */
  readonly isOwner: boolean;
  readonly createdAt: Date;
}

export interface OfficeOwnerRecord {
  readonly officeId: OfficeId;
  readonly assignmentId: string;
  readonly membershipId: string;
  readonly name: string;
  readonly email: string;
}

export interface TenantInvitationEntity {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly email: string;
  readonly roleId: string | null;
  readonly officeId: OfficeId | null;
  readonly officeRoleId: string | null;
  readonly tokenHash: string;
  readonly status: 'pending' | 'accepted' | 'revoked' | 'expired';
  readonly invitedByUserId: UserId | null;
  readonly invitedByMembershipId: string | null;
  readonly acceptedByUserId: UserId | null;
  readonly acceptedByMembershipId: string | null;
  readonly expiresAt: Date;
  readonly acceptedAt: Date | null;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export interface PlatformTenantStatsRecord {
  readonly id: TenantId;
  readonly name: string;
  readonly slug: string;
  readonly status: 'active' | 'suspended';
  readonly memberCount: number;
  readonly officeCount: number;
  readonly ownerName: string;
  readonly planKey: string;
  readonly lifecycleStatus: 'active' | 'trial' | 'expired' | 'pending' | 'suspended' | 'cancelled';
  readonly createdAt: Date;
}

export interface PlatformSummaryStatsRecord {
  readonly tenants: {
    readonly total: number;
    readonly active: number;
    readonly suspended: number;
  };
  readonly officeCount: number;
  readonly recentTenants: readonly TenantEntity[];
}

export interface ActiveMembershipOfficeAssignment {
  readonly officeId: OfficeId;
  readonly roleId: string | null;
  readonly additionalRoleIds: readonly string[];
}

export interface PlatformTenantOfficeStatsRecord {
  readonly id: OfficeId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly slug: string;
  readonly status: 'active' | 'archived';
  readonly location: string;
  readonly staffCount: number;
  readonly lifecycleStatus: 'active' | 'suspended' | 'archived';
  readonly createdAt: Date;
}

export interface TenancyPaginationInput {
  readonly page: number;
  readonly pageSize: number;
}

export interface TenancyPaginatedResult<T> {
  readonly items: readonly T[];
  readonly meta: {
    readonly page: number;
    readonly pageSize: number;
    readonly totalItems: number;
    readonly totalPages: number;
  };
}

export function invitationAlreadyPending(): ConflictError {
  return new ConflictError(
    'INVITATION_ALREADY_PENDING',
    'A pending invitation already exists for this email address',
  );
}

export interface TenancyRepositoryPort {
  findTenantBySlug(slug: string, tx?: TransactionContext): Promise<TenantEntity | null>;
  findTenantById(tenantId: TenantId, tx?: TransactionContext): Promise<TenantEntity | null>;
  lockTenantForUpdate(tenantId: TenantId, tx: TransactionContext): Promise<TenantEntity | null>;
  insertTenant(
    input: { readonly name: string; readonly slug: string },
    tx?: TransactionContext,
  ): Promise<TenantEntity>;
  updateTenantStatus(
    input: { readonly tenantId: TenantId; readonly status: 'active' | 'suspended' },
    tx?: TransactionContext,
  ): Promise<TenantEntity>;
  insertMembership(
    input: {
      readonly tenantId: TenantId;
      readonly userId: UserId | null;
      readonly email: string;
      readonly name: string;
      readonly passwordHash?: string | null;
      readonly emailVerifiedAt?: Date | null;
      readonly roleId: string | null;
      readonly status?: 'active' | 'suspended' | 'revoked';
    },
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord>;
  findMembershipById(
    tenantId: TenantId,
    membershipId: string,
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord | null>;
  findMembershipByTenantAndUser(
    tenantId: TenantId,
    userId: UserId,
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord | null>;
  findMembershipByTenantAndEmail(
    tenantId: TenantId,
    email: string,
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord | null>;
  listMembershipsByTenant(tenantId: TenantId): Promise<readonly TenantMembershipRecord[]>;
  countActiveMembershipsWithRole(
    tenantId: TenantId,
    roleId: string,
    tx?: TransactionContext,
  ): Promise<number>;
  updateMembershipRole(
    input: {
      readonly tenantId: TenantId;
      readonly membershipId: string;
      readonly roleId: string | null;
    },
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord>;
  updateMembershipStatus(
    input: {
      readonly tenantId: TenantId;
      readonly membershipId: string;
      readonly status: 'active' | 'suspended' | 'revoked';
    },
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord>;
  promoteMembershipToUniversalUser(
    input: {
      readonly tenantId: TenantId;
      readonly membershipId: string;
      readonly userId: UserId;
    },
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord>;
  updateMembershipPasswordHash(
    input: {
      readonly tenantId: TenantId;
      readonly membershipId: string;
      readonly passwordHash: string;
    },
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord>;
  deleteMembershipPermanently(
    input: { readonly tenantId: TenantId; readonly membershipId: string },
    tx?: TransactionContext,
  ): Promise<void>;
  insertMemberSession(
    input: {
      readonly tenantId: TenantId;
      readonly membershipId: string;
      readonly tokenHash: string;
      readonly expiresAt: Date;
    },
    tx?: TransactionContext,
  ): Promise<TenantMemberSessionRecord>;
  findMemberSessionByTokenHash(tokenHash: string): Promise<TenantMemberSessionWithContext | null>;
  deleteMemberSessionByTokenHash(tokenHash: string, tx?: TransactionContext): Promise<void>;
  deleteMemberSessionsForMembership(
    input: { readonly tenantId: TenantId; readonly membershipId: string },
    tx?: TransactionContext,
  ): Promise<void>;
  /** Ends the member sessions of a universal account in every tenant. */
  deleteMemberSessionsForUser(userId: UserId, tx?: TransactionContext): Promise<void>;
  /**
   * Copies an account's name and email onto its memberships. A tenant where another membership
   * already uses the email keeps its old copy.
   */
  syncMembershipProfile(
    userId: UserId,
    profile: { readonly name: string; readonly email: string },
  ): Promise<void>;
  insertMemberPasswordReset(
    input: {
      readonly tenantId: TenantId;
      readonly membershipId: string;
      readonly tokenHash: string;
      readonly expiresAt: Date;
    },
    tx?: TransactionContext,
  ): Promise<TenantMemberPasswordResetRecord>;
  findMemberPasswordResetByTokenHash(
    tokenHash: string,
    tx?: TransactionContext,
  ): Promise<TenantMemberPasswordResetRecord | null>;
  /** `false` when the link was already used. */
  markMemberPasswordResetUsed(resetId: string, tx?: TransactionContext): Promise<boolean>;
  /** Spends every unused reset link of one membership. */
  expireMemberPasswordResetsForMembership(
    input: { readonly tenantId: TenantId; readonly membershipId: string },
    tx?: TransactionContext,
  ): Promise<void>;
  /** Spends every unused reset link of a universal account, in every tenant. */
  expireMemberPasswordResetsForUser(userId: UserId, tx?: TransactionContext): Promise<void>;
  listTenantMembershipsForUser(userId: UserId): Promise<readonly TenantMembershipRow[]>;
  listMembershipScopeBindings(
    membershipId: string,
    tenantId: TenantId,
  ): Promise<
    readonly {
      readonly tenantId: TenantId;
      readonly membershipId: string;
      readonly tenantRoleId: string | null;
      readonly tenantAdditionalRoleIds?: readonly string[];
      readonly activeOfficeIds: readonly OfficeId[];
    }[]
  >;
  listAdditionalRolesForMemberships(
    tenantId: TenantId,
    membershipIds: readonly string[],
    tx?: TransactionContext,
  ): Promise<ReadonlyMap<string, readonly string[]>>;
  listAdditionalRolesForOfficeAssignments(
    tenantId: TenantId,
    assignmentIds: readonly string[],
    tx?: TransactionContext,
  ): Promise<ReadonlyMap<string, readonly string[]>>;
  attachMemberCustomRole(
    input: { readonly tenantId: TenantId; readonly membershipId: string; readonly roleId: string },
    tx?: TransactionContext,
  ): Promise<boolean>;
  detachMemberCustomRole(
    input: { readonly tenantId: TenantId; readonly membershipId: string; readonly roleId: string },
    tx?: TransactionContext,
  ): Promise<boolean>;
  attachOfficeAssignmentCustomRole(
    input: {
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
      readonly assignmentId: string;
      readonly roleId: string;
    },
    tx?: TransactionContext,
  ): Promise<boolean>;
  detachOfficeAssignmentCustomRole(
    input: {
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
      readonly assignmentId: string;
      readonly roleId: string;
    },
    tx?: TransactionContext,
  ): Promise<boolean>;
  findOfficeBySlug(
    tenantId: TenantId,
    slug: string,
    tx?: TransactionContext,
  ): Promise<OfficeEntity | null>;
  findOfficeById(
    tenantId: TenantId,
    officeId: OfficeId,
    tx?: TransactionContext,
  ): Promise<OfficeEntity | null>;
  insertOffice(
    input: {
      readonly tenantId: TenantId;
      readonly name: string;
      readonly slug: string;
    },
    tx?: TransactionContext,
  ): Promise<OfficeEntity>;
  updateOffice(
    input: {
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
      readonly name?: string;
      readonly slug?: string;
      readonly status?: 'active' | 'archived';
    },
    tx?: TransactionContext,
  ): Promise<OfficeEntity>;
  listOfficesByTenant(tenantId: TenantId): Promise<readonly OfficeEntity[]>;
  listOfficeAssignmentsByTenant(tenantId: TenantId): Promise<readonly OfficeAssignmentRecord[]>;
  listOfficeAssignmentsByOffice(
    tenantId: TenantId,
    officeId: OfficeId,
    tx?: TransactionContext,
  ): Promise<readonly OfficeAssignmentRecord[]>;
  listActiveOfficeMemberRoles(
    tenantId: TenantId,
    officeId: OfficeId,
  ): Promise<readonly ActiveOfficeMemberRolesRecord[]>;
  findOfficeAssignmentById(
    tenantId: TenantId,
    officeId: OfficeId,
    assignmentId: string,
    tx?: TransactionContext,
  ): Promise<OfficeAssignmentRecord | null>;
  findOfficeAssignmentByOfficeAndMembership(
    tenantId: TenantId,
    officeId: OfficeId,
    membershipId: string,
    tx?: TransactionContext,
  ): Promise<OfficeAssignmentRecord | null>;
  insertOfficeAssignment(
    input: {
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
      readonly membershipId: string;
      readonly roleId: string | null;
    },
    tx?: TransactionContext,
  ): Promise<OfficeAssignmentRecord>;
  updateOfficeAssignment(
    input: {
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
      readonly assignmentId: string;
      readonly roleId?: string | null;
      readonly status?: 'active' | 'revoked';
    },
    tx?: TransactionContext,
  ): Promise<OfficeAssignmentRecord>;
  findActiveOfficeOwner(
    tenantId: TenantId,
    officeId: OfficeId,
    tx?: TransactionContext,
  ): Promise<OfficeOwnerRecord | null>;
  /** The active owner of every office in the tenant that has one. */
  listOfficeOwners(
    tenantId: TenantId,
    tx?: TransactionContext,
  ): Promise<readonly OfficeOwnerRecord[]>;
  findPendingInvitationByEmail(
    tenantId: TenantId,
    email: string,
    officeId?: OfficeId | null,
    tx?: TransactionContext,
  ): Promise<TenantInvitationEntity | null>;
  /** Inside a transaction this locks the invitation, so it is accepted or revoked once. */
  findInvitationByTokenHash(
    tokenHash: string,
    tx?: TransactionContext,
  ): Promise<TenantInvitationEntity | null>;
  findInvitationById(
    tenantId: TenantId,
    invitationId: string,
    tx?: TransactionContext,
  ): Promise<TenantInvitationEntity | null>;
  listInvitationsByTenant(tenantId: TenantId): Promise<readonly TenantInvitationEntity[]>;
  /** Only the invitations the office sent itself: a tenant's own carries a tenant role. */
  listInvitationsByOffice(
    tenantId: TenantId,
    officeId: OfficeId,
  ): Promise<readonly TenantInvitationEntity[]>;
  /** `409 INVITATION_ALREADY_PENDING` when another request just invited the same email. */
  insertInvitation(
    input: {
      readonly tenantId: TenantId;
      readonly email: string;
      readonly roleId: string | null;
      readonly officeId: OfficeId | null;
      readonly officeRoleId: string | null;
      readonly tokenHash: string;
      readonly invitedByUserId: UserId | null;
      readonly invitedByMembershipId: string | null;
      readonly expiresAt: Date;
    },
    tx?: TransactionContext,
  ): Promise<TenantInvitationEntity>;
  markInvitationAccepted(
    input: {
      readonly invitationId: string;
      readonly acceptedByUserId: UserId | null;
      readonly acceptedByMembershipId: string | null;
    },
    tx?: TransactionContext,
  ): Promise<TenantInvitationEntity>;
  /** `null` when it is no longer pending. */
  markInvitationRevoked(
    input: {
      readonly tenantId: TenantId;
      readonly officeId?: OfficeId;
      readonly invitationId: string;
    },
    tx?: TransactionContext,
  ): Promise<TenantInvitationEntity | null>;
  countAllTenants(): Promise<number>;
  getPlatformSummary(): Promise<PlatformSummaryStatsRecord>;
  countActiveOfficesByTenant(tenantId: TenantId): Promise<number>;
  countActiveMembershipsByTenant(tenantId: TenantId): Promise<number>;
  countPendingInvitationsByTenant(tenantId: TenantId, now?: Date): Promise<number>;
  listActiveOfficeAssignmentsForMembership(
    tenantId: TenantId,
    membershipId: string,
    tx?: TransactionContext,
  ): Promise<readonly ActiveMembershipOfficeAssignment[]>;
  listAllTenantsWithStats(
    pagination: TenancyPaginationInput,
    ownerRoleId: string,
  ): Promise<TenancyPaginatedResult<PlatformTenantStatsRecord>>;
  listTenantsByPlanKey(
    planKey: string,
    pagination: TenancyPaginationInput,
    ownerRoleId: string,
    tx?: TransactionContext,
  ): Promise<TenancyPaginatedResult<PlatformTenantStatsRecord>>;
  countTenantsByPlanKeys(
    planKeys: readonly string[],
    tx?: TransactionContext,
  ): Promise<ReadonlyMap<string, number>>;
  reassignTenantsPlanKey(
    fromPlanKeys: readonly string[],
    toPlanKey: string,
    tx?: TransactionContext,
  ): Promise<number>;
  listTenantOfficesWithStats(
    tenantId: TenantId,
    pagination: TenancyPaginationInput,
  ): Promise<TenancyPaginatedResult<PlatformTenantOfficeStatsRecord>>;
}

/** Implemented by `modules/commerce`, which owns orders. */
export interface TenantCommerceSummaryPort {
  countTodayOrdersAcrossOffices(input: {
    readonly tenantId: TenantId;
    /** Active offices to count across. */
    readonly officeIds: readonly OfficeId[];
    readonly start: Date;
    readonly end: Date;
  }): Promise<number>;
}

/** Implemented by `modules/commerce`, which owns office settings. */
export interface OfficeCurrencyPort {
  /** Initializes the office's currency to `BDT` and returns it. */
  setInitialCurrency(
    input: {
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    },
    tx?: TransactionContext,
  ): Promise<string>;
}
