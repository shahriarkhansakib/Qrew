import type { CustomFieldEntity } from '@qrew/contracts';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import { ConflictError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { asOfficeId, asTenantId } from '../../authz/index.js';
import type {
  FieldDefinitionChanges,
  FieldDefinitionRecord,
  FieldDefinitionRepositoryPort,
  NewFieldDefinition,
  OfficeRef,
} from '../domain/commerce.js';
import { fieldDefinitions } from './schema.js';

const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(error: unknown): boolean {
  const { code, cause } = (error ?? {}) as { code?: unknown; cause?: { code?: unknown } };
  return code === UNIQUE_VIOLATION || cause?.code === UNIQUE_VIOLATION;
}

function toField(row: typeof fieldDefinitions.$inferSelect): FieldDefinitionRecord {
  return { ...row, tenantId: asTenantId(row.tenantId), officeId: asOfficeId(row.officeId) };
}

function fieldScope({ tenantId, officeId }: OfficeRef) {
  return and(eq(fieldDefinitions.tenantId, tenantId), eq(fieldDefinitions.officeId, officeId));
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
