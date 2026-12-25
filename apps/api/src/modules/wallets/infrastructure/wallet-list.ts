import type { RequisitionGroupBy } from '@qrew/contracts';
import { and, eq, gte, ilike, inArray, lte, or, type SQL, sql } from 'drizzle-orm';
import type { AppDatabase } from '../../../db/client.js';
import {
  amountBetween,
  containing,
  createdBetween,
  type GroupKey,
  monthOfTimestamp,
  readGroupTotals,
  sortedBy,
} from '../../../db/money-list.js';
import { type MoneyView, onlyMember } from '../domain/visibility.js';
import type {
  OfficeRef,
  RequisitionFilter,
  RequisitionGroupQuery,
  RequisitionQuery,
  WalletQuery,
} from '../domain/wallets.js';
import { fileRows, requisitions, wallets, walletTransactions } from './schema.js';

export function walletScope(office: OfficeRef) {
  return and(eq(wallets.tenantId, office.tenantId), eq(wallets.officeId, office.officeId));
}

/** The office's wallets that meet a condition, for `IN (...)`. */
export function walletsMatching(db: AppDatabase, office: OfficeRef, condition: SQL) {
  return db
    .select({ id: wallets.id })
    .from(wallets)
    .where(and(walletScope(office), condition));
}

/** How a file reads in a group: its number and title. */
export const fileLabel = sql`${fileRows.displayNumber} || ' ' || ${fileRows.title}`;

/** The balance is the sum of the wallet's entries; joined and grouped by wallet. */
export const walletBalance = sql<string>`coalesce(sum(${walletTransactions.amountMinor}), 0)`;

/** The same balance where nothing is joined, for the filter that the list and its count share. */
const balanceOfRow = sql`(SELECT coalesce(sum(entry.amount_minor), 0)
  FROM ${walletTransactions} AS entry
  WHERE entry.office_id = ${wallets.officeId} AND entry.wallet_id = ${wallets.id})`;

export function walletWhere(office: OfficeRef, view: MoneyView, query: WalletQuery) {
  const { search, minBalanceMinor, maxBalanceMinor } = query;
  const owner = onlyMember(view);
  return and(
    walletScope(office),
    owner ? eq(wallets.ownerMembershipId, owner) : undefined,
    search ? ilike(wallets.name, containing(search)) : undefined,
    minBalanceMinor === undefined ? undefined : gte(balanceOfRow, minBalanceMinor),
    maxBalanceMinor === undefined ? undefined : lte(balanceOfRow, maxBalanceMinor),
    createdBetween(wallets.createdAt, query),
  );
}

const WALLET_SORT_KEYS = { created: [], name: [wallets.name], balance: [walletBalance] } as const;

export const walletOrder = ({ sort, order }: Pick<WalletQuery, 'sort' | 'order'>) =>
  sortedBy(WALLET_SORT_KEYS[sort], order, wallets.id);

/** The rows a person's requisition list holds: the office, whose they see, and the filters. */
export function requisitionWhere(
  db: AppDatabase,
  office: OfficeRef,
  view: MoneyView,
  query: RequisitionFilter,
) {
  const { walletId, fileId, status, search } = query;
  const requester = onlyMember(view);
  return and(
    eq(requisitions.tenantId, office.tenantId),
    eq(requisitions.officeId, office.officeId),
    requester ? eq(requisitions.requestedBy, requester) : undefined,
    walletId ? eq(requisitions.walletId, walletId) : undefined,
    fileId ? eq(requisitions.fileId, fileId) : undefined,
    status ? eq(requisitions.status, status) : undefined,
    amountBetween(requisitions.requestedAmountMinor, query),
    createdBetween(requisitions.createdAt, query),
    search
      ? or(
          ilike(requisitions.number, containing(search)),
          ilike(requisitions.purpose, containing(search)),
          inArray(
            requisitions.walletId,
            walletsMatching(db, office, ilike(wallets.name, containing(search))),
          ),
        )
      : undefined,
  );
}

const REQUISITION_SORT_KEYS = {
  created: [],
  number: [requisitions.number],
  amount: [requisitions.requestedAmountMinor],
  status: [requisitions.status],
} as const;

export const requisitionOrder = ({ sort, order }: Pick<RequisitionQuery, 'sort' | 'order'>) =>
  sortedBy(REQUISITION_SORT_KEYS[sort], order, requisitions.id);

const REQUISITION_GROUP_KEYS: Record<RequisitionGroupBy, GroupKey> = {
  month: { key: monthOfTimestamp(requisitions.createdAt) },
  status: { key: requisitions.status },
  file: { key: requisitions.fileId, label: fileLabel },
  wallet: { key: requisitions.walletId, label: wallets.name },
};

export function readRequisitionGroups(
  db: AppDatabase,
  office: OfficeRef,
  view: MoneyView,
  query: RequisitionGroupQuery,
) {
  return readGroupTotals(
    db,
    {
      ...REQUISITION_GROUP_KEYS[query.groupBy],
      amount: requisitions.requestedAmountMinor,
      currency: sql`${query.officeCurrency}::text`,
      from: sql`FROM ${requisitions}
        JOIN ${wallets} ON ${wallets.id} = ${requisitions.walletId}
        LEFT JOIN ${fileRows} ON ${fileRows.id} = ${requisitions.fileId}
          AND ${fileRows.officeId} = ${requisitions.officeId}
        WHERE ${requisitionWhere(db, office, view, query)}`,
      newestFirst: query.groupBy === 'month',
    },
    query,
  );
}
