import { and, asc, eq, getTableColumns, gte, lte, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type {
  FinanceOfficeRef,
  LedgerEntryRecord,
  LedgerEntryView,
  LedgerRepositoryPort,
  NewLedgerEntry,
  NewPayment,
  PaymentRecord,
  Statement,
  StatementQuery,
} from '../domain/ledger.js';
import { ledgerEntries, payments } from './schema.js';

type EntryRow = typeof ledgerEntries.$inferSelect;
type PaymentRow = typeof payments.$inferSelect;

function toEntry(row: EntryRow): LedgerEntryRecord {
  const { tenantId: _t, officeId: _o, ...entry } = row;
  return entry;
}

function toPayment(row: PaymentRow): PaymentRecord {
  const { tenantId: _t, officeId: _o, ...payment } = row;
  return payment;
}

/** An entry's columns without its scope, which the caller already has. */
const {
  tenantId: _tenantId,
  officeId: _officeId,
  ...entryColumns
} = getTableColumns(ledgerEntries);

const entryScope = (office: FinanceOfficeRef, clientId: string) =>
  and(
    eq(ledgerEntries.tenantId, office.tenantId),
    eq(ledgerEntries.officeId, office.officeId),
    eq(ledgerEntries.clientId, clientId),
  );

const paymentScope = (office: FinanceOfficeRef) =>
  and(eq(payments.tenantId, office.tenantId), eq(payments.officeId, office.officeId));

/** Sums come back from Postgres as text. */
const sum = (column: typeof ledgerEntries.amountMinor | typeof ledgerEntries.appliedMinor) =>
  sql<string>`coalesce(sum(${column}), 0)`.mapWith(Number);

export class DrizzleLedgerRepository implements LedgerRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async insertEntry(
    office: FinanceOfficeRef,
    entry: NewLedgerEntry,
    tx: TransactionContext,
  ): Promise<LedgerEntryRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(ledgerEntries)
      .values({ ...entry, tenantId: office.tenantId, officeId: office.officeId })
      .returning();
    if (!row) throw new Error('Failed to insert ledger entry');
    return toEntry(row);
  }

  async balanceThrough(
    office: FinanceOfficeRef,
    entry: LedgerEntryRecord,
    tx: TransactionContext,
  ): Promise<number> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ value: sum(ledgerEntries.amountMinor) })
      .from(ledgerEntries)
      .where(
        and(
          entryScope(office, entry.clientId),
          sql`(${ledgerEntries.occurredOn}, ${ledgerEntries.id}) <= (${entry.occurredOn}::date, ${entry.id}::uuid)`,
        ),
      );
    return row?.value ?? 0;
  }

  async totals(office: FinanceOfficeRef, clientId: string, tx?: TransactionContext) {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({
        balanceMinor: sum(ledgerEntries.amountMinor),
        appliedMinor: sum(ledgerEntries.appliedMinor),
      })
      .from(ledgerEntries)
      .where(entryScope(office, clientId));
    return { balanceMinor: row?.balanceMinor ?? 0, appliedMinor: row?.appliedMinor ?? 0 };
  }

  async statement(
    office: FinanceOfficeRef,
    clientId: string,
    { from, to, page, pageSize }: StatementQuery,
  ): Promise<Statement> {
    const scope = entryScope(office, clientId);
    const running = this.db.$with('running').as(
      this.db
        .select({
          ...entryColumns,
          balanceAfterMinor:
            sql<string>`sum(${ledgerEntries.amountMinor}) over (order by ${ledgerEntries.occurredOn}, ${ledgerEntries.id})`
              .mapWith(Number)
              .as('balance_after_minor'),
        })
        .from(ledgerEntries)
        .where(and(scope, to ? lte(ledgerEntries.occurredOn, to) : undefined)),
    );
    const inRange = from ? gte(running.occurredOn, from) : undefined;

    const [rows, [counted], [opening], [closing]] = await Promise.all([
      this.db
        .with(running)
        .select()
        .from(running)
        .where(inRange)
        .orderBy(asc(running.occurredOn), asc(running.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db
        .with(running)
        .select({ value: sql<string>`count(*)`.mapWith(Number) })
        .from(running)
        .where(inRange),
      this.db
        .select({ value: sum(ledgerEntries.amountMinor) })
        .from(ledgerEntries)
        .where(and(scope, from ? sql`${ledgerEntries.occurredOn} < ${from}::date` : sql`false`)),
      this.db
        .select({ value: sum(ledgerEntries.amountMinor) })
        .from(ledgerEntries)
        .where(and(scope, to ? lte(ledgerEntries.occurredOn, to) : undefined)),
    ]);

    return {
      openingBalanceMinor: opening?.value ?? 0,
      closingBalanceMinor: closing?.value ?? 0,
      entries: rows as LedgerEntryView[],
      totalItems: counted?.value ?? 0,
    };
  }

  async insertPayment(
    office: FinanceOfficeRef,
    payment: NewPayment,
    tx: TransactionContext,
  ): Promise<PaymentRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(payments)
      .values({ ...payment, tenantId: office.tenantId, officeId: office.officeId })
      .returning();
    if (!row) throw new Error('Failed to insert payment');
    return toPayment(row);
  }

  async findPayment(
    office: FinanceOfficeRef,
    paymentId: string,
    tx: TransactionContext,
  ): Promise<PaymentRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select()
      .from(payments)
      .where(and(paymentScope(office), eq(payments.id, paymentId)))
      .for('update');
    return row ? toPayment(row) : null;
  }

  async markPaymentVoided(
    office: FinanceOfficeRef,
    paymentId: string,
    change: { readonly voidedBy: string | null; readonly reason: string },
    tx: TransactionContext,
  ): Promise<PaymentRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .update(payments)
      .set({
        status: 'voided',
        voidedAt: new Date(),
        voidedBy: change.voidedBy,
        voidReason: change.reason,
      })
      .where(and(paymentScope(office), eq(payments.id, paymentId)))
      .returning();
    if (!row) throw new Error('Failed to void payment');
    return toPayment(row);
  }
}
