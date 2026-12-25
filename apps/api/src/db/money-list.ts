import { DEFAULT_SUMMARY_TIMEZONE, type SortOrder } from '@qrew/contracts';
import { and, asc, type Column, desc, gte, lte, type SQL, sql } from 'drizzle-orm';
import type { GroupTotal, GroupTotalPage } from '../shared/group-totals.js';
import type { AppDatabase } from './client.js';

/*
 * What the expense, requisition, wallet and payment lists share. Each list builds one `where` and
 * uses it for the page, the count and the group totals, so the three always cover the same rows.
 */

/** An `ILIKE` pattern: `%`, `_` and `\` in the text are literals, not wildcards. */
export const containing = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/** Rows created between two calendar dates in office time, both included. */
export function createdBetween(
  createdAt: Column,
  { createdFrom, createdTo }: { createdFrom?: string | undefined; createdTo?: string | undefined },
): SQL | undefined {
  return and(
    createdFrom
      ? sql`${createdAt} >= ${createdFrom}::date::timestamp AT TIME ZONE ${DEFAULT_SUMMARY_TIMEZONE}`
      : undefined,
    createdTo
      ? sql`${createdAt} < (${createdTo}::date + 1)::timestamp AT TIME ZONE ${DEFAULT_SUMMARY_TIMEZONE}`
      : undefined,
  );
}

export function amountBetween(
  amount: Column,
  query: { minAmountMinor?: number | undefined; maxAmountMinor?: number | undefined },
): SQL | undefined {
  return and(
    query.minAmountMinor === undefined ? undefined : gte(amount, query.minAmountMinor),
    query.maxAmountMinor === undefined ? undefined : lte(amount, query.maxAmountMinor),
  );
}

/** The `ORDER BY` of a list. The id is always the last key, so equal values keep one order. */
export function sortedBy(keys: readonly (Column | SQL)[], order: SortOrder, id: Column): SQL[] {
  const direction = order === 'asc' ? asc : desc;
  return [...keys, id].map((key) => direction(key));
}

/** The month of a date, `YYYY-MM`. */
export const monthOfDate = (date: Column) => sql`to_char(${date}, 'YYYY-MM')`;
/** The month of a timestamp in office time, `YYYY-MM`. */
export const monthOfTimestamp = (at: Column) =>
  sql`to_char(${at} AT TIME ZONE ${DEFAULT_SUMMARY_TIMEZONE}, 'YYYY-MM')`;

/** What a list's rows are grouped by. Without a `label` the key is shown. */
export interface GroupKey {
  readonly key: Column | SQL;
  readonly label?: Column | SQL;
}

/**
 * Totals per group of one list.
 *
 * `amount` is what a row adds to its currency's sum: `0` for a row that is only counted. `from` is
 * the `FROM` and `WHERE` of the list itself; never build a second one here.
 */
export async function readGroupTotals(
  db: AppDatabase,
  source: GroupKey & {
    readonly amount: Column | SQL;
    readonly currency: SQL;
    readonly from: SQL;
    /** Months read newest first; everything else goes by label. */
    readonly newestFirst: boolean;
  },
  { page, pageSize }: { readonly page: number; readonly pageSize: number },
): Promise<GroupTotalPage> {
  const rows = sql`
    SELECT (${source.key})::text AS key, (${source.label ?? source.key})::text AS label,
      ${source.currency} AS currency, ${source.amount} AS amount
    ${source.from}`;
  const byLabel = source.newestFirst ? sql`DESC` : sql`ASC`;
  const [groups, counted] = await Promise.all([
    db.execute<{ key: string | null; label: string | null; count: string } & GroupTotalsColumn>(sql`
      SELECT key, label, sum(rows_in_currency) AS count,
        json_agg(json_build_object('currency', currency, 'totalMinor', total)
          ORDER BY currency) AS totals
      FROM (
        SELECT key, label, currency, count(*) AS rows_in_currency, sum(amount) AS total
        FROM (${rows}) AS listed GROUP BY key, label, currency
      ) AS per_currency
      GROUP BY key, label
      ORDER BY label ${byLabel} NULLS LAST, key
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`),
    db.execute<{ value: string }>(
      sql`SELECT count(*) AS value FROM (SELECT DISTINCT key FROM (${rows}) AS listed) AS groups`,
    ),
  ]);
  return {
    items: groups.rows.map((row) => ({ ...row, count: Number(row.count) })),
    totalItems: Number(counted.rows[0]?.value ?? 0),
  };
}

type GroupTotalsColumn = { totals: GroupTotal['totals'] };
