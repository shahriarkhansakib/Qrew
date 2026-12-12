import type { CustomFieldEntity, OfficeModuleKey } from '@qrew/contracts';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import { ConflictError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import {
  asOfficeId,
  asTenantId,
  type OfficeId,
  type OfficeModuleLookupPort,
  type TenantId,
} from '../../authz/index.js';
import type {
  FieldDefinitionChanges,
  FieldDefinitionRecord,
  FieldDefinitionRepositoryPort,
  NewFieldDefinition,
  OfficeModuleRecord,
  OfficeModuleRepositoryPort,
  OfficeRef,
} from '../domain/commerce.js';
import { fieldDefinitions, officeModules } from './schema.js';

const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(error: unknown): boolean {
  const { code, cause } = (error ?? {}) as { code?: unknown; cause?: { code?: unknown } };
  return code === UNIQUE_VIOLATION || cause?.code === UNIQUE_VIOLATION;
}

function toModule(row: typeof officeModules.$inferSelect): OfficeModuleRecord {
  return { ...row, tenantId: asTenantId(row.tenantId), officeId: asOfficeId(row.officeId) };
}

function toField(row: typeof fieldDefinitions.$inferSelect): FieldDefinitionRecord {
  return { ...row, tenantId: asTenantId(row.tenantId), officeId: asOfficeId(row.officeId) };
}

function moduleScope({ tenantId, officeId }: OfficeRef) {
  return and(eq(officeModules.tenantId, tenantId), eq(officeModules.officeId, officeId));
}

function fieldScope({ tenantId, officeId }: OfficeRef) {
  return and(eq(fieldDefinitions.tenantId, tenantId), eq(fieldDefinitions.officeId, officeId));
}

export class DrizzleOfficeModuleRepository
  implements OfficeModuleRepositoryPort, OfficeModuleLookupPort
{
  constructor(private readonly db: AppDatabase) {}

  async listModules(office: OfficeRef): Promise<readonly OfficeModuleRecord[]> {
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

  async isModuleEnabled(office: OfficeRef, moduleKey: OfficeModuleKey): Promise<boolean> {
    const rows = await this.db
      .select({ moduleKey: officeModules.moduleKey })
      .from(officeModules)
      .where(and(moduleScope(office), eq(officeModules.moduleKey, moduleKey)))
      .limit(1);
    return rows.length > 0;
  }

  async enableModule(
    input: OfficeRef & { readonly moduleKey: OfficeModuleKey; readonly enabledBy: string | null },
    tx?: TransactionContext,
  ): Promise<{ readonly record: OfficeModuleRecord; readonly created: boolean }> {
    const executor = resolveDbExecutor(this.db, tx);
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
    office: OfficeRef,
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

export class DrizzleFieldDefinitionRepository implements FieldDefinitionRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async listActive(
    office: OfficeRef,
    entity?: CustomFieldEntity,
  ): Promise<readonly FieldDefinitionRecord[]> {
    const rows = await this.db
      .select()
      .from(fieldDefinitions)
      .where(
        and(
          fieldScope(office),
          isNull(fieldDefinitions.retiredAt),
          entity ? eq(fieldDefinitions.entity, entity) : undefined,
        ),
      )
      .orderBy(
        asc(fieldDefinitions.entity),
        asc(fieldDefinitions.sortOrder),
        asc(fieldDefinitions.id),
      );
    return rows.map(toField);
  }

  async findById(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<FieldDefinitionRecord | null> {
    const query = resolveDbExecutor(this.db, tx)
      .select()
      .from(fieldDefinitions)
      .where(and(fieldScope(office), eq(fieldDefinitions.id, id)));
    const [row] = tx ? await query.for('update') : await query;
    return row ? toField(row) : null;
  }

  async insert(input: NewFieldDefinition, tx?: TransactionContext): Promise<FieldDefinitionRecord> {
    try {
      const [row] = await resolveDbExecutor(this.db, tx)
        .insert(fieldDefinitions)
        .values({ ...input, options: [...input.options] })
        .returning();
      if (!row) {
        throw new Error('Failed to insert field definition');
      }
      return toField(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError(
          'FIELD_KEY_TAKEN',
          `An active ${input.entity} field already uses the key '${input.key}'`,
        );
      }
      throw error;
    }
  }

  async update(
    office: OfficeRef,
    id: string,
    changes: FieldDefinitionChanges,
    tx?: TransactionContext,
  ): Promise<FieldDefinitionRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .update(fieldDefinitions)
      .set({
        ...changes,
        options: changes.options ? [...changes.options] : undefined,
        updatedAt: new Date(),
      })
      .where(and(fieldScope(office), eq(fieldDefinitions.id, id)))
      .returning();
    if (!row) {
      throw new Error('Failed to update field definition');
    }
    return toField(row);
  }
}
