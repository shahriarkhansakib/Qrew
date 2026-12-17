import { and, count, eq, gte, lt, lte, sql } from 'drizzle-orm';
import type { AppDatabase } from '../../../db/client.js';
import type {
  AnalyticsOrdersByStatus,
  AnalyticsRevenueByDayRow,
  AnalyticsTopVariantRow,
  CommerceAnalyticsAggregate,
  CommerceAnalyticsRepositoryPort,
} from '../domain/analytics.js';
import type { OfficeRef } from '../domain/commerce.js';
import { customers, orders, productVariants } from './schema.js';

function toSafeNonNegativeInt(value: unknown, label: string): number {
  if (typeof value === 'number') {
    if (Number.isSafeInteger(value) && value >= 0) return value;
    throw new Error(`Invalid integer value for ${label}: ${value}`);
  }
  if (typeof value === 'bigint') {
    if (value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(value);
    }
    throw new Error(`Bigint overflow for ${label}: ${value.toString()}`);
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;
    throw new Error(`Invalid integer string for ${label}: ${value}`);
  }
  throw new Error(`Unexpected aggregate value for ${label}: ${String(value)}`);
}

interface RevenueDaySqlRow {
  readonly date: string;
  readonly revenue_minor: string | number | bigint;
  readonly order_count: string | number;
  readonly [key: string]: unknown;
}

interface TopVariantSqlRow {
  readonly variant_id: string;
  readonly product_name: string;
  readonly sku: string;
  readonly options: Record<string, string>;
  readonly quantity: string | number | bigint;
  readonly revenue_minor: string | number | bigint;
  readonly [key: string]: unknown;
}

export class DrizzleCommerceAnalyticsRepository implements CommerceAnalyticsRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async getAnalytics(
    office: OfficeRef,
    range: {
      readonly start: Date;
      readonly end: Date;
      readonly timeZone: string;
    },
  ): Promise<CommerceAnalyticsAggregate> {
    const [revenueResult, statusRows, [customerRow], topVariantsResult, [lowStockRow]] =
      await Promise.all([
        this.db.execute<RevenueDaySqlRow>(sql`
          SELECT
            to_char(created_at AT TIME ZONE ${range.timeZone}, 'YYYY-MM-DD') AS date,
            COALESCE(SUM(subtotal_minor - discount_minor), 0)::bigint AS revenue_minor,
            COUNT(*)::int AS order_count
          FROM orders
          WHERE tenant_id = ${office.tenantId}
            AND office_id = ${office.officeId}
            AND created_at >= ${range.start}
            AND created_at < ${range.end}
            AND status <> 'cancelled'
          GROUP BY 1
          ORDER BY 1 ASC
        `),
        this.db
          .select({
            status: orders.status,
            total: count(),
          })
          .from(orders)
          .where(
            and(
              eq(orders.tenantId, office.tenantId),
              eq(orders.officeId, office.officeId),
              gte(orders.createdAt, range.start),
              lt(orders.createdAt, range.end),
            ),
          )
          .groupBy(orders.status),
        this.db
          .select({ total: count() })
          .from(customers)
          .where(
            and(
              eq(customers.tenantId, office.tenantId),
              eq(customers.officeId, office.officeId),
              gte(customers.createdAt, range.start),
              lt(customers.createdAt, range.end),
            ),
          ),
        this.db.execute<TopVariantSqlRow>(sql`
          WITH scoped_items AS (
            SELECT
              oi.id AS item_id,
              oi.variant_id,
              oi.product_name,
              oi.sku,
              oi.options,
              oi.quantity,
              oi.line_total_minor,
              o.created_at
            FROM order_items oi
            INNER JOIN orders o
              ON o.tenant_id = oi.tenant_id
              AND o.office_id = oi.office_id
              AND o.id = oi.order_id
            WHERE o.tenant_id = ${office.tenantId}
              AND o.office_id = ${office.officeId}
              AND o.created_at >= ${range.start}
              AND o.created_at < ${range.end}
              AND o.status <> 'cancelled'
          ),
          aggregated AS (
            SELECT
              variant_id,
              SUM(quantity)::bigint AS quantity,
              SUM(line_total_minor)::bigint AS revenue_minor
            FROM scoped_items
            GROUP BY variant_id
          ),
          latest_snapshot AS (
            SELECT DISTINCT ON (variant_id)
              variant_id,
              product_name,
              sku,
              options
            FROM scoped_items
            ORDER BY variant_id, created_at DESC, item_id DESC
          )
          SELECT
            a.variant_id,
            l.product_name,
            l.sku,
            l.options,
            a.quantity,
            a.revenue_minor
          FROM aggregated a
          INNER JOIN latest_snapshot l ON l.variant_id = a.variant_id
          ORDER BY a.revenue_minor DESC, a.quantity DESC, a.variant_id ASC
          LIMIT 10
        `),
        this.db
          .select({ total: count() })
          .from(productVariants)
          .where(
            and(
              eq(productVariants.tenantId, office.tenantId),
              eq(productVariants.officeId, office.officeId),
              eq(productVariants.status, 'active'),
              lte(productVariants.stockOnHand, productVariants.lowStockThreshold),
            ),
          ),
      ]);

    const revenueByDayRows: AnalyticsRevenueByDayRow[] = revenueResult.rows.map((row) => ({
      date: row.date,
      revenueMinor: toSafeNonNegativeInt(row.revenue_minor, 'revenue_minor'),
      orderCount: toSafeNonNegativeInt(row.order_count, 'order_count'),
    }));

    const ordersByStatus: Partial<Record<keyof AnalyticsOrdersByStatus, number>> = {};
    for (const row of statusRows) {
      ordersByStatus[row.status] = toSafeNonNegativeInt(row.total, `ordersByStatus.${row.status}`);
    }

    const topVariants: AnalyticsTopVariantRow[] = topVariantsResult.rows.map((row) => ({
      variantId: row.variant_id,
      productName: row.product_name,
      sku: row.sku,
      options: row.options ?? {},
      quantity: toSafeNonNegativeInt(row.quantity, 'topVariants.quantity'),
      revenueMinor: toSafeNonNegativeInt(row.revenue_minor, 'topVariants.revenue_minor'),
    }));

    return {
      revenueByDayRows,
      ordersByStatus,
      newCustomers: toSafeNonNegativeInt(customerRow?.total ?? 0, 'newCustomers'),
      topVariants,
      lowStockCount: toSafeNonNegativeInt(lowStockRow?.total ?? 0, 'lowStockCount'),
    };
  }
}
