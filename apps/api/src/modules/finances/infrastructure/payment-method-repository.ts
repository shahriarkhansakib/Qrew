import { DEFAULT_PAYMENT_METHOD_NAMES } from '@qrew/contracts';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type {
  FinanceOfficeRef,
  PaymentMethodRecord,
  PaymentMethodRepositoryPort,
} from '../domain/ledger.js';
import { paymentMethods } from './schema.js';

const columns = {
  id: paymentMethods.id,
  name: paymentMethods.name,
  status: paymentMethods.status,
  sortOrder: paymentMethods.sortOrder,
};

const scope = (office: FinanceOfficeRef) =>
  and(eq(paymentMethods.tenantId, office.tenantId), eq(paymentMethods.officeId, office.officeId));

const NAME_TAKEN = 'payment_methods_office_name_uq';

function isNameTaken(error: unknown): boolean {
  const { cause } = (error ?? {}) as { cause?: { code?: unknown; constraint?: unknown } };
  return cause?.code === '23505' && cause.constraint === NAME_TAKEN;
}

export class DrizzlePaymentMethodRepository implements PaymentMethodRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async list(office: FinanceOfficeRef, tx?: TransactionContext): Promise<PaymentMethodRecord[]> {
    const executor = resolveDbExecutor(this.db, tx);
    const read = () =>
      executor
        .select(columns)
        .from(paymentMethods)
        .where(scope(office))
        .orderBy(asc(paymentMethods.sortOrder), asc(paymentMethods.id));
    const rows = await read();
    if (rows.length > 0) return rows;
    // First use: two requests seeding at once leave one set, because of the unique name.
    await executor
      .insert(paymentMethods)
      .values(
        DEFAULT_PAYMENT_METHOD_NAMES.map((name, index) => ({
          tenantId: office.tenantId,
          officeId: office.officeId,
          name,
          sortOrder: index + 1,
        })),
      )
      .onConflictDoNothing();
    return read();
  }

  async find(office: FinanceOfficeRef, id: string, tx: TransactionContext) {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select(columns)
      .from(paymentMethods)
      .where(and(scope(office), eq(paymentMethods.id, id)));
    return row ?? null;
  }

  async insert(office: FinanceOfficeRef, name: string, tx: TransactionContext) {
    const executor = resolveDbExecutor(this.db, tx);
    await this.list(office, tx);
    const [next] = await executor
      .select({
        value: sql<string>`coalesce(max(${paymentMethods.sortOrder}), 0) + 1`.mapWith(Number),
      })
      .from(paymentMethods)
      .where(scope(office));
    const [row] = await executor
      .insert(paymentMethods)
      .values({
        tenantId: office.tenantId,
        officeId: office.officeId,
        name,
        sortOrder: next?.value ?? 1,
      })
      .onConflictDoNothing()
      .returning(columns);
    return row ?? null;
  }

  async rename(office: FinanceOfficeRef, id: string, name: string, tx: TransactionContext) {
    const executor = resolveDbExecutor(this.db, tx);
    const [clash] = await executor
      .select({ id: paymentMethods.id })
      .from(paymentMethods)
      .where(
        and(
          scope(office),
          ne(paymentMethods.id, id),
          sql`lower(${paymentMethods.name}) = lower(${name})`,
        ),
      );
    if (clash) return null;
    try {
      const [row] = await executor
        .update(paymentMethods)
        .set({ name })
        .where(and(scope(office), eq(paymentMethods.id, id)))
        .returning(columns);
      return row;
    } catch (error) {
      if (isNameTaken(error)) return null;
      throw error;
    }
  }

  async archive(office: FinanceOfficeRef, id: string, tx: TransactionContext) {
    const [row] = await resolveDbExecutor(this.db, tx)
      .update(paymentMethods)
      .set({ status: 'archived' })
      .where(and(scope(office), eq(paymentMethods.id, id)))
      .returning(columns);
    return row;
  }

  async setOrder(office: FinanceOfficeRef, ids: readonly string[], tx: TransactionContext) {
    const executor = resolveDbExecutor(this.db, tx);
    for (const [index, id] of ids.entries()) {
      await executor
        .update(paymentMethods)
        .set({ sortOrder: index + 1 })
        .where(and(scope(office), eq(paymentMethods.id, id)));
    }
  }
}
