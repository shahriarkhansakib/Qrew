import { and, asc, count, desc, eq, getTableColumns, gte, ilike, lt, lte, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type {
  BalancesQuery,
  ClientBalanceRow,
  FinanceOfficeRef,
  LedgerEntryRecord,
  LedgerEntryView,
  LedgerRepositoryPort,
  NewLedgerEntry,
  NewPayment,
  PaymentRecord,
  PaymentsQuery,
  Statement,
  StatementQuery,
} from '../domain/ledger.js';
import { clientRows, ledgerEntries, payments } from './schema.js';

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

/** `%`, `_` and `\\` in the text are literals, not wildcards. */
const containing = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/** Sums come back from Postgres as text. */
const sum = (column: typeof ledgerEntries.amountMinor) =>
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

  async balance(office: FinanceOfficeRef, clientId: string): Promise<number> {
    const [row] = await this.db
      .select({ value: sum(ledgerEntries.amountMinor) })
      .from(ledgerEntries)
      .where(entryScope(office, clientId));
    return row?.value ?? 0;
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

  async listBalances(office: FinanceOfficeRef, query: BalancesQuery) {
    const { page, pageSize, search, filter, sort } = query;
    const order = query.order ?? (sort === 'name' ? 'asc' : 'desc');
    const total = sql`sum(${ledgerEntries.amountMinor})`;
    const grouped = this.db.$with('grouped').as(
      this.db
        .select({
          clientId: ledgerEntries.clientId,
          clientName: sql<string>`${clientRows.name}`.as('client_name'),
          balanceMinor: sql<string>`${total}`.mapWith(Number).as('balance_minor'),
          lastPaymentOn: sql<string | null>`(
            select max(${payments.paidOn}) from ${payments}
            where ${payments.officeId} = ${office.officeId}
              and ${payments.clientId} = ${ledgerEntries.clientId}
              and ${payments.status} = 'recorded')`.as('last_payment_on'),
        })
        .from(ledgerEntries)
        .innerJoin(
          clientRows,
          and(
            eq(clientRows.tenantId, ledgerEntries.tenantId),
            eq(clientRows.officeId, ledgerEntries.officeId),
            eq(clientRows.id, ledgerEntries.clientId),
          ),
        )
        .where(
          and(
            eq(ledgerEntries.tenantId, office.tenantId),
            eq(ledgerEntries.officeId, office.officeId),
            search ? ilike(clientRows.name, containing(search)) : undefined,
          ),
        )
        .groupBy(ledgerEntries.clientId, clientRows.name)
        .having(
          filter === 'owed'
            ? sql`${total} > 0`
            : filter === 'credit'
              ? sql`${total} < 0`
              : sql`${total} <> 0`,
        ),
    );
    const direction = order === 'asc' ? asc : desc;
    const [rows, [counted]] = await Promise.all([
      this.db
        .with(grouped)
        .select()
        .from(grouped)
        .orderBy(
          sort === 'name' ? direction(grouped.clientName) : direction(grouped.balanceMinor),
          asc(grouped.clientId),
        )
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.with(grouped).select({ value: count() }).from(grouped),
    ]);
    return { items: rows as ClientBalanceRow[], totalItems: counted?.value ?? 0 };
  }

  async summary(
    office: FinanceOfficeRef,
    month: { readonly from: string; readonly before: string },
  ) {
    const balances = this.db.$with('balances').as(
      this.db
        .select({ balance: sql<string>`sum(${ledgerEntries.amountMinor})`.as('balance') })
        .from(ledgerEntries)
        .where(
          and(
            eq(ledgerEntries.tenantId, office.tenantId),
            eq(ledgerEntries.officeId, office.officeId),
          ),
        )
        .groupBy(ledgerEntries.clientId),
    );
    const [[owing], [collected]] = await Promise.all([
      this.db
        .with(balances)
        .select({
          owed: sql<string>`coalesce(sum(case when ${balances.balance} > 0 then ${balances.balance} end), 0)`.mapWith(
            Number,
          ),
          credit:
            sql<string>`coalesce(sum(case when ${balances.balance} < 0 then -${balances.balance} end), 0)`.mapWith(
              Number,
            ),
        })
        .from(balances),
      this.db
        .select({ value: sql<string>`coalesce(sum(${payments.amountMinor}), 0)`.mapWith(Number) })
        .from(payments)
        .where(
          and(
            paymentScope(office),
            eq(payments.status, 'recorded'),
            gte(payments.paidOn, month.from),
            lt(payments.paidOn, month.before),
          ),
        ),
    ]);
    return {
      totalOwedMinor: owing?.owed ?? 0,
      totalCreditMinor: owing?.credit ?? 0,
      collectedMinor: collected?.value ?? 0,
    };
  }

  async listPayments(office: FinanceOfficeRef, query: PaymentsQuery) {
    const { page, pageSize, from, to, methodId, clientId, fileId, status } = query;
    const where = and(
      paymentScope(office),
      from ? gte(payments.paidOn, from) : undefined,
      to ? lte(payments.paidOn, to) : undefined,
      methodId ? eq(payments.methodId, methodId) : undefined,
      clientId ? eq(payments.clientId, clientId) : undefined,
      fileId ? eq(payments.fileId, fileId) : undefined,
      status ? eq(payments.status, status) : undefined,
    );
    const [rows, [totals]] = await Promise.all([
      this.db
        .select()
        .from(payments)
        .where(where)
        .orderBy(desc(payments.paidOn), desc(payments.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db
        .select({
          items: count(),
          recorded:
            sql<string>`coalesce(sum(${payments.amountMinor}) filter (where ${payments.status} = 'recorded'), 0)`.mapWith(
              Number,
            ),
        })
        .from(payments)
        .where(where),
    ]);
    return {
      items: rows.map(toPayment),
      totalItems: totals?.items ?? 0,
      totalMinor: totals?.recorded ?? 0,
    };
  }

  async isPaymentNumberUsed(
    office: FinanceOfficeRef,
    number: string,
    tx: TransactionContext,
  ): Promise<boolean> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, office.tenantId),
          eq(payments.officeId, office.officeId),
          eq(payments.number, number),
        ),
      )
      .limit(1);
    return row !== undefined;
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
