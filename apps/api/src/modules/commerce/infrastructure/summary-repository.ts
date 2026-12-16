import { and, count, eq, gte, inArray, lt, lte } from 'drizzle-orm';
import type { AppDatabase } from '../../../db/client.js';
import type { OfficeId, TenantId } from '../../authz/index.js';
import type { TenantCommerceSummaryPort } from '../../tenancy/index.js';
import { offices } from '../../tenancy/infrastructure/schema.js';
import type {
  CommerceSummaryRepositoryPort,
  OfficeOrderSummary,
  OfficeRef,
} from '../domain/commerce.js';
import { orders, productVariants } from './schema.js';

export class DrizzleCommerceSummaryRepository
  implements CommerceSummaryRepositoryPort, TenantCommerceSummaryPort
{
  constructor(private readonly db: AppDatabase) {}

  async countTodayOrdersAcrossOffices(input: {
    readonly tenantId: TenantId;
    readonly officeIds?: readonly OfficeId[];
    readonly start: Date;
    readonly end: Date;
  }): Promise<number> {
    if (input.officeIds && input.officeIds.length === 0) {
      return 0;
    }

    const [row] = await this.db
      .select({ total: count() })
      .from(orders)
      .innerJoin(
        offices,
        and(eq(orders.tenantId, offices.tenantId), eq(orders.officeId, offices.id)),
      )
      .where(
        and(
          eq(orders.tenantId, input.tenantId),
          eq(offices.status, 'active'),
          input.officeIds ? inArray(orders.officeId, [...input.officeIds]) : undefined,
          gte(orders.createdAt, input.start),
          lt(orders.createdAt, input.end),
        ),
      );
    return Number(row?.total ?? 0);
  }

  async getOfficeOrderSummary(
    office: OfficeRef,
    bounds: { readonly start: Date; readonly end: Date },
  ): Promise<OfficeOrderSummary> {
    const [todayRows, [pendingRow]] = await Promise.all([
      this.db
        .select({
          status: orders.status,
          source: orders.source,
          total: count(),
        })
        .from(orders)
        .where(
          and(
            eq(orders.tenantId, office.tenantId),
            eq(orders.officeId, office.officeId),
            gte(orders.createdAt, bounds.start),
            lt(orders.createdAt, bounds.end),
          ),
        )
        .groupBy(orders.status, orders.source),
      this.db
        .select({ total: count() })
        .from(orders)
        .where(
          and(
            eq(orders.tenantId, office.tenantId),
            eq(orders.officeId, office.officeId),
            eq(orders.status, 'pending'),
          ),
        ),
    ]);

    const todayOrdersByStatus = {
      pending: 0,
      confirmed: 0,
      shipped: 0,
      delivered: 0,
      cancelled: 0,
    };
    const todayOrdersBySource = {
      web: 0,
      admin: 0,
    };

    for (const row of todayRows) {
      const n = Number(row.total);
      todayOrdersByStatus[row.status] += n;
      todayOrdersBySource[row.source] += n;
    }

    return {
      todayOrdersByStatus,
      pendingOrders: Number(pendingRow?.total ?? 0),
      todayOrdersBySource,
    };
  }

  async countLowStockVariants(office: OfficeRef): Promise<number> {
    const [row] = await this.db
      .select({ total: count() })
      .from(productVariants)
      .where(
        and(
          eq(productVariants.tenantId, office.tenantId),
          eq(productVariants.officeId, office.officeId),
          eq(productVariants.status, 'active'),
          lte(productVariants.stockOnHand, productVariants.lowStockThreshold),
        ),
      );
    return Number(row?.total ?? 0);
  }
}
