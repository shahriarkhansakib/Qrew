import { and, asc, eq } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { ReceiptRecord, ReceiptRepositoryPort } from '../domain/receipts.js';
import type { OfficeRef } from '../domain/wallets.js';
import { expenseReceipts } from './schema.js';

const columns = {
  id: expenseReceipts.id,
  expenseId: expenseReceipts.expenseId,
  storageKey: expenseReceipts.storageKey,
  contentType: expenseReceipts.contentType,
  bytes: expenseReceipts.bytes,
  uploadedBy: expenseReceipts.uploadedBy,
  createdAt: expenseReceipts.createdAt,
};

function officeScope(office: OfficeRef) {
  return and(
    eq(expenseReceipts.tenantId, office.tenantId),
    eq(expenseReceipts.officeId, office.officeId),
  );
}

export class DrizzleReceiptRepository implements ReceiptRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async listByExpense(
    office: OfficeRef,
    expenseId: string,
    tx?: TransactionContext,
  ): Promise<readonly ReceiptRecord[]> {
    return resolveDbExecutor(this.db, tx)
      .select(columns)
      .from(expenseReceipts)
      .where(and(officeScope(office), eq(expenseReceipts.expenseId, expenseId)))
      .orderBy(asc(expenseReceipts.createdAt), asc(expenseReceipts.id));
  }

  async find(
    office: OfficeRef,
    expenseId: string,
    id: string,
    tx?: TransactionContext,
  ): Promise<ReceiptRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select(columns)
      .from(expenseReceipts)
      .where(
        and(
          officeScope(office),
          eq(expenseReceipts.expenseId, expenseId),
          eq(expenseReceipts.id, id),
        ),
      );
    return row ?? null;
  }

  async insert(
    office: OfficeRef,
    receipt: Omit<ReceiptRecord, 'createdAt'>,
    tx: TransactionContext,
  ): Promise<ReceiptRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(expenseReceipts)
      .values({ ...receipt, tenantId: office.tenantId, officeId: office.officeId })
      .returning(columns);
    if (!row) {
      throw new Error('Failed to insert expense receipt');
    }
    return row;
  }

  async delete(office: OfficeRef, id: string, tx: TransactionContext): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .delete(expenseReceipts)
      .where(and(officeScope(office), eq(expenseReceipts.id, id)));
  }
}
