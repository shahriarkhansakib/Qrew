import { describe, expect, it, vi } from 'vitest';
import { asOfficeId, asTenantId } from '../../authz/index.js';
import type { CommerceAnalyticsRepositoryPort } from '../domain/analytics.js';
import { GetCommerceAnalyticsUseCase } from './analytics.js';
import type { OfficeDecision } from './office-modules.js';

const TENANT_ID = asTenantId('01900000-0000-7000-8000-000000000001');
const OFFICE_ID = asOfficeId('01900000-0000-7000-8000-000000000011');
const VARIANT_ID = '01900000-0000-7000-8000-000000000021';

const DECISION = {
  scope: { kind: 'office', tenantId: TENANT_ID, officeId: OFFICE_ID },
} as unknown as OfficeDecision;

describe('GetCommerceAnalyticsUseCase', () => {
  it('zero-fills missing dates, normalizes statuses, and computes rounded totals', async () => {
    const getAnalytics = vi
      .fn<CommerceAnalyticsRepositoryPort['getAnalytics']>()
      .mockResolvedValue({
        revenueByDayRows: [
          { date: '2026-12-14', revenueMinor: 1000, orderCount: 1 },
          { date: '2026-12-16', revenueMinor: 2005, orderCount: 2 },
        ],
        ordersByStatus: {
          pending: 1,
          delivered: 2,
          cancelled: 3,
        },
        newCustomers: 4,
        topVariants: [
          {
            variantId: VARIANT_ID,
            productName: 'Shirt',
            sku: 'SH-1',
            options: { size: 'M' },
            quantity: 3,
            revenueMinor: 3005,
          },
        ],
        lowStockCount: 7,
      });

    const useCase = new GetCommerceAnalyticsUseCase({ getAnalytics });
    const result = await useCase.execute({
      decision: DECISION,
      query: { from: '2026-12-14', to: '2026-12-16' },
    });

    expect(getAnalytics).toHaveBeenCalledWith(
      { tenantId: TENANT_ID, officeId: OFFICE_ID },
      {
        start: new Date('2026-12-13T18:00:00.000Z'),
        end: new Date('2026-12-16T18:00:00.000Z'),
        timeZone: 'Asia/Dhaka',
      },
    );

    expect(result).toEqual({
      revenueByDay: [
        { date: '2026-12-14', revenueMinor: 1000, orderCount: 1 },
        { date: '2026-12-15', revenueMinor: 0, orderCount: 0 },
        { date: '2026-12-16', revenueMinor: 2005, orderCount: 2 },
      ],
      ordersByStatus: {
        pending: 1,
        confirmed: 0,
        shipped: 0,
        delivered: 2,
        cancelled: 3,
      },
      totals: {
        revenueMinor: 3005,
        orderCount: 3,
        averageOrderMinor: 1002,
        newCustomers: 4,
      },
      topVariants: [
        {
          variantId: VARIANT_ID,
          productName: 'Shirt',
          sku: 'SH-1',
          options: { size: 'M' },
          quantity: 3,
          revenueMinor: 3005,
        },
      ],
      lowStockCount: 7,
    });
  });

  it('returns averageOrderMinor = 0 when there are no non-cancelled orders', async () => {
    const getAnalytics = vi
      .fn<CommerceAnalyticsRepositoryPort['getAnalytics']>()
      .mockResolvedValue({
        revenueByDayRows: [],
        ordersByStatus: { cancelled: 2 },
        newCustomers: 1,
        topVariants: [],
        lowStockCount: 0,
      });

    const useCase = new GetCommerceAnalyticsUseCase({ getAnalytics });
    const result = await useCase.execute({
      decision: DECISION,
      query: { from: '2026-12-15', to: '2026-12-16' },
    });

    expect(result.totals).toEqual({
      revenueMinor: 0,
      orderCount: 0,
      averageOrderMinor: 0,
      newCustomers: 1,
    });
    expect(result.revenueByDay).toEqual([
      { date: '2026-12-15', revenueMinor: 0, orderCount: 0 },
      { date: '2026-12-16', revenueMinor: 0, orderCount: 0 },
    ]);
  });
});
