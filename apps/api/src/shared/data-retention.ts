import { describeFailure } from './background-tasks.js';
import type { AppLogger } from './logger.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH_SIZE = 1_000;

/** Owner decision (#194): audit entries are kept for one year, for every plan. */
export const AUDIT_RETENTION_DAYS = 365;
/** Long after anyone would still repeat a request. */
export const IDEMPOTENCY_KEY_RETENTION_DAYS = 30;
/** Counted from the day a reset link expires, so the page can still say that it expired. */
export const EXPIRED_RESET_RETENTION_DAYS = 7;

/** Each method deletes at most `limit` rows older than `before` and returns how many. */
export interface OldRecordsPort {
  deleteAuditEntries(before: Date, limit: number): Promise<number>;
  deleteIdempotencyKeys(before: Date, limit: number): Promise<number>;
  /** Sessions that expired before then. */
  deleteMemberSessions(before: Date, limit: number): Promise<number>;
  /** Reset links that expired before then, used or not. */
  deletePasswordResets(before: Date, limit: number): Promise<number>;
}

export interface RemovedRecords {
  readonly auditEntries: number;
  readonly idempotencyKeys: number;
  readonly memberSessions: number;
  readonly passwordResets: number;
}

/**
 * Removes records that have been kept long enough, at most once a day. Money history (ledger,
 * payments, wallets, invoice revisions) is not in the port, because it is kept for good.
 */
export class RemoveOldRecords {
  private doneAt = Number.NEGATIVE_INFINITY;
  private running = false;

  constructor(
    private readonly records: OldRecordsPort,
    private readonly logger: Pick<AppLogger, 'info' | 'error'>,
    private readonly batchSize = BATCH_SIZE,
  ) {}

  /** `null` when it ran less than a day ago or is still running. A failed run is not counted. */
  async executeIfDue(now = new Date()): Promise<RemovedRecords | null> {
    if (this.running || now.getTime() - this.doneAt < DAY_MS) return null;
    this.running = true;
    try {
      const daysAgo = (days: number) => new Date(now.getTime() - days * DAY_MS);
      const { records } = this;
      let failed = false;

      const remove = async (
        kind: keyof RemovedRecords,
        before: Date,
        deleteBatch: (before: Date, limit: number) => Promise<number>,
      ): Promise<number> => {
        let removed = 0;
        try {
          let batch: number;
          do {
            batch = await deleteBatch.call(records, before, this.batchSize);
            removed += batch;
          } while (batch === this.batchSize);
        } catch (error) {
          failed = true;
          this.logger.error({ kind, failure: describeFailure(error) }, 'old_records_not_removed');
        }
        return removed;
      };

      const removed = {
        auditEntries: await remove(
          'auditEntries',
          daysAgo(AUDIT_RETENTION_DAYS),
          records.deleteAuditEntries,
        ),
        idempotencyKeys: await remove(
          'idempotencyKeys',
          daysAgo(IDEMPOTENCY_KEY_RETENTION_DAYS),
          records.deleteIdempotencyKeys,
        ),
        memberSessions: await remove('memberSessions', now, records.deleteMemberSessions),
        passwordResets: await remove(
          'passwordResets',
          daysAgo(EXPIRED_RESET_RETENTION_DAYS),
          records.deletePasswordResets,
        ),
      };
      if (!failed) this.doneAt = now.getTime();
      this.logger.info({ removed, failed }, 'old_records_removed');
      return removed;
    } finally {
      this.running = false;
    }
  }
}
