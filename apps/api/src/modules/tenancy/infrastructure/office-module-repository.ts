import type { OfficeModuleKey } from '@qrew/contracts';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import {
  asOfficeId,
  asTenantId,
  type OfficeId,
  type OfficeModuleLookupPort,
  type TenantId,
} from '../../authz/index.js';
import type {
  OfficeModuleConfigRecord,
  OfficeModuleRecord,
  OfficeModuleRef,
  OfficeModuleRepositoryPort,
  TenantModuleConfigRecord,
} from '../domain/office-modules.js';
import {
  officeModuleGrants,
  officeModules,
  offices,
  tenantModuleGrants,
  tenants,
} from './schema.js';

function toModule(row: typeof officeModules.$inferSelect): OfficeModuleRecord {
  return {
    ...row,
    tenantId: asTenantId(row.tenantId),
    officeId: asOfficeId(row.officeId),
    moduleKey: row.moduleKey as OfficeModuleKey,
  };
}

function moduleScope({ tenantId, officeId }: OfficeModuleRef) {
  return and(eq(officeModules.tenantId, tenantId), eq(officeModules.officeId, officeId));
}

export class DrizzleOfficeModuleRepository
  implements OfficeModuleRepositoryPort, OfficeModuleLookupPort
{
  constructor(private readonly db: AppDatabase) {}

  async listModules(
    office: OfficeModuleRef,
    tx?: TransactionContext,
  ): Promise<readonly OfficeModuleRecord[]> {
    const rows = await resolveDbExecutor(this.db, tx)
      .select()
      .from(officeModules)
      .where(moduleScope(office))
      .orderBy(asc(officeModules.moduleKey));
    return rows.map(toModule);
  }

  async listEnabledModulesByTenant(
    tenantId: TenantId,
  ): Promise<ReadonlyMap<OfficeId, readonly string[]>> {
    const rows = await this.db
      .select({ officeId: officeModules.officeId, moduleKey: officeModules.moduleKey })
      .from(officeModules)
      .where(eq(officeModules.tenantId, tenantId))
      .orderBy(asc(officeModules.moduleKey));
    const byOffice = new Map<OfficeId, string[]>();
    for (const row of rows) {
      const officeId = asOfficeId(row.officeId);
      byOffice.set(officeId, [...(byOffice.get(officeId) ?? []), row.moduleKey]);
    }
    return byOffice;
  }

  async isModuleEnabled(office: OfficeModuleRef, moduleKey: OfficeModuleKey): Promise<boolean> {
    const rows = await this.db
      .select({ moduleKey: officeModules.moduleKey })
      .from(officeModules)
      .where(and(moduleScope(office), eq(officeModules.moduleKey, moduleKey)))
      .limit(1);
    return rows.length > 0;
  }

  async grantTenantModule(
    input: {
      readonly tenantId: TenantId;
      readonly moduleKey: OfficeModuleKey;
      readonly grantedBy: string | null;
    },
    tx?: TransactionContext,
  ): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .insert(tenantModuleGrants)
      .values(input)
      .onConflictDoNothing();
  }

  async grantOfficeModule(
    input: OfficeModuleRef & {
      readonly moduleKey: OfficeModuleKey;
      readonly grantedBy: string | null;
    },
    tx?: TransactionContext,
  ): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .insert(officeModuleGrants)
      .values(input)
      .onConflictDoNothing();
  }

  async enableModule(
    input: OfficeModuleRef & {
      readonly moduleKey: OfficeModuleKey;
      readonly enabledBy: string | null;
    },
    tx?: TransactionContext,
  ): Promise<{ readonly record: OfficeModuleRecord; readonly created: boolean }> {
    const executor = resolveDbExecutor(this.db, tx);
    // Compatibility bridge until onboard-shop is updated in Issue 4.
    await executor
      .insert(tenantModuleGrants)
      .values({
        tenantId: input.tenantId,
        moduleKey: input.moduleKey,
        grantedBy: null,
      })
      .onConflictDoNothing();
    await executor
      .insert(officeModuleGrants)
      .values({
        tenantId: input.tenantId,
        officeId: input.officeId,
        moduleKey: input.moduleKey,
        grantedBy: null,
      })
      .onConflictDoNothing();

    const [inserted] = await executor
      .insert(officeModules)
      .values(input)
      .onConflictDoNothing()
      .returning();
    if (inserted) {
      return { record: toModule(inserted), created: true };
    }
    const [existing] = await executor
      .select()
      .from(officeModules)
      .where(and(moduleScope(input), eq(officeModules.moduleKey, input.moduleKey)));
    if (!existing) {
      throw new Error(`Failed to enable office module: ${input.moduleKey}`);
    }
    return { record: toModule(existing), created: false };
  }

  async disableModule(
    office: OfficeModuleRef,
    moduleKey: OfficeModuleKey,
    tx?: TransactionContext,
  ): Promise<boolean> {
    const deleted = await resolveDbExecutor(this.db, tx)
      .delete(officeModules)
      .where(and(moduleScope(office), eq(officeModules.moduleKey, moduleKey)))
      .returning({ moduleKey: officeModules.moduleKey });
    return deleted.length > 0;
  }

  async findTenantModuleConfig(
    tenantId: TenantId,
    tx?: TransactionContext,
  ): Promise<TenantModuleConfigRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const [tenant] = await executor
      .select({ allowModuleToggle: tenants.allowModuleToggle })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    if (!tenant) {
      return null;
    }
    const grantRows = await executor
      .select({ moduleKey: tenantModuleGrants.moduleKey })
      .from(tenantModuleGrants)
      .where(eq(tenantModuleGrants.tenantId, tenantId))
      .orderBy(asc(tenantModuleGrants.moduleKey));
    return {
      allowModuleToggle: tenant.allowModuleToggle,
      granted: grantRows.map((row) => row.moduleKey as OfficeModuleKey),
    };
  }

  async updateTenantAllowModuleToggle(
    tenantId: TenantId,
    allowModuleToggle: boolean,
    tx?: TransactionContext,
  ): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .update(tenants)
      .set({ allowModuleToggle, updatedAt: new Date() })
      .where(eq(tenants.id, tenantId));
  }

  async grantTenantModules(
    tenantId: TenantId,
    moduleKeys: readonly OfficeModuleKey[],
    grantedBy: string | null,
    tx?: TransactionContext,
  ): Promise<void> {
    if (moduleKeys.length === 0) return;
    await resolveDbExecutor(this.db, tx)
      .insert(tenantModuleGrants)
      .values(moduleKeys.map((moduleKey) => ({ tenantId, moduleKey, grantedBy })))
      .onConflictDoNothing();
  }

  async revokeTenantModules(
    tenantId: TenantId,
    moduleKeys: readonly OfficeModuleKey[],
    tx?: TransactionContext,
  ): Promise<void> {
    if (moduleKeys.length === 0) return;
    await resolveDbExecutor(this.db, tx)
      .delete(tenantModuleGrants)
      .where(
        and(
          eq(tenantModuleGrants.tenantId, tenantId),
          inArray(tenantModuleGrants.moduleKey, [...moduleKeys]),
        ),
      );
  }

  async findOfficeModuleConfig(
    office: OfficeModuleRef,
    tx?: TransactionContext,
  ): Promise<OfficeModuleConfigRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const [existingOffice] = await executor
      .select({ id: offices.id })
      .from(offices)
      .where(and(eq(offices.tenantId, office.tenantId), eq(offices.id, office.officeId)))
      .limit(1);
    if (!existingOffice) {
      return null;
    }

    const [tenantGrantRows, officeGrantRows, enabledRows] = await Promise.all([
      executor
        .select({ moduleKey: tenantModuleGrants.moduleKey })
        .from(tenantModuleGrants)
        .where(eq(tenantModuleGrants.tenantId, office.tenantId))
        .orderBy(asc(tenantModuleGrants.moduleKey)),
      executor
        .select({ moduleKey: officeModuleGrants.moduleKey })
        .from(officeModuleGrants)
        .where(
          and(
            eq(officeModuleGrants.tenantId, office.tenantId),
            eq(officeModuleGrants.officeId, office.officeId),
          ),
        )
        .orderBy(asc(officeModuleGrants.moduleKey)),
      executor
        .select({ moduleKey: officeModules.moduleKey })
        .from(officeModules)
        .where(moduleScope(office))
        .orderBy(asc(officeModules.moduleKey)),
    ]);

    return {
      tenantGranted: tenantGrantRows.map((row) => row.moduleKey as OfficeModuleKey),
      granted: officeGrantRows.map((row) => row.moduleKey as OfficeModuleKey),
      enabled: enabledRows.map((row) => row.moduleKey as OfficeModuleKey),
    };
  }

  async grantOfficeModules(
    office: OfficeModuleRef,
    moduleKeys: readonly OfficeModuleKey[],
    grantedBy: string | null,
    tx?: TransactionContext,
  ): Promise<void> {
    if (moduleKeys.length === 0) return;
    await resolveDbExecutor(this.db, tx)
      .insert(officeModuleGrants)
      .values(
        moduleKeys.map((moduleKey) => ({
          tenantId: office.tenantId,
          officeId: office.officeId,
          moduleKey,
          grantedBy,
        })),
      )
      .onConflictDoNothing();
  }

  async revokeOfficeModules(
    office: OfficeModuleRef,
    moduleKeys: readonly OfficeModuleKey[],
    tx?: TransactionContext,
  ): Promise<void> {
    if (moduleKeys.length === 0) return;
    await resolveDbExecutor(this.db, tx)
      .delete(officeModuleGrants)
      .where(
        and(
          eq(officeModuleGrants.tenantId, office.tenantId),
          eq(officeModuleGrants.officeId, office.officeId),
          inArray(officeModuleGrants.moduleKey, [...moduleKeys]),
        ),
      );
  }

  async enableOfficeModules(
    office: OfficeModuleRef,
    moduleKeys: readonly OfficeModuleKey[],
    enabledBy: string | null,
    tx?: TransactionContext,
  ): Promise<readonly OfficeModuleKey[]> {
    if (moduleKeys.length === 0) return [];
    const inserted = await resolveDbExecutor(this.db, tx)
      .insert(officeModules)
      .values(
        moduleKeys.map((moduleKey) => ({
          tenantId: office.tenantId,
          officeId: office.officeId,
          moduleKey,
          enabledBy,
        })),
      )
      .onConflictDoNothing()
      .returning({ moduleKey: officeModules.moduleKey });
    return inserted.map((row) => row.moduleKey as OfficeModuleKey);
  }

  async disableOfficeModules(
    office: OfficeModuleRef,
    moduleKeys: readonly OfficeModuleKey[],
    tx?: TransactionContext,
  ): Promise<void> {
    if (moduleKeys.length === 0) return;
    await resolveDbExecutor(this.db, tx)
      .delete(officeModules)
      .where(and(moduleScope(office), inArray(officeModules.moduleKey, [...moduleKeys])));
  }

  async isTenantModuleToggleAllowed(tenantId: TenantId, tx?: TransactionContext): Promise<boolean> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ allowModuleToggle: tenants.allowModuleToggle })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    return row?.allowModuleToggle ?? false;
  }

  async hasOfficeModuleGrant(
    office: OfficeModuleRef,
    moduleKey: OfficeModuleKey,
    tx?: TransactionContext,
  ): Promise<boolean> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ moduleKey: officeModuleGrants.moduleKey })
      .from(officeModuleGrants)
      .where(
        and(
          eq(officeModuleGrants.tenantId, office.tenantId),
          eq(officeModuleGrants.officeId, office.officeId),
          eq(officeModuleGrants.moduleKey, moduleKey),
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  async lockTenant(tenantId: TenantId, tx: TransactionContext): Promise<boolean> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .for('update');
    return Boolean(row);
  }

  async listOfficeGrantsForModules(
    tenantId: TenantId,
    moduleKeys: readonly OfficeModuleKey[],
    tx?: TransactionContext,
  ): Promise<readonly { readonly officeId: OfficeId; readonly moduleKey: OfficeModuleKey }[]> {
    if (moduleKeys.length === 0) return [];
    const rows = await resolveDbExecutor(this.db, tx)
      .select({
        officeId: officeModuleGrants.officeId,
        moduleKey: officeModuleGrants.moduleKey,
      })
      .from(officeModuleGrants)
      .where(
        and(
          eq(officeModuleGrants.tenantId, tenantId),
          inArray(officeModuleGrants.moduleKey, [...moduleKeys]),
        ),
      )
      .orderBy(asc(officeModuleGrants.officeId), asc(officeModuleGrants.moduleKey));
    return rows.map((row) => ({
      officeId: asOfficeId(row.officeId),
      moduleKey: row.moduleKey as OfficeModuleKey,
    }));
  }

  async findOfficeAdminRoleManagement(
    office: OfficeModuleRef,
    tx?: TransactionContext,
  ): Promise<boolean | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ officeAdminRoleManagement: offices.officeAdminRoleManagement })
      .from(offices)
      .where(and(eq(offices.tenantId, office.tenantId), eq(offices.id, office.officeId)))
      .limit(1);
    return row ? row.officeAdminRoleManagement : null;
  }

  async isOfficeAdminRoleManagementEnabled(
    office: OfficeModuleRef,
    tx?: TransactionContext,
  ): Promise<boolean> {
    return (await this.findOfficeAdminRoleManagement(office, tx)) ?? false;
  }

  async listOfficeAdminRoleManagementByTenant(
    tenantId: TenantId,
  ): Promise<ReadonlyMap<OfficeId, boolean>> {
    const rows = await this.db
      .select({ id: offices.id, officeAdminRoleManagement: offices.officeAdminRoleManagement })
      .from(offices)
      .where(eq(offices.tenantId, tenantId));
    return new Map(rows.map((row) => [asOfficeId(row.id), row.officeAdminRoleManagement]));
  }

  async updateOfficeAdminRoleManagement(
    office: OfficeModuleRef,
    enabled: boolean,
    tx?: TransactionContext,
  ): Promise<boolean> {
    const updated = await resolveDbExecutor(this.db, tx)
      .update(offices)
      .set({ officeAdminRoleManagement: enabled, updatedAt: new Date() })
      .where(and(eq(offices.tenantId, office.tenantId), eq(offices.id, office.officeId)))
      .returning({ id: offices.id });
    return updated.length > 0;
  }
}
