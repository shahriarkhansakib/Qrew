import { type SQL, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { AppDatabase } from '../db/client.js';
import { auditLogs } from '../modules/authz/infrastructure/schema.js';
import { idempotencyKeys } from '../modules/idempotency/infrastructure/schema.js';
import {
  tenantMemberPasswordResets,
  tenantMemberSessions,
} from '../modules/tenancy/infrastructure/schema.js';
import type { OldRecordsPort } from '../shared/data-retention.js';

/** Deletes old rows of several modules. Never add a table that holds money history. */
export class DrizzleOldRecordsAdapter implements OldRecordsPort {
  constructor(private readonly db: AppDatabase) {}

  deleteAuditEntries(before: Date, limit: number) {
    return this.deleteBatch(auditLogs, sql`${auditLogs.createdAt} < ${before}`, limit);
  }

  deleteIdempotencyKeys(before: Date, limit: number) {
    return this.deleteBatch(idempotencyKeys, sql`${idempotencyKeys.createdAt} < ${before}`, limit);
  }

  deleteMemberSessions(before: Date, limit: number) {
    return this.deleteBatch(
      tenantMemberSessions,
      sql`${tenantMemberSessions.expiresAt} < ${before}`,
      limit,
    );
  }

  deletePasswordResets(before: Date, limit: number) {
    return this.deleteBatch(
      tenantMemberPasswordResets,
      sql`${tenantMemberPasswordResets.expiresAt} < ${before}`,
      limit,
    );
  }

  /** Rows that another run is deleting are skipped, so two runs never wait for each other. */
  private async deleteBatch(table: PgTable, isOld: SQL, limit: number): Promise<number> {
    const result = await this.db.execute(sql`
      DELETE FROM ${table} WHERE ctid = ANY(ARRAY(
        SELECT ctid FROM ${table} WHERE ${isOld} LIMIT ${limit} FOR UPDATE SKIP LOCKED
      ))`);
    return result.rowCount ?? 0;
  }
}
