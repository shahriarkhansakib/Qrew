import type { PaymentGroupBy } from '@qrew/contracts';
import { and, eq, gte, ilike, inArray, lte, or, sql } from 'drizzle-orm';
import type { AppDatabase } from '../../../db/client.js';
import {
  amountBetween,
  containing,
  createdBetween,
  type GroupKey,
  monthOfDate,
  readGroupTotals,
  sortedBy,
} from '../../../db/money-list.js';
import type {
  FinanceOfficeRef,
  PaymentFilter,
  PaymentGroupQuery,
  PaymentsQuery,
} from '../domain/ledger.js';
import { clientRows, fileRows, payments } from './schema.js';

/** The rows of the payment list: the office and the filters. */
export function paymentWhere(
  db: AppDatabase,
  office: FinanceOfficeRef,
  query: PaymentFilter & { readonly officeCurrency: string },
) {
  const { from, to, methodId, clientId, fileId, status, currency, search } = query;
  const clientsMatching = (text: string) =>
    db
      .select({ id: clientRows.id })
      .from(clientRows)
      .where(
        and(
          eq(clientRows.tenantId, office.tenantId),
          eq(clientRows.officeId, office.officeId),
          ilike(clientRows.name, containing(text)),
        ),
      );
  return and(
    eq(payments.tenantId, office.tenantId),
    eq(payments.officeId, office.officeId),
    from ? gte(payments.paidOn, from) : undefined,
    to ? lte(payments.paidOn, to) : undefined,
    methodId ? eq(payments.methodId, methodId) : undefined,
    clientId ? eq(payments.clientId, clientId) : undefined,
    fileId ? eq(payments.fileId, fileId) : undefined,
    status ? eq(payments.status, status) : undefined,
    // A payment without a currency is in the office currency.
    currency
      ? sql`coalesce(${payments.currency}, ${query.officeCurrency}) = ${currency}`
      : undefined,
    amountBetween(payments.amountMinor, query),
    createdBetween(payments.createdAt, query),
    search
      ? or(
          ilike(payments.number, containing(search)),
          ilike(payments.reference, containing(search)),
          ilike(payments.note, containing(search)),
          inArray(payments.clientId, clientsMatching(search)),
        )
      : undefined,
  );
}

/** The client of a payment, joined by the same key as the foreign key. */
const clientOfPayment = and(
  eq(clientRows.tenantId, payments.tenantId),
  eq(clientRows.officeId, payments.officeId),
  eq(clientRows.id, payments.clientId),
);

/** Looked up only when sorting by it: a join would slow the default order, which an index serves. */
const clientName = sql`(SELECT ${clientRows.name} FROM ${clientRows} WHERE ${clientOfPayment})`;

const SORT_KEYS = {
  paidOn: [payments.paidOn],
  amount: [payments.amountMinor],
  client: [clientName],
  // Ids are UUIDv7, so they already follow the time of creation.
  created: [],
} as const;

export const paymentOrder = ({ sort, order }: Pick<PaymentsQuery, 'sort' | 'order'>) =>
  sortedBy(SORT_KEYS[sort], order, payments.id);

const GROUP_KEYS: Record<PaymentGroupBy, GroupKey> = {
  month: { key: monthOfDate(payments.paidOn) },
  status: { key: payments.status },
  client: { key: payments.clientId, label: clientRows.name },
  file: {
    key: payments.fileId,
    label: sql`${fileRows.displayNumber} || ' ' || ${fileRows.title}`,
  },
};

export function readPaymentGroups(
  db: AppDatabase,
  office: FinanceOfficeRef,
  query: PaymentGroupQuery,
) {
  return readGroupTotals(
    db,
    {
      ...GROUP_KEYS[query.groupBy],
      amount: sql`CASE WHEN ${payments.status} = 'recorded' THEN ${payments.amountMinor} ELSE 0 END`,
      currency: sql`coalesce(${payments.currency}, ${query.officeCurrency})`,
      from: sql`FROM ${payments}
        JOIN ${clientRows} ON ${clientOfPayment}
        LEFT JOIN ${fileRows} ON ${fileRows.id} = ${payments.fileId}
          AND ${fileRows.officeId} = ${payments.officeId}
        WHERE ${paymentWhere(db, office, query)}`,
      newestFirst: query.groupBy === 'month',
    },
    query,
  );
}
