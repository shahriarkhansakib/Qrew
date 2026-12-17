import type { CommerceAnalyticsDto, CommerceAnalyticsQuery } from '@qrew/contracts';
import { enumerateDateRange, getDateRangeBoundsUtc } from '../../../shared/timezone.js';
import {
  type CommerceAnalyticsRepositoryPort,
  resolveAnalyticsDateRange,
} from '../domain/analytics.js';
import type { OfficeDecision } from './office-modules.js';

export class GetCommerceAnalyticsUseCase {
  constructor(
    private readonly analyticsRepo: CommerceAnalyticsRepositoryPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly query: CommerceAnalyticsQuery;
    readonly now?: Date;
  }): Promise<CommerceAnalyticsDto> {
    const { from, to, timeZone } = resolveAnalyticsDateRange({
      from: input.query.from,
      to: input.query.to,
      now: input.now ?? this.now(),
    });

    const { start, end } = getDateRangeBoundsUtc(from, to, timeZone);
    const office = {
      tenantId: input.decision.scope.tenantId,
      officeId: input.decision.scope.officeId,
    };

    const aggregate = await this.analyticsRepo.getAnalytics(office, {
      start,
      end,
      timeZone,
    });

    const byDate = new Map(aggregate.revenueByDayRows.map((row) => [row.date, row]));
    const revenueByDay = enumerateDateRange(from, to).map((date) => {
      const row = byDate.get(date);
      return {
        date,
        revenueMinor: row?.revenueMinor ?? 0,
        orderCount: row?.orderCount ?? 0,
      };
    });

    let revenueMinor = 0;
    let orderCount = 0;
    for (const day of revenueByDay) {
      revenueMinor += day.revenueMinor;
      orderCount += day.orderCount;
    }

    const averageOrderMinor = orderCount > 0 ? Math.round(revenueMinor / orderCount) : 0;

    return {
      revenueByDay,
      ordersByStatus: {
        pending: aggregate.ordersByStatus.pending ?? 0,
        confirmed: aggregate.ordersByStatus.confirmed ?? 0,
        shipped: aggregate.ordersByStatus.shipped ?? 0,
        delivered: aggregate.ordersByStatus.delivered ?? 0,
        cancelled: aggregate.ordersByStatus.cancelled ?? 0,
      },
      totals: {
        revenueMinor,
        orderCount,
        averageOrderMinor,
        newCustomers: aggregate.newCustomers,
      },
      topVariants: aggregate.topVariants.map((variant) => ({
        variantId: variant.variantId,
        productName: variant.productName,
        sku: variant.sku,
        options: { ...variant.options },
        quantity: variant.quantity,
        revenueMinor: variant.revenueMinor,
      })),
      lowStockCount: aggregate.lowStockCount,
    };
  }
}
