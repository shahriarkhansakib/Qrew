import type { ExpenseGroupBy } from '@qrew/contracts';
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
import type { ExpenseFilter, ExpenseGroupQuery, ExpenseQuery } from '../domain/expenses.js';
import { type MoneyView, onlyMember } from '../domain/visibility.js';
import type { OfficeRef } from '../domain/wallets.js';
import { clientRows, expenseCategories, expenses, fileRows, wallets } from './schema.js';
import { fileLabel, walletsMatching } from './wallet-list.js';

/** The rows a person's expense list holds: the office, whose money they see, and the filters. */
export function expenseWhere(
  db: AppDatabase,
  office: OfficeRef,
  view: MoneyView,
  query: ExpenseFilter,
) {
  const { walletId, fileId, clientId, categoryId, status, from, to, search } = query;
  const owner = onlyMember(view);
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
    eq(expenses.tenantId, office.tenantId),
    eq(expenses.officeId, office.officeId),
    owner
      ? inArray(
          expenses.walletId,
          walletsMatching(db, office, eq(wallets.ownerMembershipId, owner)),
        )
      : undefined,
    walletId ? eq(expenses.walletId, walletId) : undefined,
    fileId ? eq(expenses.fileId, fileId) : undefined,
    clientId ? eq(expenses.clientId, clientId) : undefined,
    categoryId ? eq(expenses.categoryId, categoryId) : undefined,
    status ? eq(expenses.status, status) : undefined,
    from ? gte(expenses.spentOn, from) : undefined,
    to ? lte(expenses.spentOn, to) : undefined,
    amountBetween(expenses.amountMinor, query),
    createdBetween(expenses.createdAt, query),
    search
      ? or(
          ilike(expenses.number, containing(search)),
          ilike(expenses.description, containing(search)),
          inArray(expenses.clientId, clientsMatching(search)),
          inArray(
            expenses.walletId,
            walletsMatching(db, office, ilike(wallets.name, containing(search))),
          ),
        )
      : undefined,
  );
}

const SORT_KEYS = {
  // Ids are UUIDv7, so they already follow the time of creation.
  created: [],
  number: [expenses.number],
  spentOn: [expenses.spentOn],
  amount: [expenses.amountMinor],
  category: [expenseCategories.name],
  status: [expenses.status],
} as const;

/** Needs `expense_categories` joined. */
export const expenseOrder = ({ sort, order }: Pick<ExpenseQuery, 'sort' | 'order'>) =>
  sortedBy(SORT_KEYS[sort], order, expenses.id);

const GROUP_KEYS: Record<ExpenseGroupBy, GroupKey> = {
  month: { key: monthOfDate(expenses.spentOn) },
  status: { key: expenses.status },
  client: { key: expenses.clientId, label: clientRows.name },
  file: { key: expenses.fileId, label: fileLabel },
  category: { key: expenses.categoryId, label: expenseCategories.name },
  wallet: { key: expenses.walletId, label: wallets.name },
};

export function readExpenseGroups(
  db: AppDatabase,
  office: OfficeRef,
  view: MoneyView,
  query: ExpenseGroupQuery,
) {
  return readGroupTotals(
    db,
    {
      ...GROUP_KEYS[query.groupBy],
      amount: sql`CASE WHEN ${expenses.status} = 'recorded' THEN ${expenses.amountMinor} ELSE 0 END`,
      currency: sql`${query.officeCurrency}::text`,
      from: sql`FROM ${expenses}
        JOIN ${expenseCategories} ON ${expenseCategories.id} = ${expenses.categoryId}
        JOIN ${wallets} ON ${wallets.id} = ${expenses.walletId}
        LEFT JOIN ${clientRows} ON ${clientRows.id} = ${expenses.clientId}
          AND ${clientRows.officeId} = ${expenses.officeId}
        LEFT JOIN ${fileRows} ON ${fileRows.id} = ${expenses.fileId}
          AND ${fileRows.officeId} = ${expenses.officeId}
        WHERE ${expenseWhere(db, office, view, query)}`,
      newestFirst: query.groupBy === 'month',
    },
    query,
  );
}
