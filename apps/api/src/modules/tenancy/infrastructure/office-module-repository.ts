import type { OfficeModuleKey } from '@qrew/contracts';
import { and, asc, eq } from 'drizzle-orm';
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
  OfficeModuleRecord,
  OfficeModuleRef,
  OfficeModuleRepositoryPort,
} from '../domain/office-modules.js';
import { officeModuleGrants, officeModules, tenantModuleGrants } from './schema.js';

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

  async listModules(office: OfficeModuleRef): Promise<readonly OfficeModuleRecord[]> {
    const rows = await this.db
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
    // Compatibility bridge until platform grant endpoints land: ensure parent grant rows exist.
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
}
