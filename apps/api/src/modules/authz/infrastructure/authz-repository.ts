import { and, asc, desc, eq, inArray, isNull, notInArray, or } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import { generateId } from '../../../shared/id.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { asUserId, type UserId } from '../../authn/index.js';
import { PERMISSION_CATALOG } from '../domain/permission-catalog.js';
import {
  type AuditLogRecord,
  type AuthzRepositoryPort,
  asOfficeId,
  asTenantId,
  type OfficeId,
  type PermissionCatalogRecord,
  type PlatformAssignmentRecord,
  type PlatformRoleKey,
  type PlatformSecuritySettingsRecord,
  type RoleWithPermissionsRecord,
  SYSTEM_ROLE_DEFINITIONS,
  type SystemTenantRoleKey,
  type TenantId,
} from '../domain/policy.js';
import {
  auditLogs,
  permissions,
  platformRoleAssignments,
  platformSecuritySettings,
  rolePermissions,
  roles,
} from './schema.js';

export class DrizzleAuthzRepository implements AuthzRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async findRoleWithPermissions(
    roleId: string,
  ): Promise<{ readonly key: string; readonly permissions: readonly string[] } | null> {
    const roleRows = await this.db
      .select({ id: roles.id, key: roles.key })
      .from(roles)
      .where(eq(roles.id, roleId))
      .limit(1);

    const role = roleRows[0];
    if (!role) return null;

    const perms = await this.db
      .select({ permission: rolePermissions.permission })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, role.id));

    return {
      key: role.key,
      permissions: perms.map((p) => p.permission),
    };
  }

  async findRolesWithPermissionsByIds(
    roleIds: readonly string[],
    tx?: TransactionContext,
  ): Promise<
    ReadonlyMap<string, { readonly key: string; readonly permissions: readonly string[] }>
  > {
    const uniqueRoleIds = [...new Set(roleIds)];
    if (uniqueRoleIds.length === 0) {
      return new Map();
    }

    const executor = resolveDbExecutor(this.db, tx);
    const [roleRows, permRows] = await Promise.all([
      executor
        .select({ id: roles.id, key: roles.key })
        .from(roles)
        .where(inArray(roles.id, uniqueRoleIds)),
      executor
        .select({ roleId: rolePermissions.roleId, permission: rolePermissions.permission })
        .from(rolePermissions)
        .where(inArray(rolePermissions.roleId, uniqueRoleIds)),
    ]);

    const permsByRoleId = new Map<string, string[]>();
    for (const permRow of permRows) {
      const list = permsByRoleId.get(permRow.roleId);
      if (list) {
        list.push(permRow.permission);
      } else {
        permsByRoleId.set(permRow.roleId, [permRow.permission]);
      }
    }

    const result = new Map<
      string,
      { readonly key: string; readonly permissions: readonly string[] }
    >();
    for (const role of roleRows) {
      result.set(role.id, {
        key: role.key,
        permissions: permsByRoleId.get(role.id) ?? [],
      });
    }

    return result;
  }

  async findRoleById(
    roleId: string,
    tx?: TransactionContext,
  ): Promise<RoleWithPermissionsRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const roleRows = await executor.select().from(roles).where(eq(roles.id, roleId)).limit(1);

    const role = roleRows[0];
    if (!role) return null;

    const perms = await executor
      .select({ permission: rolePermissions.permission })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, role.id))
      .orderBy(asc(rolePermissions.permission));

    return this.toRoleWithPermissionsRecord(
      role,
      perms.map((p) => p.permission),
    );
  }

  async findRoleByScopeKey(
    input: {
      readonly tenantId: TenantId | null;
      readonly officeId: OfficeId | null;
      readonly scopeType: 'platform' | 'tenant' | 'office';
      readonly key: string;
    },
    tx?: TransactionContext,
  ): Promise<RoleWithPermissionsRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const tenantCondition =
      input.tenantId === null ? isNull(roles.tenantId) : eq(roles.tenantId, input.tenantId);
    const officeCondition =
      input.officeId === null ? isNull(roles.officeId) : eq(roles.officeId, input.officeId);

    const roleRows = await executor
      .select()
      .from(roles)
      .where(
        and(
          tenantCondition,
          officeCondition,
          eq(roles.scopeType, input.scopeType),
          eq(roles.key, input.key),
        ),
      )
      .limit(1);

    const role = roleRows[0];
    if (!role) return null;

    const perms = await executor
      .select({ permission: rolePermissions.permission })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, role.id))
      .orderBy(asc(rolePermissions.permission));

    return this.toRoleWithPermissionsRecord(
      role,
      perms.map((p) => p.permission),
    );
  }

  async listRolesForTenant(
    tenantId: TenantId,
    officeId?: OfficeId,
  ): Promise<readonly RoleWithPermissionsRecord[]> {
    const scopeFilter = officeId
      ? or(
          isNull(roles.tenantId),
          and(eq(roles.tenantId, tenantId), isNull(roles.officeId)),
          and(eq(roles.tenantId, tenantId), eq(roles.officeId, officeId)),
        )
      : or(isNull(roles.tenantId), eq(roles.tenantId, tenantId));

    const roleRows = await this.db
      .select()
      .from(roles)
      .where(scopeFilter)
      .orderBy(asc(roles.scopeType), asc(roles.name));

    return this.hydrateRolesWithPermissions(roleRows);
  }

  async listRolesForOffice(
    tenantId: TenantId,
    officeId: OfficeId,
  ): Promise<readonly RoleWithPermissionsRecord[]> {
    const roleRows = await this.db
      .select()
      .from(roles)
      .where(
        and(
          eq(roles.scopeType, 'office'),
          or(
            isNull(roles.tenantId),
            and(eq(roles.tenantId, tenantId), isNull(roles.officeId)),
            and(eq(roles.tenantId, tenantId), eq(roles.officeId, officeId)),
          ),
        ),
      )
      .orderBy(asc(roles.isSystem), asc(roles.name));

    return this.hydrateRolesWithPermissions(roleRows);
  }

  private async hydrateRolesWithPermissions(
    roleRows: ReadonlyArray<typeof roles.$inferSelect>,
  ): Promise<readonly RoleWithPermissionsRecord[]> {
    if (roleRows.length === 0) {
      return [];
    }

    const roleIds = roleRows.map((r) => r.id);
    const permRows = await this.db
      .select({ roleId: rolePermissions.roleId, permission: rolePermissions.permission })
      .from(rolePermissions)
      .where(inArray(rolePermissions.roleId, roleIds))
      .orderBy(asc(rolePermissions.permission));

    const permsByRoleId = new Map<string, string[]>();
    for (const row of permRows) {
      const existing = permsByRoleId.get(row.roleId);
      if (existing) {
        existing.push(row.permission);
      } else {
        permsByRoleId.set(row.roleId, [row.permission]);
      }
    }

    return roleRows.map((role) =>
      this.toRoleWithPermissionsRecord(role, permsByRoleId.get(role.id) ?? []),
    );
  }

  async insertCustomRole(
    input: {
      readonly tenantId: TenantId;
      readonly officeId: OfficeId | null;
      readonly scopeType: 'tenant' | 'office';
      readonly key: string;
      readonly name: string;
      readonly permissions: readonly string[];
    },
    tx?: TransactionContext,
  ): Promise<RoleWithPermissionsRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const roleId = generateId();
    const insertedRows = await executor
      .insert(roles)
      .values({
        id: roleId,
        tenantId: input.tenantId,
        officeId: input.officeId,
        scopeType: input.scopeType,
        key: input.key,
        name: input.name,
        isSystem: false,
      })
      .returning();

    const role = insertedRows[0];
    if (!role) {
      throw new Error('Failed to insert custom role');
    }

    const uniquePerms = [...new Set(input.permissions)].sort();
    if (uniquePerms.length > 0) {
      await executor
        .insert(rolePermissions)
        .values(
          uniquePerms.map((permission) => ({
            id: generateId(),
            roleId: role.id,
            permission,
          })),
        )
        .onConflictDoNothing();
    }

    return this.toRoleWithPermissionsRecord(role, uniquePerms);
  }

  async updateCustomRole(
    input: {
      readonly roleId: string;
      readonly name?: string;
      readonly permissions?: readonly string[];
    },
    tx?: TransactionContext,
  ): Promise<RoleWithPermissionsRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    if (input.name !== undefined) {
      await executor.update(roles).set({ name: input.name }).where(eq(roles.id, input.roleId));
    }

    if (input.permissions !== undefined) {
      await executor.delete(rolePermissions).where(eq(rolePermissions.roleId, input.roleId));
      const uniquePerms = [...new Set(input.permissions)].sort();
      if (uniquePerms.length > 0) {
        await executor
          .insert(rolePermissions)
          .values(
            uniquePerms.map((permission) => ({
              id: generateId(),
              roleId: input.roleId,
              permission,
            })),
          )
          .onConflictDoNothing();
      }
    }

    const updated = await this.findRoleById(input.roleId, tx);
    if (!updated) {
      throw new Error(`Role not found after update: ${input.roleId}`);
    }
    return updated;
  }

  async deleteCustomRole(roleId: string, tx?: TransactionContext): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    await executor.delete(roles).where(eq(roles.id, roleId));
  }

  async listPermissionCatalog(): Promise<readonly PermissionCatalogRecord[]> {
    await this.ensurePermissionsSeeded();
    const rows = await this.db.select().from(permissions).orderBy(asc(permissions.catalogCode));

    return rows.map((row) => ({
      id: row.id,
      catalogCode: row.catalogCode,
      key: row.key,
      scopeType: row.scopeType,
      moduleKey: row.moduleKey,
      description: row.description,
      isActive: row.isActive,
    }));
  }

  async listAuditLogs(input: {
    readonly tenantId?: TenantId;
    readonly officeId?: OfficeId;
    readonly scopeType?: 'authn' | 'platform' | 'tenant' | 'office';
    readonly action?: string;
    readonly limit?: number;
  }): Promise<readonly AuditLogRecord[]> {
    const conditions = [];
    if (input.tenantId) {
      conditions.push(eq(auditLogs.tenantId, input.tenantId));
    }
    if (input.officeId) {
      conditions.push(eq(auditLogs.officeId, input.officeId));
    }
    if (input.scopeType) {
      conditions.push(eq(auditLogs.scopeType, input.scopeType));
    }
    if (input.action) {
      conditions.push(eq(auditLogs.action, input.action));
    }

    const cappedLimit = Math.min(Math.max(input.limit ?? 50, 1), 100);
    const rows = await this.db
      .select()
      .from(auditLogs)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(auditLogs.createdAt))
      .limit(cappedLimit);

    return rows.map((row) => ({
      id: row.id,
      actorUserId: row.actorUserId ? asUserId(row.actorUserId) : null,
      tenantId: row.tenantId ? asTenantId(row.tenantId) : null,
      officeId: row.officeId ? asOfficeId(row.officeId) : null,
      scopeType: row.scopeType,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      metadata: row.metadata,
      createdAt: row.createdAt,
    }));
  }

  async findRoleKeysByIds(roleIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (roleIds.length === 0) {
      return new Map();
    }
    const rows = await this.db
      .select({ id: roles.id, key: roles.key })
      .from(roles)
      .where(inArray(roles.id, [...roleIds]));

    return new Map(rows.map((r) => [r.id, r.key]));
  }

  async ensurePermissionsSeeded(tx?: TransactionContext): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    await executor
      .insert(permissions)
      .values(
        PERMISSION_CATALOG.map((entry) => ({
          id: generateId(),
          catalogCode: entry.catalogCode,
          key: entry.key,
          scopeType: entry.scopeType,
          moduleKey: entry.moduleKey,
          description: entry.description,
          isActive: entry.isActive,
        })),
      )
      .onConflictDoNothing();
  }

  async ensureSystemRolesSeeded(
    tx?: TransactionContext,
  ): Promise<Readonly<Record<SystemTenantRoleKey, string>>> {
    const executor = resolveDbExecutor(this.db, tx);
    await this.ensurePermissionsSeeded(tx);
    const roleIds = {} as Record<SystemTenantRoleKey, string>;

    for (const [key, def] of Object.entries(SYSTEM_ROLE_DEFINITIONS) as Array<
      [SystemTenantRoleKey, (typeof SYSTEM_ROLE_DEFINITIONS)[SystemTenantRoleKey]]
    >) {
      const existing = await executor
        .select({ id: roles.id })
        .from(roles)
        .where(and(isNull(roles.tenantId), eq(roles.scopeType, def.scopeType), eq(roles.key, key)))
        .limit(1);

      let roleId = existing[0]?.id;
      if (!roleId) {
        const inserted = await executor
          .insert(roles)
          .values({
            id: generateId(),
            tenantId: null,
            officeId: null,
            scopeType: def.scopeType,
            key,
            name: def.name,
            isSystem: true,
          })
          .onConflictDoNothing()
          .returning({ id: roles.id });

        if (inserted[0]?.id) {
          roleId = inserted[0].id;
        } else {
          const refetched = await executor
            .select({ id: roles.id })
            .from(roles)
            .where(
              and(isNull(roles.tenantId), eq(roles.scopeType, def.scopeType), eq(roles.key, key)),
            )
            .limit(1);
          roleId = refetched[0]?.id;
        }
      }

      if (!roleId) {
        throw new Error(`Failed to seed system role: ${key}`);
      }

      roleIds[key] = roleId;

      // Never empty the set: a request running between a delete-all and the re-insert would see a
      // built-in owner with no permissions and get 403. Remove only stale keys, then add missing ones.
      await executor
        .delete(rolePermissions)
        .where(
          def.permissions.length > 0
            ? and(
                eq(rolePermissions.roleId, roleId),
                notInArray(rolePermissions.permission, [...def.permissions]),
              )
            : eq(rolePermissions.roleId, roleId),
        );
      if (def.permissions.length > 0) {
        await executor
          .insert(rolePermissions)
          .values(
            def.permissions.map((permission) => ({
              id: generateId(),
              roleId,
              permission,
            })),
          )
          .onConflictDoNothing();
      }
    }

    return roleIds;
  }

  async findActivePlatformAssignment(
    userId: UserId,
    tx?: TransactionContext,
  ): Promise<PlatformAssignmentRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(platformRoleAssignments)
      .where(
        and(
          eq(platformRoleAssignments.userId, userId),
          eq(platformRoleAssignments.status, 'active'),
        ),
      )
      .limit(1);

    const row = rows[0];
    return row ? this.toPlatformRecord(row) : null;
  }

  async findPlatformAssignmentByUserId(
    userId: UserId,
    tx?: TransactionContext,
  ): Promise<PlatformAssignmentRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(platformRoleAssignments)
      .where(eq(platformRoleAssignments.userId, userId))
      .limit(1);

    const row = rows[0];
    return row ? this.toPlatformRecord(row) : null;
  }

  async findActiveSuperAdmin(tx?: TransactionContext): Promise<PlatformAssignmentRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(platformRoleAssignments)
      .where(
        and(
          eq(platformRoleAssignments.roleKey, 'super_admin'),
          eq(platformRoleAssignments.status, 'active'),
        ),
      )
      .limit(1);

    const row = rows[0];
    return row ? this.toPlatformRecord(row) : null;
  }

  async listPlatformAssignments(): Promise<readonly PlatformAssignmentRecord[]> {
    const rows = await this.db
      .select()
      .from(platformRoleAssignments)
      .orderBy(asc(platformRoleAssignments.createdAt));

    return rows.map((row) => this.toPlatformRecord(row));
  }

  async insertPlatformAssignment(
    input: {
      readonly userId: UserId;
      readonly roleKey: PlatformRoleKey;
      readonly grantedByUserId: UserId | null;
    },
    tx?: TransactionContext,
  ): Promise<PlatformAssignmentRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .insert(platformRoleAssignments)
      .values({
        id: generateId(),
        userId: input.userId,
        roleKey: input.roleKey,
        status: 'active',
        grantedByUserId: input.grantedByUserId,
      })
      .returning();

    const row = rows[0];
    if (!row) {
      throw new Error('Failed to insert platform role assignment');
    }
    return this.toPlatformRecord(row);
  }

  async findPlatformSecuritySettings(
    tx?: TransactionContext,
  ): Promise<PlatformSecuritySettingsRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(platformSecuritySettings)
      .where(eq(platformSecuritySettings.id, 'default'))
      .limit(1);

    const row = rows[0];
    if (!row) return null;

    return {
      requirePlatformMfa: row.requirePlatformMfa,
      updatedAt: row.updatedAt,
    };
  }

  async upsertPlatformSecuritySettings(
    input: {
      readonly requirePlatformMfa: boolean;
      readonly updatedByUserId: UserId;
    },
    tx?: TransactionContext,
  ): Promise<PlatformSecuritySettingsRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const now = new Date();
    const rows = await executor
      .insert(platformSecuritySettings)
      .values({
        id: 'default',
        requirePlatformMfa: input.requirePlatformMfa,
        updatedByUserId: input.updatedByUserId,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: platformSecuritySettings.id,
        set: {
          requirePlatformMfa: input.requirePlatformMfa,
          updatedByUserId: input.updatedByUserId,
          updatedAt: now,
        },
      })
      .returning();

    const row = rows[0];
    if (!row) {
      throw new Error('Failed to update platform security settings');
    }

    return {
      requirePlatformMfa: row.requirePlatformMfa,
      updatedAt: row.updatedAt,
    };
  }

  async findPlatformAssignmentById(
    assignmentId: string,
    tx?: TransactionContext,
  ): Promise<PlatformAssignmentRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(platformRoleAssignments)
      .where(eq(platformRoleAssignments.id, assignmentId))
      .limit(1);

    const row = rows[0];
    return row ? this.toPlatformRecord(row) : null;
  }

  async updatePlatformAssignmentStatus(
    input: {
      readonly assignmentId: string;
      readonly status: 'active' | 'revoked';
    },
    tx?: TransactionContext,
  ): Promise<PlatformAssignmentRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .update(platformRoleAssignments)
      .set({
        status: input.status,
        updatedAt: new Date(),
      })
      .where(eq(platformRoleAssignments.id, input.assignmentId))
      .returning();

    const row = rows[0];
    if (!row) {
      throw new Error(`Platform role assignment not found: ${input.assignmentId}`);
    }
    return this.toPlatformRecord(row);
  }

  private toPlatformRecord(
    row: typeof platformRoleAssignments.$inferSelect,
  ): PlatformAssignmentRecord {
    return {
      id: row.id,
      userId: asUserId(row.userId),
      roleKey: row.roleKey,
      status: row.status,
      createdAt: row.createdAt,
    };
  }

  private toRoleWithPermissionsRecord(
    row: typeof roles.$inferSelect,
    permissionsList: readonly string[],
  ): RoleWithPermissionsRecord {
    return {
      id: row.id,
      tenantId: row.tenantId ? asTenantId(row.tenantId) : null,
      officeId: row.officeId ? asOfficeId(row.officeId) : null,
      scopeType: row.scopeType,
      key: row.key,
      name: row.name,
      isSystem: row.isSystem,
      permissions: permissionsList,
      createdAt: row.createdAt,
    };
  }
}
