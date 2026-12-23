import { and, asc, count, desc, eq, getTableColumns, gte, lt, lte, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type {
  BalancesQuery,
  ClientBalanceRow,
  CurrencyAmount,
  CurrencyStatementQuery,
  CurrencySummary,
  FinanceOfficeRef,
  LedgerEntryRecord,
  LedgerRepositoryPort,
  NewLedgerEntry,
  NewPayment,
  PaymentRecord,
  PaymentsQuery,
  Statement,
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

/** Rows of one currency; a row without one is in the office currency. */
const inCurrency = (
  column: typeof ledgerEntries.currency | typeof payments.currency,
  currency: string,
  officeCurrency: string,
) => sql`coalesce(${column}, ${officeCurrency}) = ${currency}`;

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
    officeCurrency: string,
    tx: TransactionContext,
  ): Promise<number> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ value: sum(ledgerEntries.amountMinor) })
      .from(ledgerEntries)
      .where(
        and(
          entryScope(office, entry.clientId),
          inCurrency(ledgerEntries.currency, entry.currency ?? officeCurrency, officeCurrency),
          sql`(${ledgerEntries.occurredOn}, ${ledgerEntries.id}) <= (${entry.occurredOn}::date, ${entry.id}::uuid)`,
        ),
      );
    return row?.value ?? 0;
  }

  async balances(
    office: FinanceOfficeRef,
    clientId: string,
    officeCurrency: string,
  ): Promise<readonly CurrencyAmount[]> {
    const result = await this.db.execute<{ currency: string; balance: string }>(sql`
      SELECT currency, sum(amount_minor) AS balance FROM (
        SELECT coalesce(${ledgerEntries.currency}, ${officeCurrency}) AS currency,
          ${ledgerEntries.amountMinor} AS amount_minor
        FROM ${ledgerEntries} WHERE ${entryScope(office, clientId)}
      ) AS entries
      GROUP BY currency ORDER BY currency`);
    return result.rows.map((row) => ({
      currency: row.currency,
      balanceMinor: Number(row.balance),
    }));
  }

  async statement(
    office: FinanceOfficeRef,
    clientId: string,
    { from, to, page, pageSize, currency, officeCurrency }: CurrencyStatementQuery,
  ): Promise<Statement> {
    const scope = and(
      entryScope(office, clientId),
      inCurrency(ledgerEntries.currency, currency, officeCurrency),
    );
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
      entries: rows as Statement['entries'],
      totalItems: counted?.value ?? 0,
    };
  }

  /** Balances per client and currency, as a CTE the list and its count share. */
  private perCurrency(office: FinanceOfficeRef, officeCurrency: string) {
    return sql`SELECT client_id, currency, sum(amount_minor) AS total FROM (
        SELECT ${ledgerEntries.clientId} AS client_id,
          coalesce(${ledgerEntries.currency}, ${officeCurrency}) AS currency,
          ${ledgerEntries.amountMinor} AS amount_minor
        FROM ${ledgerEntries}
        WHERE ${ledgerEntries.tenantId} = ${office.tenantId}
          AND ${ledgerEntries.officeId} = ${office.officeId}
      ) AS entries GROUP BY client_id, currency`;
  }

  async listBalances(
    office: FinanceOfficeRef,
    query: BalancesQuery & { readonly officeCurrency: string },
  ) {
    const { page, pageSize, search, filter, sort, officeCurrency } = query;
    const order = query.order ?? (sort === 'name' ? 'asc' : 'desc');
    const target = query.currency ?? officeCurrency;
    const inTarget = sql`coalesce(sum(b.total) FILTER (WHERE b.currency = ${target}), 0)`;
    const sign = filter === 'owed' ? sql`> 0` : filter === 'credit' ? sql`< 0` : sql`<> 0`;
    const having = query.currency ? sql`${inTarget} ${sign}` : sql`bool_or(b.total ${sign})`;
    const lastPayment = query.currency
      ? sql`AND ${inCurrency(payments.currency, target, officeCurrency)}`
      : sql``;
    const grouped = sql`
      SELECT b.client_id, c.name AS client_name, ${inTarget} AS balance_minor,
        coalesce(
          json_agg(json_build_object('currency', b.currency, 'balanceMinor', b.total)
            ORDER BY b.currency) FILTER (WHERE b.total <> 0),
          '[]'
        ) AS balances,
        (SELECT max(${payments.paidOn})::text FROM ${payments}
          WHERE ${payments.officeId} = ${office.officeId}
            AND ${payments.clientId} = b.client_id
            AND ${payments.status} = 'recorded' ${lastPayment}) AS last_payment_on
      FROM (${this.perCurrency(office, officeCurrency)}) AS b
      JOIN ${clientRows} AS c ON c.tenant_id = ${office.tenantId}
        AND c.office_id = ${office.officeId} AND c.id = b.client_id
      ${search ? sql`WHERE c.name ILIKE ${containing(search)}` : sql``}
      GROUP BY b.client_id, c.name
      HAVING ${having}`;
    const direction = order === 'asc' ? sql`ASC` : sql`DESC`;
    const column = sort === 'name' ? sql`client_name` : sql`balance_minor`;
    const [rows, counted] = await Promise.all([
      this.db.execute<{
        client_id: string;
        client_name: string;
        balance_minor: string;
        balances: CurrencyAmount[];
        last_payment_on: string | null;
      }>(sql`${grouped} ORDER BY ${column} ${direction}, client_id ASC
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`),
      this.db.execute<{ value: string }>(sql`SELECT count(*) AS value FROM (${grouped}) AS g`),
    ]);
    const items: ClientBalanceRow[] = rows.rows.map((row) => ({
      clientId: row.client_id,
      clientName: row.client_name,
      balanceMinor: Number(row.balance_minor),
      balances: row.balances,
      lastPaymentOn: row.last_payment_on,
    }));
    return { items, totalItems: Number(counted.rows[0]?.value ?? 0) };
  }

  async summary(
    office: FinanceOfficeRef,
    month: { readonly from: string; readonly before: string },
    officeCurrency: string,
  ): Promise<readonly CurrencySummary[]> {
    const [owing, collected] = await Promise.all([
      this.db.execute<{ currency: string; owed: string; credit: string }>(sql`
        SELECT currency,
          coalesce(sum(total) FILTER (WHERE total > 0), 0) AS owed,
          coalesce(-sum(total) FILTER (WHERE total < 0), 0) AS credit
        FROM (${this.perCurrency(office, officeCurrency)}) AS b
        GROUP BY currency ORDER BY currency`),
      this.db.execute<{ currency: string; collected: string }>(sql`
        SELECT currency, sum(amount_minor) AS collected FROM (
          SELECT coalesce(${payments.currency}, ${officeCurrency}) AS currency,
            ${payments.amountMinor} AS amount_minor
          FROM ${payments}
          WHERE ${and(
            paymentScope(office),
            eq(payments.status, 'recorded'),
            gte(payments.paidOn, month.from),
            lt(payments.paidOn, month.before),
          )}
        ) AS received
        GROUP BY currency ORDER BY currency`),
    ]);
    const codes = new Set([...owing.rows, ...collected.rows].map((row) => row.currency));
    return [...codes].map((currency) => {
      const balance = owing.rows.find((row) => row.currency === currency);
      return {
        currency,
        totalOwedMinor: Number(balance?.owed ?? 0),
        totalCreditMinor: Number(balance?.credit ?? 0),
        collectedMinor: Number(
          collected.rows.find((row) => row.currency === currency)?.collected ?? 0,
        ),
      };
    });
  }

  async listPayments(
    office: FinanceOfficeRef,
    query: PaymentsQuery & { readonly officeCurrency: string },
  ) {
    const { page, pageSize, from, to, methodId, clientId, fileId, status } = query;
    const where = and(
      paymentScope(office),
      from ? gte(payments.paidOn, from) : undefined,
      to ? lte(payments.paidOn, to) : undefined,
      methodId ? eq(payments.methodId, methodId) : undefined,
      clientId ? eq(payments.clientId, clientId) : undefined,
      fileId ? eq(payments.fileId, fileId) : undefined,
      status ? eq(payments.status, status) : undefined,
      query.currency
        ? inCurrency(payments.currency, query.currency, query.officeCurrency)
        : undefined,
    );
    const [rows, [counted], totals] = await Promise.all([
      this.db
        .select()
        .from(payments)
        .where(where)
        .orderBy(desc(payments.paidOn), desc(payments.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ items: count() }).from(payments).where(where),
      this.db.execute<{ currency: string; total: string }>(sql`
        SELECT currency, coalesce(sum(amount_minor) FILTER (WHERE status = 'recorded'), 0) AS total
        FROM (
          SELECT coalesce(${payments.currency}, ${query.officeCurrency}) AS currency,
            ${payments.amountMinor} AS amount_minor, ${payments.status} AS status
          FROM ${payments} WHERE ${where}
        ) AS filtered
        GROUP BY currency ORDER BY currency`),
    ]);
    return {
      items: rows.map(toPayment),
      totalItems: counted?.items ?? 0,
      totals: totals.rows.map((row) => ({
        currency: row.currency,
        totalMinor: Number(row.total),
      })),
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
