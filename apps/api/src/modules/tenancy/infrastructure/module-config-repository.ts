import type { ModuleSectionKey, OfficeModuleKey } from '@qrew/contracts';
import { and, asc, eq } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import { ConflictError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { asOfficeId, asTenantId, type TenantId } from '../../authz/index.js';
import type {
  ModuleConfigRepositoryPort,
  OfficeModuleConfigEntry,
  OfficeModuleSectionSwitchEntry,
  TenantLabelsRecord,
} from '../domain/module-config.js';
import type { OfficeModuleRef } from '../domain/office-modules.js';
import { officeModuleConfigs, officeModuleSectionSwitches, tenantLabels } from './schema.js';

function toConfigEntry(row: typeof officeModuleConfigs.$inferSelect): OfficeModuleConfigEntry {
  return {
    tenantId: asTenantId(row.tenantId),
    officeId: asOfficeId(row.officeId),
    moduleKey: row.moduleKey as OfficeModuleKey,
    config: row.config,
    version: row.version,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
  };
}

function toSectionSwitchEntry(
  row: typeof officeModuleSectionSwitches.$inferSelect,
): OfficeModuleSectionSwitchEntry {
  return {
    tenantId: asTenantId(row.tenantId),
    officeId: asOfficeId(row.officeId),
    moduleKey: row.moduleKey as OfficeModuleKey,
    sections: row.sections as Partial<Record<ModuleSectionKey, boolean>>,
    version: row.version,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
  };
}

function toTenantLabels(row: typeof tenantLabels.$inferSelect): TenantLabelsRecord {
  return {
    tenantId: asTenantId(row.tenantId),
    labels: row.labels,
    terms: row.terms,
    version: row.version,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
  };
}

function versionConflict(currentVersion: number): ConflictError {
  return new ConflictError(
    'CONFIG_VERSION_CONFLICT',
    'Configuration was modified by another request; reload and try again',
    undefined,
    { currentVersion },
  );
}

export class DrizzleModuleConfigRepository implements ModuleConfigRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async findModuleConfig(
    office: OfficeModuleRef,
    moduleKey: OfficeModuleKey,
    tx?: TransactionContext,
  ): Promise<OfficeModuleConfigEntry | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select()
      .from(officeModuleConfigs)
      .where(
        and(
          eq(officeModuleConfigs.tenantId, office.tenantId),
          eq(officeModuleConfigs.officeId, office.officeId),
          eq(officeModuleConfigs.moduleKey, moduleKey),
        ),
      )
      .limit(1);
    return row ? toConfigEntry(row) : null;
  }

  async listOfficeModuleConfigs(
    office: OfficeModuleRef,
    tx?: TransactionContext,
  ): Promise<readonly OfficeModuleConfigEntry[]> {
    const rows = await resolveDbExecutor(this.db, tx)
      .select()
      .from(officeModuleConfigs)
      .where(
        and(
          eq(officeModuleConfigs.tenantId, office.tenantId),
          eq(officeModuleConfigs.officeId, office.officeId),
        ),
      )
      .orderBy(asc(officeModuleConfigs.moduleKey));
    return rows.map(toConfigEntry);
  }

  async upsertOfficeModuleConfig(
    input: OfficeModuleRef & {
      readonly moduleKey: OfficeModuleKey;
      readonly expectedVersion: number;
      readonly config: Record<string, unknown>;
      readonly updatedBy: string | null;
    },
    tx: TransactionContext,
  ): Promise<OfficeModuleConfigEntry> {
    const executor = resolveDbExecutor(this.db, tx);
    const now = new Date();

    if (input.expectedVersion === 0) {
      const [inserted] = await executor
        .insert(officeModuleConfigs)
        .values({
          tenantId: input.tenantId,
          officeId: input.officeId,
          moduleKey: input.moduleKey,
          config: input.config,
          version: 1,
          updatedBy: input.updatedBy,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning();
      if (inserted) {
        return toConfigEntry(inserted);
      }
      const existing = await this.findModuleConfig(input, input.moduleKey, tx);
      throw versionConflict(existing?.version ?? 1);
    }

    const [updated] = await executor
      .update(officeModuleConfigs)
      .set({
        config: input.config,
        version: input.expectedVersion + 1,
        updatedBy: input.updatedBy,
        updatedAt: now,
      })
      .where(
        and(
          eq(officeModuleConfigs.tenantId, input.tenantId),
          eq(officeModuleConfigs.officeId, input.officeId),
          eq(officeModuleConfigs.moduleKey, input.moduleKey),
          eq(officeModuleConfigs.version, input.expectedVersion),
        ),
      )
      .returning();

    if (!updated) {
      const existing = await this.findModuleConfig(input, input.moduleKey, tx);
      throw versionConflict(existing?.version ?? 0);
    }
    return toConfigEntry(updated);
  }

  async findSectionSwitches(
    office: OfficeModuleRef,
    moduleKey: OfficeModuleKey,
    tx?: TransactionContext,
  ): Promise<OfficeModuleSectionSwitchEntry | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select()
      .from(officeModuleSectionSwitches)
      .where(
        and(
          eq(officeModuleSectionSwitches.tenantId, office.tenantId),
          eq(officeModuleSectionSwitches.officeId, office.officeId),
          eq(officeModuleSectionSwitches.moduleKey, moduleKey),
        ),
      )
      .limit(1);
    return row ? toSectionSwitchEntry(row) : null;
  }

  async listSectionSwitches(
    office: OfficeModuleRef,
    tx?: TransactionContext,
  ): Promise<readonly OfficeModuleSectionSwitchEntry[]> {
    const rows = await resolveDbExecutor(this.db, tx)
      .select()
      .from(officeModuleSectionSwitches)
      .where(
        and(
          eq(officeModuleSectionSwitches.tenantId, office.tenantId),
          eq(officeModuleSectionSwitches.officeId, office.officeId),
        ),
      )
      .orderBy(asc(officeModuleSectionSwitches.moduleKey));
    return rows.map(toSectionSwitchEntry);
  }

  async upsertSectionSwitches(
    input: OfficeModuleRef & {
      readonly moduleKey: OfficeModuleKey;
      readonly expectedVersion: number;
      readonly sections: Partial<Record<ModuleSectionKey, boolean>>;
      readonly updatedBy: string | null;
    },
    tx: TransactionContext,
  ): Promise<OfficeModuleSectionSwitchEntry> {
    const executor = resolveDbExecutor(this.db, tx);
    const now = new Date();

    if (input.expectedVersion === 0) {
      const [inserted] = await executor
        .insert(officeModuleSectionSwitches)
        .values({
          tenantId: input.tenantId,
          officeId: input.officeId,
          moduleKey: input.moduleKey,
          sections: input.sections,
          version: 1,
          updatedBy: input.updatedBy,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning();
      if (inserted) {
        return toSectionSwitchEntry(inserted);
      }
      const existing = await this.findSectionSwitches(input, input.moduleKey, tx);
      throw versionConflict(existing?.version ?? 1);
    }

    const [updated] = await executor
      .update(officeModuleSectionSwitches)
      .set({
        sections: input.sections,
        version: input.expectedVersion + 1,
        updatedBy: input.updatedBy,
        updatedAt: now,
      })
      .where(
        and(
          eq(officeModuleSectionSwitches.tenantId, input.tenantId),
          eq(officeModuleSectionSwitches.officeId, input.officeId),
          eq(officeModuleSectionSwitches.moduleKey, input.moduleKey),
          eq(officeModuleSectionSwitches.version, input.expectedVersion),
        ),
      )
      .returning();

    if (!updated) {
      const existing = await this.findSectionSwitches(input, input.moduleKey, tx);
      throw versionConflict(existing?.version ?? 0);
    }
    return toSectionSwitchEntry(updated);
  }

  async findTenantLabels(
    tenantId: TenantId,
    tx?: TransactionContext,
  ): Promise<TenantLabelsRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select()
      .from(tenantLabels)
      .where(eq(tenantLabels.tenantId, tenantId))
      .limit(1);
    return row ? toTenantLabels(row) : null;
  }

  async upsertTenantLabels(
    input: {
      readonly tenantId: TenantId;
      readonly expectedVersion: number;
      readonly labels: Record<string, Record<string, string>>;
      readonly terms?: Record<string, { singular: string; plural: string }>;
      readonly updatedBy: string | null;
    },
    tx: TransactionContext,
  ): Promise<TenantLabelsRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const now = new Date();

    if (input.expectedVersion === 0) {
      const [inserted] = await executor
        .insert(tenantLabels)
        .values({
          tenantId: input.tenantId,
          labels: input.labels,
          terms: input.terms ?? {},
          version: 1,
          updatedBy: input.updatedBy,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning();
      if (inserted) {
        return toTenantLabels(inserted);
      }
      const existing = await this.findTenantLabels(input.tenantId, tx);
      throw versionConflict(existing?.version ?? 1);
    }

    const [updated] = await executor
      .update(tenantLabels)
      .set({
        labels: input.labels,
        ...(input.terms !== undefined ? { terms: input.terms } : {}),
        version: input.expectedVersion + 1,
        updatedBy: input.updatedBy,
        updatedAt: now,
      })
      .where(
        and(
          eq(tenantLabels.tenantId, input.tenantId),
          eq(tenantLabels.version, input.expectedVersion),
        ),
      )
      .returning();

    if (!updated) {
      const existing = await this.findTenantLabels(input.tenantId, tx);
      throw versionConflict(existing?.version ?? 0);
    }
    return toTenantLabels(updated);
  }
}
