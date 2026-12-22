import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, max, or } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import { ConflictError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type {
  FileRecord,
  FileStageHistoryRecord,
  FileStageRecord,
  FileStageRequiredFieldRecord,
  FileStageTransitionRecord,
  FilesOfficeRef,
  FilesRepositoryPort,
  ListFilesQuery,
} from '../domain/files.js';
import {
  fileStageHistory,
  fileStageRequiredFields,
  fileStages,
  fileStageTransitions,
  opsFiles,
} from './schema.js';

function containing(text: string): string {
  return `%${text.replace(/[\\%_]/g, '\\$&')}%`;
}

function isUniqueViolation(error: unknown, constraintName: string): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const pg = error as { readonly code?: string; readonly constraint?: string };
  return pg.code === '23505' && pg.constraint === constraintName;
}

function toStage(row: typeof fileStages.$inferSelect): FileStageRecord {
  return row;
}

function toTransition(row: typeof fileStageTransitions.$inferSelect): FileStageTransitionRecord {
  return row;
}

function toRequiredField(
  row: typeof fileStageRequiredFields.$inferSelect,
): FileStageRequiredFieldRecord {
  return row;
}

function toHistory(row: typeof fileStageHistory.$inferSelect): FileStageHistoryRecord {
  return row;
}

export class DrizzleFilesRepository implements FilesRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async listActiveStages(
    office: FilesOfficeRef,
    tx?: TransactionContext,
  ): Promise<readonly FileStageRecord[]> {
    const exec = resolveDbExecutor(this.db, tx);
    const rows = await exec
      .select()
      .from(fileStages)
      .where(
        and(
          eq(fileStages.tenantId, office.tenantId),
          eq(fileStages.officeId, office.officeId),
          isNull(fileStages.retiredAt),
        ),
      )
      .orderBy(asc(fileStages.position), asc(fileStages.id));
    return rows.map(toStage);
  }

  async findStage(
    office: FilesOfficeRef,
    stageId: string,
    tx?: TransactionContext,
  ): Promise<FileStageRecord | null> {
    const exec = resolveDbExecutor(this.db, tx);
    const [row] = await exec
      .select()
      .from(fileStages)
      .where(
        and(
          eq(fileStages.tenantId, office.tenantId),
          eq(fileStages.officeId, office.officeId),
          eq(fileStages.id, stageId),
        ),
      );
    return row ? toStage(row) : null;
  }

  async findFirstActiveStage(
    office: FilesOfficeRef,
    tx?: TransactionContext,
  ): Promise<FileStageRecord | null> {
    const exec = resolveDbExecutor(this.db, tx);
    const [row] = await exec
      .select()
      .from(fileStages)
      .where(
        and(
          eq(fileStages.tenantId, office.tenantId),
          eq(fileStages.officeId, office.officeId),
          isNull(fileStages.retiredAt),
        ),
      )
      .orderBy(asc(fileStages.position), asc(fileStages.id))
      .limit(1);
    return row ? toStage(row) : null;
  }

  async nextStagePosition(office: FilesOfficeRef, tx: TransactionContext): Promise<number> {
    const exec = resolveDbExecutor(this.db, tx);
    const [row] = await exec
      .select({ maxPos: max(fileStages.position) })
      .from(fileStages)
      .where(
        and(
          eq(fileStages.tenantId, office.tenantId),
          eq(fileStages.officeId, office.officeId),
          isNull(fileStages.retiredAt),
        ),
      );
    return row?.maxPos === null || row?.maxPos === undefined ? 0 : row.maxPos + 1;
  }

  async insertStage(
    input: FilesOfficeRef & {
      readonly key: string;
      readonly name: string;
      readonly color: string | null;
      readonly position: number;
    },
    tx: TransactionContext,
  ): Promise<FileStageRecord> {
    const exec = resolveDbExecutor(this.db, tx);
    try {
      const [row] = await exec
        .insert(fileStages)
        .values({
          tenantId: input.tenantId,
          officeId: input.officeId,
          key: input.key,
          name: input.name,
          color: input.color,
          position: input.position,
        })
        .returning();
      if (!row) {
        throw new Error('Failed to insert file stage');
      }
      return toStage(row);
    } catch (error) {
      if (isUniqueViolation(error, 'file_stages_active_key_uq')) {
        throw new ConflictError(
          'STAGE_KEY_TAKEN',
          `A stage with key "${input.key}" already exists`,
        );
      }
      throw error;
    }
  }

  async updateStage(
    office: FilesOfficeRef,
    stageId: string,
    changes: { readonly name?: string; readonly color?: string | null },
    tx: TransactionContext,
  ): Promise<FileStageRecord | null> {
    const exec = resolveDbExecutor(this.db, tx);
    const [row] = await exec
      .update(fileStages)
      .set({ ...changes, updatedAt: new Date() })
      .where(
        and(
          eq(fileStages.tenantId, office.tenantId),
          eq(fileStages.officeId, office.officeId),
          eq(fileStages.id, stageId),
          isNull(fileStages.retiredAt),
        ),
      )
      .returning();
    return row ? toStage(row) : null;
  }

  async reorderStages(
    office: FilesOfficeRef,
    stageIds: readonly string[],
    tx: TransactionContext,
  ): Promise<void> {
    const exec = resolveDbExecutor(this.db, tx);
    const now = new Date();
    for (let position = 0; position < stageIds.length; position++) {
      const stageId = stageIds[position];
      if (!stageId) continue;
      await exec
        .update(fileStages)
        .set({ position, updatedAt: now })
        .where(
          and(
            eq(fileStages.tenantId, office.tenantId),
            eq(fileStages.officeId, office.officeId),
            eq(fileStages.id, stageId),
            isNull(fileStages.retiredAt),
          ),
        );
    }
  }

  async countOpenFilesInStage(
    office: FilesOfficeRef,
    stageId: string,
    tx: TransactionContext,
  ): Promise<number> {
    const exec = resolveDbExecutor(this.db, tx);
    const [row] = await exec
      .select({ total: count() })
      .from(opsFiles)
      .where(
        and(
          eq(opsFiles.tenantId, office.tenantId),
          eq(opsFiles.officeId, office.officeId),
          eq(opsFiles.stageId, stageId),
          eq(opsFiles.lifecycle, 'open'),
          isNull(opsFiles.archivedAt),
        ),
      );
    return Number(row?.total ?? 0);
  }

  async retireStage(
    office: FilesOfficeRef,
    stageId: string,
    retiredAt: Date,
    tx: TransactionContext,
  ): Promise<FileStageRecord | null> {
    const exec = resolveDbExecutor(this.db, tx);
    const [row] = await exec
      .update(fileStages)
      .set({ retiredAt, updatedAt: retiredAt })
      .where(
        and(
          eq(fileStages.tenantId, office.tenantId),
          eq(fileStages.officeId, office.officeId),
          eq(fileStages.id, stageId),
          isNull(fileStages.retiredAt),
        ),
      )
      .returning();
    return row ? toStage(row) : null;
  }

  async listTransitions(
    office: FilesOfficeRef,
    tx?: TransactionContext,
  ): Promise<readonly FileStageTransitionRecord[]> {
    const exec = resolveDbExecutor(this.db, tx);
    const rows = await exec
      .select()
      .from(fileStageTransitions)
      .where(
        and(
          eq(fileStageTransitions.tenantId, office.tenantId),
          eq(fileStageTransitions.officeId, office.officeId),
        ),
      )
      .orderBy(asc(fileStageTransitions.createdAt), asc(fileStageTransitions.id));
    return rows.map(toTransition);
  }

  async hasTransition(
    office: FilesOfficeRef,
    fromStageId: string,
    toStageId: string,
    tx: TransactionContext,
  ): Promise<boolean> {
    const exec = resolveDbExecutor(this.db, tx);
    const [row] = await exec
      .select({ id: fileStageTransitions.id })
      .from(fileStageTransitions)
      .where(
        and(
          eq(fileStageTransitions.tenantId, office.tenantId),
          eq(fileStageTransitions.officeId, office.officeId),
          eq(fileStageTransitions.fromStageId, fromStageId),
          eq(fileStageTransitions.toStageId, toStageId),
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  async replaceTransitions(
    office: FilesOfficeRef,
    transitions: readonly { readonly fromStageId: string; readonly toStageId: string }[],
    tx: TransactionContext,
  ): Promise<readonly FileStageTransitionRecord[]> {
    const exec = resolveDbExecutor(this.db, tx);
    await exec
      .delete(fileStageTransitions)
      .where(
        and(
          eq(fileStageTransitions.tenantId, office.tenantId),
          eq(fileStageTransitions.officeId, office.officeId),
        ),
      );
    if (transitions.length === 0) {
      return [];
    }
    const rows = await exec
      .insert(fileStageTransitions)
      .values(
        transitions.map((t) => ({
          tenantId: office.tenantId,
          officeId: office.officeId,
          fromStageId: t.fromStageId,
          toStageId: t.toStageId,
        })),
      )
      .returning();
    return rows.map(toTransition);
  }

  async deleteTransitionsForStage(
    office: FilesOfficeRef,
    stageId: string,
    tx: TransactionContext,
  ): Promise<void> {
    const exec = resolveDbExecutor(this.db, tx);
    await exec
      .delete(fileStageTransitions)
      .where(
        and(
          eq(fileStageTransitions.tenantId, office.tenantId),
          eq(fileStageTransitions.officeId, office.officeId),
          or(
            eq(fileStageTransitions.fromStageId, stageId),
            eq(fileStageTransitions.toStageId, stageId),
          ),
        ),
      );
  }

  async listRequiredFields(
    office: FilesOfficeRef,
    stageId?: string,
    tx?: TransactionContext,
  ): Promise<readonly FileStageRequiredFieldRecord[]> {
    const exec = resolveDbExecutor(this.db, tx);
    const rows = await exec
      .select()
      .from(fileStageRequiredFields)
      .where(
        and(
          eq(fileStageRequiredFields.tenantId, office.tenantId),
          eq(fileStageRequiredFields.officeId, office.officeId),
          stageId ? eq(fileStageRequiredFields.stageId, stageId) : undefined,
        ),
      )
      .orderBy(asc(fileStageRequiredFields.createdAt), asc(fileStageRequiredFields.id));
    return rows.map(toRequiredField);
  }

  async replaceStageRequiredFields(
    office: FilesOfficeRef,
    stageId: string,
    fieldKeys: readonly string[],
    tx: TransactionContext,
  ): Promise<readonly FileStageRequiredFieldRecord[]> {
    const exec = resolveDbExecutor(this.db, tx);
    await exec
      .delete(fileStageRequiredFields)
      .where(
        and(
          eq(fileStageRequiredFields.tenantId, office.tenantId),
          eq(fileStageRequiredFields.officeId, office.officeId),
          eq(fileStageRequiredFields.stageId, stageId),
        ),
      );
    if (fieldKeys.length === 0) {
      return [];
    }
    const rows = await exec
      .insert(fileStageRequiredFields)
      .values(
        fieldKeys.map((fieldKey) => ({
          tenantId: office.tenantId,
          officeId: office.officeId,
          stageId,
          fieldKey,
        })),
      )
      .returning();
    return rows.map(toRequiredField);
  }

  async listFiles(
    office: FilesOfficeRef,
    query: ListFilesQuery,
  ): Promise<{ readonly items: readonly FileRecord[]; readonly totalItems: number }> {
    const lifecycleFilter =
      query.lifecycle === 'archived'
        ? isNotNull(opsFiles.archivedAt)
        : query.lifecycle !== undefined
          ? and(
              eq(opsFiles.lifecycle, query.lifecycle),
              query.includeArchived ? undefined : isNull(opsFiles.archivedAt),
            )
          : query.includeArchived
            ? undefined
            : isNull(opsFiles.archivedAt);

    const searchFilter = query.search
      ? or(
          ilike(opsFiles.title, containing(query.search)),
          ilike(opsFiles.displayNumber, containing(query.search)),
        )
      : undefined;

    const where = and(
      eq(opsFiles.tenantId, office.tenantId),
      eq(opsFiles.officeId, office.officeId),
      query.stageId ? eq(opsFiles.stageId, query.stageId) : undefined,
      query.clientId ? eq(opsFiles.clientId, query.clientId) : undefined,
      lifecycleFilter,
      searchFilter,
    );

    const [totalRow] = await this.db.select({ total: count() }).from(opsFiles).where(where);
    const totalItems = Number(totalRow?.total ?? 0);
    if (totalItems === 0) {
      return { items: [], totalItems: 0 };
    }

    const rows = await this.db
      .select({
        file: opsFiles,
        stageName: fileStages.name,
      })
      .from(opsFiles)
      .innerJoin(
        fileStages,
        and(
          eq(fileStages.tenantId, opsFiles.tenantId),
          eq(fileStages.officeId, opsFiles.officeId),
          eq(fileStages.id, opsFiles.stageId),
        ),
      )
      .where(where)
      .orderBy(desc(opsFiles.id))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);

    return {
      items: rows.map((r) => ({
        ...r.file,
        stageName: r.stageName,
        clientName: null,
      })),
      totalItems,
    };
  }

  async findFilesByIds(
    office: FilesOfficeRef,
    ids: readonly string[],
  ): Promise<readonly FileRecord[]> {
    if (ids.length === 0) return [];
    const rows = await this.db
      .select({ file: opsFiles, stageName: fileStages.name })
      .from(opsFiles)
      .innerJoin(
        fileStages,
        and(
          eq(fileStages.tenantId, opsFiles.tenantId),
          eq(fileStages.officeId, opsFiles.officeId),
          eq(fileStages.id, opsFiles.stageId),
        ),
      )
      .where(
        and(
          eq(opsFiles.tenantId, office.tenantId),
          eq(opsFiles.officeId, office.officeId),
          inArray(opsFiles.id, [...ids]),
        ),
      );
    return rows.map((row) => ({ ...row.file, stageName: row.stageName, clientName: null }));
  }

  async findFile(
    office: FilesOfficeRef,
    fileId: string,
    tx?: TransactionContext,
  ): Promise<FileRecord | null> {
    const exec = resolveDbExecutor(this.db, tx);
    const baseQuery = exec
      .select()
      .from(opsFiles)
      .where(
        and(
          eq(opsFiles.tenantId, office.tenantId),
          eq(opsFiles.officeId, office.officeId),
          eq(opsFiles.id, fileId),
        ),
      );
    const [file] = tx ? await baseQuery.for('update') : await baseQuery;
    if (!file) {
      return null;
    }

    const [stage] = await exec
      .select({ name: fileStages.name })
      .from(fileStages)
      .where(
        and(
          eq(fileStages.tenantId, office.tenantId),
          eq(fileStages.officeId, office.officeId),
          eq(fileStages.id, file.stageId),
        ),
      );

    return {
      ...file,
      stageName: stage?.name ?? '',
      clientName: null,
    };
  }

  async isDisplayNumberUsed(
    office: FilesOfficeRef,
    number: string,
    tx: TransactionContext,
  ): Promise<boolean> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ id: opsFiles.id })
      .from(opsFiles)
      .where(
        and(
          eq(opsFiles.tenantId, office.tenantId),
          eq(opsFiles.officeId, office.officeId),
          eq(opsFiles.displayNumber, number),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async insertFile(
    input: FilesOfficeRef & {
      readonly number: number;
      readonly displayNumber: string;
      readonly title: string;
      readonly clientId: string | null;
      readonly stageId: string;
      readonly fields: Record<string, unknown>;
      readonly createdBy: string | null;
    },
    tx: TransactionContext,
  ): Promise<FileRecord> {
    const exec = resolveDbExecutor(this.db, tx);
    const [row] = await exec
      .insert(opsFiles)
      .values({
        tenantId: input.tenantId,
        officeId: input.officeId,
        number: input.number,
        displayNumber: input.displayNumber,
        title: input.title,
        clientId: input.clientId,
        stageId: input.stageId,
        fields: input.fields,
        createdBy: input.createdBy,
      })
      .returning();
    if (!row) {
      throw new Error('Failed to insert file');
    }
    const hydrated = await this.findFile(
      { tenantId: input.tenantId, officeId: input.officeId },
      row.id,
      tx,
    );
    if (!hydrated) {
      throw new Error('Inserted file not found');
    }
    return hydrated;
  }

  async updateFile(
    office: FilesOfficeRef,
    fileId: string,
    changes: {
      readonly title?: string;
      readonly clientId?: string | null;
      readonly stageId?: string;
      readonly lifecycle?: 'open' | 'completed' | 'cancelled';
      readonly fields?: Record<string, unknown>;
      readonly completedAt?: Date | null;
      readonly cancelledAt?: Date | null;
      readonly archivedAt?: Date | null;
    },
    tx: TransactionContext,
  ): Promise<FileRecord | null> {
    const exec = resolveDbExecutor(this.db, tx);
    const [row] = await exec
      .update(opsFiles)
      .set({ ...changes, updatedAt: new Date() })
      .where(
        and(
          eq(opsFiles.tenantId, office.tenantId),
          eq(opsFiles.officeId, office.officeId),
          eq(opsFiles.id, fileId),
        ),
      )
      .returning();
    if (!row) {
      return null;
    }
    return this.findFile(office, row.id, tx);
  }

  async insertStageHistory(
    input: FilesOfficeRef & {
      readonly fileId: string;
      readonly fromStageId: string | null;
      readonly fromStageName: string | null;
      readonly toStageId: string;
      readonly toStageName: string;
      readonly movedBy: string | null;
      readonly note: string | null;
      readonly fieldsSnapshot: Record<string, unknown>;
    },
    tx: TransactionContext,
  ): Promise<FileStageHistoryRecord> {
    const exec = resolveDbExecutor(this.db, tx);
    const [row] = await exec
      .insert(fileStageHistory)
      .values({
        tenantId: input.tenantId,
        officeId: input.officeId,
        fileId: input.fileId,
        fromStageId: input.fromStageId,
        fromStageName: input.fromStageName,
        toStageId: input.toStageId,
        toStageName: input.toStageName,
        movedBy: input.movedBy,
        note: input.note,
        fieldsSnapshot: input.fieldsSnapshot,
      })
      .returning();
    if (!row) {
      throw new Error('Failed to insert file stage history');
    }
    return toHistory(row);
  }

  async listStageHistory(
    office: FilesOfficeRef,
    fileId: string,
  ): Promise<readonly FileStageHistoryRecord[]> {
    const rows = await this.db
      .select()
      .from(fileStageHistory)
      .where(
        and(
          eq(fileStageHistory.tenantId, office.tenantId),
          eq(fileStageHistory.officeId, office.officeId),
          eq(fileStageHistory.fileId, fileId),
        ),
      )
      .orderBy(asc(fileStageHistory.movedAt), asc(fileStageHistory.id));
    return rows.map(toHistory);
  }
}
