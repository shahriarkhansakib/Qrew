import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import { generateId } from '../../../shared/id.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { asUserId, type UserId } from '../../authn/index.js';
import {
  type ActiveOfficeAccessRecord,
  type ActiveTenantMembershipRecord,
  asOfficeId,
  asTenantId,
  type OfficeId,
  type RoleTenantContextPort,
  type TenantId,
  type TenantScopeMembershipLookupPort,
  type UserScopeBinding,
} from '../../authz/index.js';
import {
  type ActiveMembershipOfficeAssignment,
  type ActiveOfficeMemberRolesRecord,
  invitationAlreadyPending,
  type OfficeAssignmentRecord,
  type OfficeEntity,
  type OfficeOwnerRecord,
  type PlatformSummaryStatsRecord,
  type PlatformTenantOfficeStatsRecord,
  type PlatformTenantStatsRecord,
  type TenancyPaginatedResult,
  type TenancyPaginationInput,
  type TenancyRepositoryPort,
  type TenantEntity,
  type TenantInvitationEntity,
  type TenantMemberPasswordResetRecord,
  type TenantMemberSessionRecord,
  type TenantMemberSessionWithContext,
  type TenantMembershipRecord,
  type TenantMembershipRow,
} from '../domain/tenancy.js';
import {
  officeAssignmentRoles,
  officeAssignments,
  offices,
  tenantInvitations,
  tenantMemberPasswordResets,
  tenantMemberRoles,
  tenantMemberSessions,
  tenantMemberships,
  tenants,
} from './schema.js';

/**
 * Derives `office_assignments.is_owner` from the role being written. Raw SQL names, because only
 * `schema.ts` may import another module's tables.
 */
function isOfficeOwnerRole(roleId: string | null) {
  if (roleId === null) return false;
  return sql<boolean>`EXISTS (SELECT 1 FROM roles WHERE roles.id = ${roleId} AND roles.is_system AND roles.key = 'office_owner')`;
}

export class DrizzleTenancyRepository
  implements TenancyRepositoryPort, TenantScopeMembershipLookupPort, RoleTenantContextPort
{
  constructor(private readonly db: AppDatabase) {}

  async hasAnyTenantMembership(userId: UserId, tx?: TransactionContext): Promise<boolean> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select({ id: tenantMemberships.id })
      .from(tenantMemberships)
      .where(eq(tenantMemberships.userId, userId))
      .limit(1);

    return rows.length > 0;
  }

  async listAdditionalRolesForMemberships(
    tenantId: TenantId,
    membershipIds: readonly string[],
    tx?: TransactionContext,
  ): Promise<ReadonlyMap<string, readonly string[]>> {
    const uniqueIds = [...new Set(membershipIds)];
    if (uniqueIds.length === 0) {
      return new Map();
    }

    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select({
        membershipId: tenantMemberRoles.membershipId,
        roleId: tenantMemberRoles.roleId,
      })
      .from(tenantMemberRoles)
      .where(
        and(
          eq(tenantMemberRoles.tenantId, tenantId),
          inArray(tenantMemberRoles.membershipId, uniqueIds),
        ),
      )
      .orderBy(asc(tenantMemberRoles.createdAt));

    const result = new Map<string, string[]>();
    for (const row of rows) {
      const existing = result.get(row.membershipId);
      if (existing) {
        existing.push(row.roleId);
      } else {
        result.set(row.membershipId, [row.roleId]);
      }
    }
    return result;
  }

  async listAdditionalRolesForOfficeAssignments(
    tenantId: TenantId,
    assignmentIds: readonly string[],
    tx?: TransactionContext,
  ): Promise<ReadonlyMap<string, readonly string[]>> {
    const uniqueIds = [...new Set(assignmentIds)];
    if (uniqueIds.length === 0) {
      return new Map();
    }

    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select({
        assignmentId: officeAssignmentRoles.assignmentId,
        roleId: officeAssignmentRoles.roleId,
      })
      .from(officeAssignmentRoles)
      .where(
        and(
          eq(officeAssignmentRoles.tenantId, tenantId),
          inArray(officeAssignmentRoles.assignmentId, uniqueIds),
        ),
      )
      .orderBy(asc(officeAssignmentRoles.createdAt));

    const result = new Map<string, string[]>();
    for (const row of rows) {
      const existing = result.get(row.assignmentId);
      if (existing) {
        existing.push(row.roleId);
      } else {
        result.set(row.assignmentId, [row.roleId]);
      }
    }
    return result;
  }

  async attachMemberCustomRole(
    input: { readonly tenantId: TenantId; readonly membershipId: string; readonly roleId: string },
    tx?: TransactionContext,
  ): Promise<boolean> {
    const executor = resolveDbExecutor(this.db, tx);
    const inserted = await executor
      .insert(tenantMemberRoles)
      .values({
        id: generateId(),
        tenantId: input.tenantId,
        membershipId: input.membershipId,
        roleId: input.roleId,
      })
      .onConflictDoNothing()
      .returning({ id: tenantMemberRoles.id });

    return inserted.length > 0;
  }

  async detachMemberCustomRole(
    input: { readonly tenantId: TenantId; readonly membershipId: string; readonly roleId: string },
    tx?: TransactionContext,
  ): Promise<boolean> {
    const executor = resolveDbExecutor(this.db, tx);
    const deleted = await executor
      .delete(tenantMemberRoles)
      .where(
        and(
          eq(tenantMemberRoles.tenantId, input.tenantId),
          eq(tenantMemberRoles.membershipId, input.membershipId),
          eq(tenantMemberRoles.roleId, input.roleId),
        ),
      )
      .returning({ id: tenantMemberRoles.id });

    return deleted.length > 0;
  }

  async attachOfficeAssignmentCustomRole(
    input: {
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
      readonly assignmentId: string;
      readonly roleId: string;
    },
    tx?: TransactionContext,
  ): Promise<boolean> {
    const executor = resolveDbExecutor(this.db, tx);
    const inserted = await executor
      .insert(officeAssignmentRoles)
      .values({
        id: generateId(),
        tenantId: input.tenantId,
        officeId: input.officeId,
        assignmentId: input.assignmentId,
        roleId: input.roleId,
      })
      .onConflictDoNothing()
      .returning({ id: officeAssignmentRoles.id });

    return inserted.length > 0;
  }

  async detachOfficeAssignmentCustomRole(
    input: {
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
      readonly assignmentId: string;
      readonly roleId: string;
    },
    tx?: TransactionContext,
  ): Promise<boolean> {
    const executor = resolveDbExecutor(this.db, tx);
    const deleted = await executor
      .delete(officeAssignmentRoles)
      .where(
        and(
          eq(officeAssignmentRoles.tenantId, input.tenantId),
          eq(officeAssignmentRoles.officeId, input.officeId),
          eq(officeAssignmentRoles.assignmentId, input.assignmentId),
          eq(officeAssignmentRoles.roleId, input.roleId),
        ),
      )
      .returning({ id: officeAssignmentRoles.id });

    return deleted.length > 0;
  }

  async findActiveTenantMembership(
    userId: UserId,
    tenantId: TenantId,
    tx?: TransactionContext,
  ): Promise<ActiveTenantMembershipRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select({
        membershipId: tenantMemberships.id,
        roleId: tenantMemberships.roleId,
      })
      .from(tenantMemberships)
      .innerJoin(tenants, eq(tenantMemberships.tenantId, tenants.id))
      .where(
        and(
          eq(tenantMemberships.userId, userId),
          eq(tenantMemberships.tenantId, tenantId),
          eq(tenantMemberships.status, 'active'),
          eq(tenants.status, 'active'),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row) return null;

    const additionalMap = await this.listAdditionalRolesForMemberships(
      tenantId,
      [row.membershipId],
      tx,
    );
    return {
      membershipId: row.membershipId,
      roleId: row.roleId,
      additionalRoleIds: additionalMap.get(row.membershipId) ?? [],
    };
  }

  async findActiveTenantMembershipById(
    membershipId: string,
    tenantId: TenantId,
    tx?: TransactionContext,
  ): Promise<ActiveTenantMembershipRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select({
        membershipId: tenantMemberships.id,
        roleId: tenantMemberships.roleId,
      })
      .from(tenantMemberships)
      .innerJoin(tenants, eq(tenantMemberships.tenantId, tenants.id))
      .where(
        and(
          eq(tenantMemberships.id, membershipId),
          eq(tenantMemberships.tenantId, tenantId),
          eq(tenantMemberships.status, 'active'),
          eq(tenants.status, 'active'),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row) return null;

    const additionalMap = await this.listAdditionalRolesForMemberships(
      tenantId,
      [row.membershipId],
      tx,
    );
    return {
      membershipId: row.membershipId,
      roleId: row.roleId,
      additionalRoleIds: additionalMap.get(row.membershipId) ?? [],
    };
  }

  async findActiveOfficeAccess(
    userId: UserId,
    tenantId: TenantId,
    officeId: OfficeId,
    tx?: TransactionContext,
  ): Promise<ActiveOfficeAccessRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select({
        membershipId: tenantMemberships.id,
        assignmentId: officeAssignments.id,
        officeRoleId: officeAssignments.roleId,
      })
      .from(offices)
      .innerJoin(tenants, eq(offices.tenantId, tenants.id))
      .innerJoin(
        tenantMemberships,
        and(
          eq(tenantMemberships.tenantId, offices.tenantId),
          eq(tenantMemberships.userId, userId),
          eq(tenantMemberships.status, 'active'),
        ),
      )
      .innerJoin(
        officeAssignments,
        and(
          eq(officeAssignments.tenantId, offices.tenantId),
          eq(officeAssignments.officeId, offices.id),
          eq(officeAssignments.membershipId, tenantMemberships.id),
          eq(officeAssignments.status, 'active'),
        ),
      )
      .where(
        and(
          eq(offices.id, officeId),
          eq(offices.tenantId, tenantId),
          eq(offices.status, 'active'),
          eq(tenants.status, 'active'),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row) return null;

    const officeAdditionalMap = await this.listAdditionalRolesForOfficeAssignments(
      tenantId,
      [row.assignmentId],
      tx,
    );

    return {
      membershipId: row.membershipId,
      officeRoleId: row.officeRoleId,
      officeAdditionalRoleIds: officeAdditionalMap.get(row.assignmentId) ?? [],
    };
  }

  async findActiveOfficeAccessByMembership(
    membershipId: string,
    tenantId: TenantId,
    officeId: OfficeId,
    tx?: TransactionContext,
  ): Promise<ActiveOfficeAccessRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select({
        membershipId: tenantMemberships.id,
        assignmentId: officeAssignments.id,
        officeRoleId: officeAssignments.roleId,
      })
      .from(offices)
      .innerJoin(tenants, eq(offices.tenantId, tenants.id))
      .innerJoin(
        tenantMemberships,
        and(
          eq(tenantMemberships.tenantId, offices.tenantId),
          eq(tenantMemberships.id, membershipId),
          eq(tenantMemberships.status, 'active'),
        ),
      )
      .innerJoin(
        officeAssignments,
        and(
          eq(officeAssignments.tenantId, offices.tenantId),
          eq(officeAssignments.officeId, offices.id),
          eq(officeAssignments.membershipId, tenantMemberships.id),
          eq(officeAssignments.status, 'active'),
        ),
      )
      .where(
        and(
          eq(offices.id, officeId),
          eq(offices.tenantId, tenantId),
          eq(offices.status, 'active'),
          eq(tenants.status, 'active'),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row) return null;

    const officeAdditionalMap = await this.listAdditionalRolesForOfficeAssignments(
      tenantId,
      [row.assignmentId],
      tx,
    );

    return {
      membershipId: row.membershipId,
      officeRoleId: row.officeRoleId,
      officeAdditionalRoleIds: officeAdditionalMap.get(row.assignmentId) ?? [],
    };
  }

  async listMembershipScopeBindings(
    membershipId: string,
    tenantId: TenantId,
  ): Promise<readonly UserScopeBinding[]> {
    const membershipRows = await this.db
      .select({
        membershipId: tenantMemberships.id,
        tenantId: tenantMemberships.tenantId,
        tenantRoleId: tenantMemberships.roleId,
      })
      .from(tenantMemberships)
      .innerJoin(tenants, eq(tenantMemberships.tenantId, tenants.id))
      .where(
        and(
          eq(tenantMemberships.id, membershipId),
          eq(tenantMemberships.tenantId, tenantId),
          eq(tenantMemberships.status, 'active'),
          eq(tenants.status, 'active'),
        ),
      );

    if (membershipRows.length === 0) {
      return [];
    }

    const [assignmentRows, additionalMap] = await Promise.all([
      this.db
        .select({
          membershipId: officeAssignments.membershipId,
          officeId: officeAssignments.officeId,
        })
        .from(officeAssignments)
        .innerJoin(offices, eq(officeAssignments.officeId, offices.id))
        .where(
          and(
            eq(officeAssignments.tenantId, tenantId),
            eq(officeAssignments.membershipId, membershipId),
            eq(officeAssignments.status, 'active'),
            eq(offices.status, 'active'),
          ),
        )
        .orderBy(asc(officeAssignments.createdAt)),
      this.listAdditionalRolesForMemberships(tenantId, [membershipId]),
    ]);

    const activeOfficeIds = assignmentRows.map((row) => asOfficeId(row.officeId));
    return membershipRows.map((row) => ({
      tenantId: asTenantId(row.tenantId),
      membershipId: row.membershipId,
      tenantRoleId: row.tenantRoleId,
      tenantAdditionalRoleIds: additionalMap.get(row.membershipId) ?? [],
      activeOfficeIds,
    }));
  }

  async listUserScopeBindings(userId: UserId): Promise<readonly UserScopeBinding[]> {
    const membershipRows = await this.db
      .select({
        membershipId: tenantMemberships.id,
        tenantId: tenantMemberships.tenantId,
        tenantRoleId: tenantMemberships.roleId,
      })
      .from(tenantMemberships)
      .innerJoin(tenants, eq(tenantMemberships.tenantId, tenants.id))
      .where(
        and(
          eq(tenantMemberships.userId, userId),
          eq(tenantMemberships.status, 'active'),
          eq(tenants.status, 'active'),
        ),
      )
      .orderBy(asc(tenantMemberships.createdAt));

    if (membershipRows.length === 0) {
      return [];
    }

    const membershipIds = membershipRows.map((row) => row.membershipId);
    const [assignmentRows, additionalRoleRows] = await Promise.all([
      this.db
        .select({
          membershipId: officeAssignments.membershipId,
          officeId: officeAssignments.officeId,
        })
        .from(officeAssignments)
        .innerJoin(offices, eq(officeAssignments.officeId, offices.id))
        .where(
          and(
            inArray(officeAssignments.membershipId, membershipIds),
            eq(officeAssignments.status, 'active'),
            eq(offices.status, 'active'),
          ),
        )
        .orderBy(asc(officeAssignments.createdAt)),
      this.db
        .select({
          membershipId: tenantMemberRoles.membershipId,
          roleId: tenantMemberRoles.roleId,
        })
        .from(tenantMemberRoles)
        .where(inArray(tenantMemberRoles.membershipId, membershipIds))
        .orderBy(asc(tenantMemberRoles.createdAt)),
    ]);

    const officesByMembership = new Map<string, OfficeId[]>();
    for (const row of assignmentRows) {
      const list = officesByMembership.get(row.membershipId);
      const officeId = asOfficeId(row.officeId);
      if (list) {
        list.push(officeId);
      } else {
        officesByMembership.set(row.membershipId, [officeId]);
      }
    }

    const additionalRolesByMembership = new Map<string, string[]>();
    for (const row of additionalRoleRows) {
      const list = additionalRolesByMembership.get(row.membershipId);
      if (list) {
        list.push(row.roleId);
      } else {
        additionalRolesByMembership.set(row.membershipId, [row.roleId]);
      }
    }

    return membershipRows.map((row) => ({
      tenantId: asTenantId(row.tenantId),
      membershipId: row.membershipId,
      tenantRoleId: row.tenantRoleId,
      tenantAdditionalRoleIds: additionalRolesByMembership.get(row.membershipId) ?? [],
      activeOfficeIds: officesByMembership.get(row.membershipId) ?? [],
    }));
  }

  async findTenantBySlug(slug: string, tx?: TransactionContext): Promise<TenantEntity | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor.select().from(tenants).where(eq(tenants.slug, slug)).limit(1);
    const row = rows[0];
    return row ? this.toTenantEntity(row) : null;
  }

  async findTenantById(tenantId: TenantId, tx?: TransactionContext): Promise<TenantEntity | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    const row = rows[0];
    return row ? this.toTenantEntity(row) : null;
  }

  async lockTenantForUpdate(
    tenantId: TenantId,
    tx: TransactionContext,
  ): Promise<TenantEntity | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .for('update')
      .limit(1);
    const row = rows[0];
    return row ? this.toTenantEntity(row) : null;
  }

  async insertTenant(
    input: { readonly name: string; readonly slug: string },
    tx?: TransactionContext,
  ): Promise<TenantEntity> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .insert(tenants)
      .values({
        id: generateId(),
        name: input.name,
        slug: input.slug,
        status: 'active',
      })
      .returning();

    const row = rows[0];
    if (!row) throw new Error('Failed to insert tenant');
    return this.toTenantEntity(row);
  }

  async updateTenantStatus(
    input: { readonly tenantId: TenantId; readonly status: 'active' | 'suspended' },
    tx?: TransactionContext,
  ): Promise<TenantEntity> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .update(tenants)
      .set({
        status: input.status,
        updatedAt: new Date(),
      })
      .where(eq(tenants.id, input.tenantId))
      .returning();

    const row = rows[0];
    if (!row) throw new Error(`Tenant not found: ${input.tenantId}`);
    return this.toTenantEntity(row);
  }

  async insertMembership(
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
  ): Promise<TenantMembershipRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .insert(tenantMemberships)
      .values({
        id: generateId(),
        tenantId: input.tenantId,
        userId: input.userId,
        email: input.email.trim().toLowerCase(),
        name: input.name.trim(),
        passwordHash: input.passwordHash ?? null,
        emailVerifiedAt: input.emailVerifiedAt ?? null,
        roleId: input.roleId,
        status: input.status ?? 'active',
      })
      .returning();

    const row = rows[0];
    if (!row) throw new Error('Failed to insert tenant membership');
    return this.toMembershipRecord(row);
  }

  async findMembershipById(
    tenantId: TenantId,
    membershipId: string,
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(tenantMemberships)
      .where(and(eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.id, membershipId)))
      .limit(1);

    const row = rows[0];
    return row ? this.toMembershipRecord(row) : null;
  }

  async findMembershipByTenantAndUser(
    tenantId: TenantId,
    userId: UserId,
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(tenantMemberships)
      .where(and(eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.userId, userId)))
      .limit(1);

    const row = rows[0];
    return row ? this.toMembershipRecord(row) : null;
  }

  async findMembershipByTenantAndEmail(
    tenantId: TenantId,
    email: string,
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const normalizedEmail = email.trim().toLowerCase();
    const rows = await executor
      .select()
      .from(tenantMemberships)
      .where(
        and(eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.email, normalizedEmail)),
      )
      .limit(1);

    const row = rows[0];
    return row ? this.toMembershipRecord(row) : null;
  }

  async listMembershipsByTenant(tenantId: TenantId): Promise<readonly TenantMembershipRecord[]> {
    const rows = await this.db
      .select()
      .from(tenantMemberships)
      .where(eq(tenantMemberships.tenantId, tenantId))
      .orderBy(asc(tenantMemberships.createdAt));

    return rows.map((row) => this.toMembershipRecord(row));
  }

  async countActiveMembershipsWithRole(
    tenantId: TenantId,
    roleId: string,
    tx?: TransactionContext,
  ): Promise<number> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select({ value: count() })
      .from(tenantMemberships)
      .where(
        and(
          eq(tenantMemberships.tenantId, tenantId),
          eq(tenantMemberships.roleId, roleId),
          eq(tenantMemberships.status, 'active'),
        ),
      );

    return Number(rows[0]?.value ?? 0);
  }

  async updateMembershipRole(
    input: {
      readonly tenantId: TenantId;
      readonly membershipId: string;
      readonly roleId: string | null;
    },
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .update(tenantMemberships)
      .set({
        roleId: input.roleId,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(tenantMemberships.tenantId, input.tenantId),
          eq(tenantMemberships.id, input.membershipId),
        ),
      )
      .returning();

    const row = rows[0];
    if (!row) throw new Error('Tenant membership not found');
    return this.toMembershipRecord(row);
  }

  async updateMembershipStatus(
    input: {
      readonly tenantId: TenantId;
      readonly membershipId: string;
      readonly status: 'active' | 'suspended' | 'revoked';
    },
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .update(tenantMemberships)
      .set({
        status: input.status,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(tenantMemberships.tenantId, input.tenantId),
          eq(tenantMemberships.id, input.membershipId),
        ),
      )
      .returning();

    const row = rows[0];
    if (!row) throw new Error('Tenant membership not found');
    return this.toMembershipRecord(row);
  }

  async promoteMembershipToUniversalUser(
    input: {
      readonly tenantId: TenantId;
      readonly membershipId: string;
      readonly userId: UserId;
    },
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const now = new Date();
    const rows = await executor
      .update(tenantMemberships)
      .set({
        userId: input.userId,
        passwordHash: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(tenantMemberships.tenantId, input.tenantId),
          eq(tenantMemberships.id, input.membershipId),
        ),
      )
      .returning();

    const row = rows[0];
    if (!row) throw new Error('Tenant membership not found');
    return this.toMembershipRecord(row);
  }

  async updateMembershipPasswordHash(
    input: {
      readonly tenantId: TenantId;
      readonly membershipId: string;
      readonly passwordHash: string;
    },
    tx?: TransactionContext,
  ): Promise<TenantMembershipRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .update(tenantMemberships)
      .set({
        passwordHash: input.passwordHash,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(tenantMemberships.tenantId, input.tenantId),
          eq(tenantMemberships.id, input.membershipId),
        ),
      )
      .returning();

    const row = rows[0];
    if (!row) throw new Error('Tenant membership not found');
    return this.toMembershipRecord(row);
  }

  async deleteMembershipPermanently(
    input: { readonly tenantId: TenantId; readonly membershipId: string },
    tx?: TransactionContext,
  ): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    await executor
      .delete(tenantMemberships)
      .where(
        and(
          eq(tenantMemberships.tenantId, input.tenantId),
          eq(tenantMemberships.id, input.membershipId),
        ),
      );
  }

  async insertMemberSession(
    input: {
      readonly tenantId: TenantId;
      readonly membershipId: string;
      readonly tokenHash: string;
      readonly expiresAt: Date;
    },
    tx?: TransactionContext,
  ): Promise<TenantMemberSessionRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const now = new Date();
    const rows = await executor
      .insert(tenantMemberSessions)
      .values({
        id: generateId(),
        tenantId: input.tenantId,
        membershipId: input.membershipId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const row = rows[0];
    if (!row) throw new Error('Failed to insert tenant member session');
    return {
      id: row.id,
      tenantId: asTenantId(row.tenantId),
      membershipId: row.membershipId,
      tokenHash: row.tokenHash,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    };
  }

  async findMemberSessionByTokenHash(
    tokenHash: string,
  ): Promise<TenantMemberSessionWithContext | null> {
    const rows = await this.db
      .select({
        sessionId: tenantMemberSessions.id,
        tenantId: tenantMemberSessions.tenantId,
        tenantSlug: tenants.slug,
        tenantStatus: tenants.status,
        membershipId: tenantMemberships.id,
        email: tenantMemberships.email,
        name: tenantMemberships.name,
        membershipStatus: tenantMemberships.status,
        userId: tenantMemberships.userId,
        expiresAt: tenantMemberSessions.expiresAt,
      })
      .from(tenantMemberSessions)
      .innerJoin(
        tenantMemberships,
        and(
          eq(tenantMemberSessions.tenantId, tenantMemberships.tenantId),
          eq(tenantMemberSessions.membershipId, tenantMemberships.id),
        ),
      )
      .innerJoin(tenants, eq(tenantMemberSessions.tenantId, tenants.id))
      .where(eq(tenantMemberSessions.tokenHash, tokenHash))
      .limit(1);

    const row = rows[0];
    if (!row) return null;

    return {
      sessionId: row.sessionId,
      tenantId: asTenantId(row.tenantId),
      tenantSlug: row.tenantSlug,
      tenantStatus: row.tenantStatus,
      membershipId: row.membershipId,
      email: row.email,
      name: row.name,
      membershipStatus: row.membershipStatus,
      userId: row.userId ? asUserId(row.userId) : null,
      expiresAt: row.expiresAt,
    };
  }

  async deleteMemberSessionByTokenHash(tokenHash: string, tx?: TransactionContext): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    await executor
      .delete(tenantMemberSessions)
      .where(eq(tenantMemberSessions.tokenHash, tokenHash));
  }

  async deleteMemberSessionsForUser(userId: UserId, tx?: TransactionContext): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    await executor
      .delete(tenantMemberSessions)
      .where(
        inArray(
          tenantMemberSessions.membershipId,
          executor
            .select({ id: tenantMemberships.id })
            .from(tenantMemberships)
            .where(eq(tenantMemberships.userId, userId)),
        ),
      );
  }

  async syncMembershipProfile(
    userId: UserId,
    profile: { readonly name: string; readonly email: string },
  ): Promise<void> {
    const email = profile.email.trim().toLowerCase();
    await this.db
      .update(tenantMemberships)
      .set({
        name: profile.name,
        email: sql`CASE WHEN EXISTS (
          SELECT 1 FROM tenant_memberships other
          WHERE other.tenant_id = "tenant_memberships"."tenant_id"
            AND other.id <> "tenant_memberships"."id"
            AND other.email = ${email}
        ) THEN "tenant_memberships"."email" ELSE ${email} END`,
        updatedAt: new Date(),
      })
      .where(eq(tenantMemberships.userId, userId));
  }

  async deleteMemberSessionsForMembership(
    input: { readonly tenantId: TenantId; readonly membershipId: string },
    tx?: TransactionContext,
  ): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    await executor
      .delete(tenantMemberSessions)
      .where(
        and(
          eq(tenantMemberSessions.tenantId, input.tenantId),
          eq(tenantMemberSessions.membershipId, input.membershipId),
        ),
      );
  }

  async insertMemberPasswordReset(
    input: {
      readonly tenantId: TenantId;
      readonly membershipId: string;
      readonly tokenHash: string;
      readonly expiresAt: Date;
    },
    tx?: TransactionContext,
  ): Promise<TenantMemberPasswordResetRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .insert(tenantMemberPasswordResets)
      .values({
        id: generateId(),
        tenantId: input.tenantId,
        membershipId: input.membershipId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
      })
      .returning();

    const row = rows[0];
    if (!row) throw new Error('Failed to insert password reset token');
    return {
      id: row.id,
      tenantId: asTenantId(row.tenantId),
      membershipId: row.membershipId,
      tokenHash: row.tokenHash,
      expiresAt: row.expiresAt,
      usedAt: row.usedAt,
      createdAt: row.createdAt,
    };
  }

  async findMemberPasswordResetByTokenHash(
    tokenHash: string,
    tx?: TransactionContext,
  ): Promise<TenantMemberPasswordResetRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(tenantMemberPasswordResets)
      .where(eq(tenantMemberPasswordResets.tokenHash, tokenHash))
      .limit(1);

    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      tenantId: asTenantId(row.tenantId),
      membershipId: row.membershipId,
      tokenHash: row.tokenHash,
      expiresAt: row.expiresAt,
      usedAt: row.usedAt,
      createdAt: row.createdAt,
    };
  }

  async markMemberPasswordResetUsed(resetId: string, tx?: TransactionContext): Promise<boolean> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .update(tenantMemberPasswordResets)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(tenantMemberPasswordResets.id, resetId),
          sql`${tenantMemberPasswordResets.usedAt} IS NULL`,
        ),
      )
      .returning({ id: tenantMemberPasswordResets.id });
    return rows.length > 0;
  }

  async expireMemberPasswordResetsForMembership(
    input: { readonly tenantId: TenantId; readonly membershipId: string },
    tx?: TransactionContext,
  ): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .update(tenantMemberPasswordResets)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(tenantMemberPasswordResets.tenantId, input.tenantId),
          eq(tenantMemberPasswordResets.membershipId, input.membershipId),
          sql`${tenantMemberPasswordResets.usedAt} IS NULL`,
        ),
      );
  }

  async expireMemberPasswordResetsForUser(userId: UserId, tx?: TransactionContext): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    await executor
      .update(tenantMemberPasswordResets)
      .set({ usedAt: new Date() })
      .where(
        and(
          sql`${tenantMemberPasswordResets.usedAt} IS NULL`,
          inArray(
            tenantMemberPasswordResets.membershipId,
            executor
              .select({ id: tenantMemberships.id })
              .from(tenantMemberships)
              .where(eq(tenantMemberships.userId, userId)),
          ),
        ),
      );
  }

  async listTenantMembershipsForUser(userId: UserId): Promise<readonly TenantMembershipRow[]> {
    const rows = await this.db
      .select({
        id: tenants.id,
        name: tenants.name,
        slug: tenants.slug,
        status: tenants.status,
        createdAt: tenants.createdAt,
        roleId: tenantMemberships.roleId,
        membershipStatus: tenantMemberships.status,
      })
      .from(tenantMemberships)
      .innerJoin(tenants, eq(tenantMemberships.tenantId, tenants.id))
      .where(and(eq(tenantMemberships.userId, userId), eq(tenantMemberships.status, 'active')));

    return rows.map((row) => ({
      id: asTenantId(row.id),
      name: row.name,
      slug: row.slug,
      status: row.status,
      createdAt: row.createdAt,
      roleId: row.roleId,
      membershipStatus: row.membershipStatus,
    }));
  }

  async findOfficeBySlug(
    tenantId: TenantId,
    slug: string,
    tx?: TransactionContext,
  ): Promise<OfficeEntity | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(offices)
      .where(and(eq(offices.tenantId, tenantId), eq(offices.slug, slug)))
      .limit(1);

    const row = rows[0];
    return row ? this.toOfficeEntity(row) : null;
  }

  async findOfficeById(
    tenantId: TenantId,
    officeId: OfficeId,
    tx?: TransactionContext,
  ): Promise<OfficeEntity | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(offices)
      .where(and(eq(offices.tenantId, tenantId), eq(offices.id, officeId)))
      .limit(1);

    const row = rows[0];
    return row ? this.toOfficeEntity(row) : null;
  }

  async officeExistsInTenant(
    tenantId: TenantId,
    officeId: OfficeId,
    tx?: TransactionContext,
  ): Promise<boolean> {
    const office = await this.findOfficeById(tenantId, officeId, tx);
    return office !== null && office.status === 'active';
  }

  async isRoleInUse(roleId: string, tx?: TransactionContext): Promise<boolean> {
    const executor = resolveDbExecutor(this.db, tx);
    const memberRows = await executor
      .select({ id: tenantMemberships.id })
      .from(tenantMemberships)
      .where(eq(tenantMemberships.roleId, roleId))
      .limit(1);
    if (memberRows.length > 0) return true;

    const additionalMemberRows = await executor
      .select({ id: tenantMemberRoles.id })
      .from(tenantMemberRoles)
      .where(eq(tenantMemberRoles.roleId, roleId))
      .limit(1);
    if (additionalMemberRows.length > 0) return true;

    const officeRows = await executor
      .select({ id: officeAssignments.id })
      .from(officeAssignments)
      .where(eq(officeAssignments.roleId, roleId))
      .limit(1);
    if (officeRows.length > 0) return true;

    const additionalOfficeRows = await executor
      .select({ id: officeAssignmentRoles.id })
      .from(officeAssignmentRoles)
      .where(eq(officeAssignmentRoles.roleId, roleId))
      .limit(1);
    if (additionalOfficeRows.length > 0) return true;

    const inviteRows = await executor
      .select({ id: tenantInvitations.id })
      .from(tenantInvitations)
      .where(
        and(
          eq(tenantInvitations.status, 'pending'),
          or(eq(tenantInvitations.roleId, roleId), eq(tenantInvitations.officeRoleId, roleId)),
        ),
      )
      .limit(1);

    return inviteRows.length > 0;
  }

  async insertOffice(
    input: {
      readonly tenantId: TenantId;
      readonly name: string;
      readonly slug: string;
    },
    tx?: TransactionContext,
  ): Promise<OfficeEntity> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .insert(offices)
      .values({
        id: generateId(),
        tenantId: input.tenantId,
        name: input.name,
        slug: input.slug,
        status: 'active',
      })
      .returning();

    const row = rows[0];
    if (!row) throw new Error('Failed to insert office');
    return this.toOfficeEntity(row);
  }

  async updateOffice(
    input: {
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
      readonly name?: string;
      readonly slug?: string;
      readonly status?: 'active' | 'archived';
    },
    tx?: TransactionContext,
  ): Promise<OfficeEntity> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .update(offices)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.slug !== undefined ? { slug: input.slug } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(offices.tenantId, input.tenantId), eq(offices.id, input.officeId)))
      .returning();

    const row = rows[0];
    if (!row) throw new Error('Office not found');
    return this.toOfficeEntity(row);
  }

  async listOfficesByTenant(tenantId: TenantId): Promise<readonly OfficeEntity[]> {
    const rows = await this.db
      .select()
      .from(offices)
      .where(and(eq(offices.tenantId, tenantId), eq(offices.status, 'active')));

    return rows.map((row) => this.toOfficeEntity(row));
  }

  async listOfficeAssignmentsByTenant(
    tenantId: TenantId,
  ): Promise<readonly OfficeAssignmentRecord[]> {
    const rows = await this.db
      .select()
      .from(officeAssignments)
      .where(eq(officeAssignments.tenantId, tenantId))
      .orderBy(asc(officeAssignments.createdAt));

    return rows.map((row) => this.toOfficeAssignmentRecord(row));
  }

  async listOfficeAssignmentsByOffice(
    tenantId: TenantId,
    officeId: OfficeId,
    tx?: TransactionContext,
  ): Promise<readonly OfficeAssignmentRecord[]> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(officeAssignments)
      .where(
        and(eq(officeAssignments.tenantId, tenantId), eq(officeAssignments.officeId, officeId)),
      )
      .orderBy(asc(officeAssignments.createdAt));

    return rows.map((row) => this.toOfficeAssignmentRecord(row));
  }

  async listActiveOfficeMemberRoles(
    tenantId: TenantId,
    officeId: OfficeId,
  ): Promise<readonly ActiveOfficeMemberRolesRecord[]> {
    const [activeMemberships, officeRows] = await Promise.all([
      this.db
        .select({
          membershipId: tenantMemberships.id,
          roleId: tenantMemberships.roleId,
          email: tenantMemberships.email,
        })
        .from(tenantMemberships)
        .where(
          and(eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.status, 'active')),
        ),
      this.db
        .select({
          assignmentId: officeAssignments.id,
          membershipId: officeAssignments.membershipId,
          roleId: officeAssignments.roleId,
          status: officeAssignments.status,
        })
        .from(officeAssignments)
        .where(
          and(eq(officeAssignments.tenantId, tenantId), eq(officeAssignments.officeId, officeId)),
        ),
    ]);

    if (activeMemberships.length === 0) return [];

    const assignmentByMembership = new Map(officeRows.map((row) => [row.membershipId, row]));
    const eligible = activeMemberships.filter((member) => {
      const assignment = assignmentByMembership.get(member.membershipId);
      return !assignment || assignment.status === 'active';
    });

    if (eligible.length === 0) return [];

    const membershipIds = eligible.map((m) => m.membershipId);
    const activeAssignmentIds = eligible
      .map((m) => assignmentByMembership.get(m.membershipId)?.assignmentId)
      .filter((id): id is string => id !== undefined);

    const [extraMemberRoles, extraOfficeRoles] = await Promise.all([
      this.listAdditionalRolesForMemberships(tenantId, membershipIds),
      activeAssignmentIds.length > 0
        ? this.listAdditionalRolesForOfficeAssignments(tenantId, activeAssignmentIds)
        : Promise.resolve(new Map<string, readonly string[]>()),
    ]);

    return eligible.map((member) => {
      const assignment = assignmentByMembership.get(member.membershipId);
      return {
        membershipId: member.membershipId,
        email: member.email,
        roleIds: [
          ...(member.roleId ? [member.roleId] : []),
          ...(extraMemberRoles.get(member.membershipId) ?? []),
          ...(assignment
            ? [
                ...(assignment.roleId ? [assignment.roleId] : []),
                ...(extraOfficeRoles.get(assignment.assignmentId) ?? []),
              ]
            : []),
        ],
      };
    });
  }

  async findOfficeAssignmentById(
    tenantId: TenantId,
    officeId: OfficeId,
    assignmentId: string,
    tx?: TransactionContext,
  ): Promise<OfficeAssignmentRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(officeAssignments)
      .where(
        and(
          eq(officeAssignments.tenantId, tenantId),
          eq(officeAssignments.officeId, officeId),
          eq(officeAssignments.id, assignmentId),
        ),
      )
      .limit(1);

    const row = rows[0];
    return row ? this.toOfficeAssignmentRecord(row) : null;
  }

  async findOfficeAssignmentByOfficeAndMembership(
    tenantId: TenantId,
    officeId: OfficeId,
    membershipId: string,
    tx?: TransactionContext,
  ): Promise<OfficeAssignmentRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(officeAssignments)
      .where(
        and(
          eq(officeAssignments.tenantId, tenantId),
          eq(officeAssignments.officeId, officeId),
          eq(officeAssignments.membershipId, membershipId),
        ),
      )
      .limit(1);

    const row = rows[0];
    return row ? this.toOfficeAssignmentRecord(row) : null;
  }

  async insertOfficeAssignment(
    input: {
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
      readonly membershipId: string;
      readonly roleId: string | null;
    },
    tx?: TransactionContext,
  ): Promise<OfficeAssignmentRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const now = new Date();
    const rows = await executor
      .insert(officeAssignments)
      .values({
        id: generateId(),
        tenantId: input.tenantId,
        officeId: input.officeId,
        membershipId: input.membershipId,
        roleId: input.roleId,
        status: 'active',
        isOwner: isOfficeOwnerRole(input.roleId),
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          officeAssignments.tenantId,
          officeAssignments.officeId,
          officeAssignments.membershipId,
        ],
        set: {
          roleId: input.roleId,
          status: 'active',
          isOwner: isOfficeOwnerRole(input.roleId),
          updatedAt: now,
        },
      })
      .returning();

    const row = rows[0];
    if (!row) throw new Error('Failed to insert office assignment');
    return this.toOfficeAssignmentRecord(row);
  }

  async updateOfficeAssignment(
    input: {
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
      readonly assignmentId: string;
      readonly roleId?: string | null;
      readonly status?: 'active' | 'revoked';
    },
    tx?: TransactionContext,
  ): Promise<OfficeAssignmentRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .update(officeAssignments)
      .set({
        ...(input.roleId !== undefined
          ? { roleId: input.roleId, isOwner: isOfficeOwnerRole(input.roleId) }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(officeAssignments.tenantId, input.tenantId),
          eq(officeAssignments.officeId, input.officeId),
          eq(officeAssignments.id, input.assignmentId),
        ),
      )
      .returning();

    const row = rows[0];
    if (!row) throw new Error('Office assignment not found');
    return this.toOfficeAssignmentRecord(row);
  }

  async findActiveOfficeOwner(
    tenantId: TenantId,
    officeId: OfficeId,
    tx?: TransactionContext,
  ): Promise<OfficeOwnerRecord | null> {
    const rows = await this.selectOfficeOwners(tenantId, officeId, tx);
    return rows[0] ?? null;
  }

  async listOfficeOwners(
    tenantId: TenantId,
    tx?: TransactionContext,
  ): Promise<readonly OfficeOwnerRecord[]> {
    return this.selectOfficeOwners(tenantId, null, tx);
  }

  private async selectOfficeOwners(
    tenantId: TenantId,
    officeId: OfficeId | null,
    tx?: TransactionContext,
  ): Promise<OfficeOwnerRecord[]> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select({
        officeId: officeAssignments.officeId,
        assignmentId: officeAssignments.id,
        membershipId: officeAssignments.membershipId,
        name: tenantMemberships.name,
        email: tenantMemberships.email,
      })
      .from(officeAssignments)
      .innerJoin(
        tenantMemberships,
        and(
          eq(tenantMemberships.tenantId, officeAssignments.tenantId),
          eq(tenantMemberships.id, officeAssignments.membershipId),
        ),
      )
      .where(
        and(
          eq(officeAssignments.tenantId, tenantId),
          officeId ? eq(officeAssignments.officeId, officeId) : undefined,
          eq(officeAssignments.isOwner, true),
          eq(officeAssignments.status, 'active'),
        ),
      );
    return rows.map((row) => ({ ...row, officeId: asOfficeId(row.officeId) }));
  }

  async findPendingInvitationByEmail(
    tenantId: TenantId,
    email: string,
    officeId?: OfficeId | null,
    tx?: TransactionContext,
  ): Promise<TenantInvitationEntity | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(tenantInvitations)
      .where(
        and(
          eq(tenantInvitations.tenantId, tenantId),
          eq(tenantInvitations.email, email),
          eq(tenantInvitations.status, 'pending'),
          officeId == null
            ? or(isNull(tenantInvitations.officeId), isNotNull(tenantInvitations.roleId))
            : and(eq(tenantInvitations.officeId, officeId), isNull(tenantInvitations.roleId)),
        ),
      )
      .limit(1);

    const row = rows[0];
    return row ? this.toInvitationEntity(row) : null;
  }

  async findInvitationByTokenHash(
    tokenHash: string,
    tx?: TransactionContext,
  ): Promise<TenantInvitationEntity | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const query = executor
      .select()
      .from(tenantInvitations)
      .where(eq(tenantInvitations.tokenHash, tokenHash))
      .limit(1);
    const rows = await (tx ? query.for('update') : query);

    const row = rows[0];
    return row ? this.toInvitationEntity(row) : null;
  }

  async findInvitationById(
    tenantId: TenantId,
    invitationId: string,
    tx?: TransactionContext,
  ): Promise<TenantInvitationEntity | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(tenantInvitations)
      .where(and(eq(tenantInvitations.tenantId, tenantId), eq(tenantInvitations.id, invitationId)))
      .limit(1);

    const row = rows[0];
    return row ? this.toInvitationEntity(row) : null;
  }

  async listInvitationsByTenant(tenantId: TenantId): Promise<readonly TenantInvitationEntity[]> {
    const rows = await this.db
      .select()
      .from(tenantInvitations)
      .where(eq(tenantInvitations.tenantId, tenantId))
      .orderBy(desc(tenantInvitations.createdAt));

    return rows.map((row) => this.toInvitationEntity(row));
  }

  async listInvitationsByOffice(
    tenantId: TenantId,
    officeId: OfficeId,
  ): Promise<readonly TenantInvitationEntity[]> {
    const rows = await this.db
      .select()
      .from(tenantInvitations)
      .where(
        and(
          eq(tenantInvitations.tenantId, tenantId),
          eq(tenantInvitations.officeId, officeId),
          isNull(tenantInvitations.roleId),
        ),
      )
      .orderBy(desc(tenantInvitations.createdAt));

    return rows.map((row) => this.toInvitationEntity(row));
  }

  async insertInvitation(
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
  ): Promise<TenantInvitationEntity> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .insert(tenantInvitations)
      .values({
        id: generateId(),
        tenantId: input.tenantId,
        email: input.email,
        roleId: input.roleId,
        officeId: input.officeId,
        officeRoleId: input.officeRoleId,
        tokenHash: input.tokenHash,
        status: 'pending',
        invitedByUserId: input.invitedByUserId,
        invitedByMembershipId: input.invitedByMembershipId,
        expiresAt: input.expiresAt,
      })
      .onConflictDoNothing()
      .returning();

    const row = rows[0];
    if (!row) throw invitationAlreadyPending();
    return this.toInvitationEntity(row);
  }

  async markInvitationAccepted(
    input: {
      readonly invitationId: string;
      readonly acceptedByUserId: UserId | null;
      readonly acceptedByMembershipId: string | null;
    },
    tx?: TransactionContext,
  ): Promise<TenantInvitationEntity> {
    const executor = resolveDbExecutor(this.db, tx);
    const now = new Date();
    const rows = await executor
      .update(tenantInvitations)
      .set({
        status: 'accepted',
        acceptedByUserId: input.acceptedByUserId,
        acceptedByMembershipId: input.acceptedByMembershipId,
        acceptedAt: now,
        updatedAt: now,
      })
      .where(eq(tenantInvitations.id, input.invitationId))
      .returning();

    const row = rows[0];
    if (!row) throw new Error('Invitation not found');
    return this.toInvitationEntity(row);
  }

  async markInvitationRevoked(
    input: {
      readonly tenantId: TenantId;
      readonly officeId?: OfficeId;
      readonly invitationId: string;
    },
    tx?: TransactionContext,
  ): Promise<TenantInvitationEntity | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const now = new Date();
    const rows = await executor
      .update(tenantInvitations)
      .set({
        status: 'revoked',
        revokedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(tenantInvitations.tenantId, input.tenantId),
          eq(tenantInvitations.id, input.invitationId),
          eq(tenantInvitations.status, 'pending'),
          ...(input.officeId ? [eq(tenantInvitations.officeId, input.officeId)] : []),
        ),
      )
      .returning();

    const row = rows[0];
    return row ? this.toInvitationEntity(row) : null;
  }

  async countAllTenants(): Promise<number> {
    const rows = await this.db.select({ value: count() }).from(tenants);
    return Number(rows[0]?.value ?? 0);
  }

  async getPlatformSummary(): Promise<PlatformSummaryStatsRecord> {
    const [statusRows, [officeRow], recentRows] = await Promise.all([
      this.db
        .select({ status: tenants.status, total: count() })
        .from(tenants)
        .groupBy(tenants.status),
      this.db.select({ total: count() }).from(offices).where(eq(offices.status, 'active')),
      this.db.select().from(tenants).orderBy(desc(tenants.createdAt), desc(tenants.id)).limit(5),
    ]);

    let active = 0;
    let suspended = 0;
    for (const row of statusRows) {
      if (row.status === 'active') active = Number(row.total);
      else if (row.status === 'suspended') suspended = Number(row.total);
    }

    return {
      tenants: {
        total: active + suspended,
        active,
        suspended,
      },
      officeCount: Number(officeRow?.total ?? 0),
      recentTenants: recentRows.map((row) => this.toTenantEntity(row)),
    };
  }

  async countActiveOfficesByTenant(tenantId: TenantId): Promise<number> {
    const [row] = await this.db
      .select({ total: count() })
      .from(offices)
      .where(and(eq(offices.tenantId, tenantId), eq(offices.status, 'active')));
    return Number(row?.total ?? 0);
  }

  async countActiveMembershipsByTenant(tenantId: TenantId): Promise<number> {
    const [row] = await this.db
      .select({ total: count() })
      .from(tenantMemberships)
      .where(and(eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.status, 'active')));
    return Number(row?.total ?? 0);
  }

  async countPendingInvitationsByTenant(
    tenantId: TenantId,
    now: Date = new Date(),
  ): Promise<number> {
    const [row] = await this.db
      .select({ total: count() })
      .from(tenantInvitations)
      .where(
        and(
          eq(tenantInvitations.tenantId, tenantId),
          eq(tenantInvitations.status, 'pending'),
          gt(tenantInvitations.expiresAt, now),
        ),
      );
    return Number(row?.total ?? 0);
  }

  async listActiveOfficeAssignmentsForMembership(
    tenantId: TenantId,
    membershipId: string,
    tx?: TransactionContext,
  ): Promise<readonly ActiveMembershipOfficeAssignment[]> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select({
        assignmentId: officeAssignments.id,
        officeId: officeAssignments.officeId,
        roleId: officeAssignments.roleId,
      })
      .from(officeAssignments)
      .innerJoin(
        offices,
        and(
          eq(officeAssignments.tenantId, offices.tenantId),
          eq(officeAssignments.officeId, offices.id),
        ),
      )
      .where(
        and(
          eq(officeAssignments.tenantId, tenantId),
          eq(officeAssignments.membershipId, membershipId),
          eq(officeAssignments.status, 'active'),
          eq(offices.status, 'active'),
        ),
      );

    if (rows.length === 0) {
      return [];
    }

    const additionalMap = await this.listAdditionalRolesForOfficeAssignments(
      tenantId,
      rows.map((r) => r.assignmentId),
      tx,
    );
    return rows.map((row) => ({
      officeId: asOfficeId(row.officeId),
      roleId: row.roleId,
      additionalRoleIds: additionalMap.get(row.assignmentId) ?? [],
    }));
  }

  async listAllTenantsWithStats(
    pagination: TenancyPaginationInput,
    ownerRoleId: string,
  ): Promise<TenancyPaginatedResult<PlatformTenantStatsRecord>> {
    const offset = (pagination.page - 1) * pagination.pageSize;
    const [totalRow] = await this.db.select({ value: count() }).from(tenants);
    const totalItems = Number(totalRow?.value ?? 0);
    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / pagination.pageSize);

    const tenantRows = await this.db
      .select()
      .from(tenants)
      .orderBy(desc(tenants.createdAt), desc(tenants.id))
      .limit(pagination.pageSize)
      .offset(offset);

    return this.buildTenantStatsPage(tenantRows, pagination, totalItems, totalPages, ownerRoleId);
  }

  async listTenantsByPlanKey(
    planKey: string,
    pagination: TenancyPaginationInput,
    ownerRoleId: string,
    tx?: TransactionContext,
  ): Promise<TenancyPaginatedResult<PlatformTenantStatsRecord>> {
    const executor = resolveDbExecutor(this.db, tx);
    const offset = (pagination.page - 1) * pagination.pageSize;
    const condition = eq(sql`lower(${tenants.planKey})`, planKey.toLowerCase());
    const [totalRow] = await executor.select({ value: count() }).from(tenants).where(condition);
    const totalItems = Number(totalRow?.value ?? 0);
    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / pagination.pageSize);

    const tenantRows = await executor
      .select()
      .from(tenants)
      .where(condition)
      .orderBy(desc(tenants.createdAt), desc(tenants.id))
      .limit(pagination.pageSize)
      .offset(offset);

    return this.buildTenantStatsPage(
      tenantRows,
      pagination,
      totalItems,
      totalPages,
      ownerRoleId,
      tx,
    );
  }

  private async buildTenantStatsPage(
    tenantRows: readonly (typeof tenants.$inferSelect)[],
    pagination: TenancyPaginationInput,
    totalItems: number,
    totalPages: number,
    ownerRoleId: string,
    tx?: TransactionContext,
  ): Promise<TenancyPaginatedResult<PlatformTenantStatsRecord>> {
    if (tenantRows.length === 0) {
      return {
        items: [],
        meta: { page: pagination.page, pageSize: pagination.pageSize, totalItems, totalPages },
      };
    }

    const executor = resolveDbExecutor(this.db, tx);
    const tenantIds = tenantRows.map((row) => row.id);
    const [memberCounts, officeCounts, ownerRows] = await Promise.all([
      executor
        .select({
          tenantId: tenantMemberships.tenantId,
          total: count(),
        })
        .from(tenantMemberships)
        .where(
          and(
            inArray(tenantMemberships.tenantId, tenantIds),
            eq(tenantMemberships.status, 'active'),
          ),
        )
        .groupBy(tenantMemberships.tenantId),
      executor
        .select({
          tenantId: offices.tenantId,
          total: count(),
        })
        .from(offices)
        .where(and(inArray(offices.tenantId, tenantIds), eq(offices.status, 'active')))
        .groupBy(offices.tenantId),
      executor
        .select({
          tenantId: tenantMemberships.tenantId,
          name: tenantMemberships.name,
        })
        .from(tenantMemberships)
        .where(
          and(
            inArray(tenantMemberships.tenantId, tenantIds),
            eq(tenantMemberships.roleId, ownerRoleId),
            eq(tenantMemberships.status, 'active'),
          ),
        )
        .orderBy(asc(tenantMemberships.createdAt), asc(tenantMemberships.id)),
    ]);

    const membersMap = new Map(memberCounts.map((row) => [row.tenantId, Number(row.total)]));
    const officesMap = new Map(officeCounts.map((row) => [row.tenantId, Number(row.total)]));
    const ownersMap = new Map<string, string>();
    for (const owner of ownerRows) {
      if (!ownersMap.has(owner.tenantId)) {
        ownersMap.set(owner.tenantId, owner.name);
      }
    }

    return {
      items: tenantRows.map((row) => ({
        id: asTenantId(row.id),
        name: row.name,
        slug: row.slug,
        status: row.status,
        memberCount: membersMap.get(row.id) ?? 0,
        officeCount: officesMap.get(row.id) ?? 0,
        ownerName: ownersMap.get(row.id) ?? '',
        planKey: row.planKey,
        lifecycleStatus: row.status === 'suspended' ? 'suspended' : 'active',
        createdAt: row.createdAt,
      })),
      meta: {
        page: pagination.page,
        pageSize: pagination.pageSize,
        totalItems,
        totalPages,
      },
    };
  }

  async countTenantsByPlanKeys(
    planKeys: readonly string[],
    tx?: TransactionContext,
  ): Promise<ReadonlyMap<string, number>> {
    const normalized = Array.from(new Set(planKeys.map((k) => k.toLowerCase())));
    if (normalized.length === 0) {
      return new Map();
    }
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select({
        planKeyLower: sql<string>`lower(${tenants.planKey})`,
        total: count(),
      })
      .from(tenants)
      .where(inArray(sql`lower(${tenants.planKey})`, normalized))
      .groupBy(sql`lower(${tenants.planKey})`);

    return new Map(rows.map((row) => [row.planKeyLower, Number(row.total)]));
  }

  async reassignTenantsPlanKey(
    fromPlanKeys: readonly string[],
    toPlanKey: string,
    tx?: TransactionContext,
  ): Promise<number> {
    const normalized = Array.from(new Set(fromPlanKeys.map((k) => k.toLowerCase())));
    if (normalized.length === 0) {
      return 0;
    }
    const executor = resolveDbExecutor(this.db, tx);
    const updated = await executor
      .update(tenants)
      .set({ planKey: toPlanKey, updatedAt: new Date() })
      .where(inArray(sql`lower(${tenants.planKey})`, normalized))
      .returning({ id: tenants.id });
    return updated.length;
  }

  async listTenantOfficesWithStats(
    tenantId: TenantId,
    pagination: TenancyPaginationInput,
  ): Promise<TenancyPaginatedResult<PlatformTenantOfficeStatsRecord>> {
    const offset = (pagination.page - 1) * pagination.pageSize;
    const [totalRow] = await this.db
      .select({ value: count() })
      .from(offices)
      .where(eq(offices.tenantId, tenantId));
    const totalItems = Number(totalRow?.value ?? 0);
    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / pagination.pageSize);

    const officeRows = await this.db
      .select()
      .from(offices)
      .where(eq(offices.tenantId, tenantId))
      .orderBy(desc(offices.createdAt), desc(offices.id))
      .limit(pagination.pageSize)
      .offset(offset);

    if (officeRows.length === 0) {
      return {
        items: [],
        meta: { page: pagination.page, pageSize: pagination.pageSize, totalItems, totalPages },
      };
    }

    const officeIds = officeRows.map((row) => row.id);
    const staffCounts = await this.db
      .select({
        officeId: officeAssignments.officeId,
        total: count(),
      })
      .from(officeAssignments)
      .where(
        and(
          eq(officeAssignments.tenantId, tenantId),
          inArray(officeAssignments.officeId, officeIds),
          eq(officeAssignments.status, 'active'),
        ),
      )
      .groupBy(officeAssignments.officeId);

    const staffMap = new Map(staffCounts.map((row) => [row.officeId, Number(row.total)]));

    return {
      items: officeRows.map((row) => ({
        id: asOfficeId(row.id),
        tenantId: asTenantId(row.tenantId),
        name: row.name,
        slug: row.slug,
        status: row.status,
        location: '',
        staffCount: staffMap.get(row.id) ?? 0,
        lifecycleStatus: row.status === 'archived' ? 'archived' : 'active',
        createdAt: row.createdAt,
      })),
      meta: {
        page: pagination.page,
        pageSize: pagination.pageSize,
        totalItems,
        totalPages,
      },
    };
  }

  private toTenantEntity(row: typeof tenants.$inferSelect): TenantEntity {
    return {
      id: asTenantId(row.id),
      name: row.name,
      slug: row.slug,
      status: row.status,
      createdAt: row.createdAt,
    };
  }

  private toOfficeEntity(row: typeof offices.$inferSelect): OfficeEntity {
    return {
      id: asOfficeId(row.id),
      tenantId: asTenantId(row.tenantId),
      name: row.name,
      slug: row.slug,
      status: row.status,
      createdAt: row.createdAt,
    };
  }

  private toMembershipRecord(row: typeof tenantMemberships.$inferSelect): TenantMembershipRecord {
    return {
      id: row.id,
      tenantId: asTenantId(row.tenantId),
      userId: row.userId ? asUserId(row.userId) : null,
      email: row.email,
      name: row.name,
      passwordHash: row.passwordHash,
      emailVerifiedAt: row.emailVerifiedAt,
      roleId: row.roleId,
      status: row.status,
      createdAt: row.createdAt,
    };
  }

  private toOfficeAssignmentRecord(
    row: typeof officeAssignments.$inferSelect,
  ): OfficeAssignmentRecord {
    return {
      id: row.id,
      tenantId: asTenantId(row.tenantId),
      officeId: asOfficeId(row.officeId),
      membershipId: row.membershipId,
      roleId: row.roleId,
      status: row.status,
      isOwner: row.isOwner,
      createdAt: row.createdAt,
    };
  }

  private toInvitationEntity(row: typeof tenantInvitations.$inferSelect): TenantInvitationEntity {
    return {
      id: row.id,
      tenantId: asTenantId(row.tenantId),
      email: row.email,
      roleId: row.roleId,
      officeId: row.officeId ? asOfficeId(row.officeId) : null,
      officeRoleId: row.officeRoleId,
      tokenHash: row.tokenHash,
      status: row.status,
      invitedByUserId: row.invitedByUserId ? asUserId(row.invitedByUserId) : null,
      invitedByMembershipId: row.invitedByMembershipId ?? null,
      acceptedByUserId: row.acceptedByUserId ? asUserId(row.acceptedByUserId) : null,
      acceptedByMembershipId: row.acceptedByMembershipId ?? null,
      expiresAt: row.expiresAt,
      acceptedAt: row.acceptedAt,
      revokedAt: row.revokedAt,
      createdAt: row.createdAt,
    };
  }
}
