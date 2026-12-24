import { and, eq } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type {
  IdempotencyOfficeRef,
  IdempotencyRepositoryPort,
  IdempotentRequest,
  StoredResponse,
} from '../domain/idempotency.js';
import { idempotencyKeys } from './schema.js';

/** Only writes that succeed are stored, and each of them answers 201. */
const CREATED = 201;

function keyScope({ tenantId, officeId }: IdempotencyOfficeRef, key: string) {
  return and(
    eq(idempotencyKeys.tenantId, tenantId),
    eq(idempotencyKeys.officeId, officeId),
    eq(idempotencyKeys.key, key),
  );
}

export class DrizzleIdempotencyRepository implements IdempotencyRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async claim(
    { office, key, requestHash }: IdempotentRequest,
    tx: TransactionContext,
  ): Promise<StoredResponse | null> {
    const executor = resolveDbExecutor(this.db, tx);
    // A concurrent insert of the same key waits here until the other transaction ends.
    const claimed = await executor
      .insert(idempotencyKeys)
      .values({ tenantId: office.tenantId, officeId: office.officeId, key, requestHash })
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });
    if (claimed.length > 0) {
      return null;
    }
    const [row] = await executor.select().from(idempotencyKeys).where(keyScope(office, key));
    if (!row || row.responseStatus === null) {
      throw new Error('Idempotency key has no stored response');
    }
    return { requestHash: row.requestHash, responseBody: row.responseBody };
  }

  async find(office: IdempotencyOfficeRef, key: string): Promise<StoredResponse | null> {
    const [row] = await this.db.select().from(idempotencyKeys).where(keyScope(office, key));
    return row && row.responseStatus !== null
      ? { requestHash: row.requestHash, responseBody: row.responseBody }
      : null;
  }

  async save(
    { office, key }: IdempotentRequest,
    body: unknown,
    tx: TransactionContext,
  ): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .update(idempotencyKeys)
      .set({ responseStatus: CREATED, responseBody: body })
      .where(keyScope(office, key));
  }
}
