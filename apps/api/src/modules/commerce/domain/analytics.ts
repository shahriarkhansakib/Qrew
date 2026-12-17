import { DEFAULT_SUMMARY_TIMEZONE, type OrderStatus } from '@qrew/contracts';
import { ValidationError } from '../../../shared/errors.js';
import { addCalendarDays, getTodayDateString } from '../../../shared/timezone.js';
import type { OfficeRef } from './commerce.js';

export const DEFAULT_ANALYTICS_DAYS = 30;
export const MAX_ANALYTICS_DAYS = 366;

export interface AnalyticsDateRange {
  readonly from: string;
  readonly to: string;
  readonly timeZone: string;
}

export interface AnalyticsRevenueByDayRow {
  readonly date: string;
  readonly revenueMinor: number;
  readonly orderCount: number;
}

export type AnalyticsOrdersByStatus = Readonly<Record<OrderStatus, number>>;

export interface AnalyticsTopVariantRow {
  readonly variantId: string;
  readonly productName: string;
  readonly sku: string;
  readonly options: Record<string, string>;
  readonly quantity: number;
  readonly revenueMinor: number;
}

export interface CommerceAnalyticsAggregate {
  readonly revenueByDayRows: readonly AnalyticsRevenueByDayRow[];
  readonly ordersByStatus: Partial<AnalyticsOrdersByStatus>;
  readonly newCustomers: number;
  readonly topVariants: readonly AnalyticsTopVariantRow[];
  readonly lowStockCount: number;
}

export interface CommerceAnalyticsRepositoryPort {
  getAnalytics(
    office: OfficeRef,
    range: {
      readonly start: Date;
      readonly end: Date;
      readonly timeZone: string;
    },
  ): Promise<CommerceAnalyticsAggregate>;
}

const MS_PER_DAY = 86_400_000;

function toUtcDayMs(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1);
}

/**
 * Resolves and validates `[from, to]` inclusive calendar dates in `Asia/Dhaka`.
 * Defaults to a 30-day window ending today and enforces a 366-day maximum.
 */
export function resolveAnalyticsDateRange(input: {
  readonly from?: string;
  readonly to?: string;
  readonly now?: Date;
  readonly timeZone?: string;
}): AnalyticsDateRange {
  const timeZone = input.timeZone ?? DEFAULT_SUMMARY_TIMEZONE;
  const now = input.now ?? new Date();
  const to = input.to ?? getTodayDateString(now, timeZone);
  const from = input.from ?? addCalendarDays(to, -(DEFAULT_ANALYTICS_DAYS - 1));

  if (from > to) {
    throw new ValidationError('Invalid analytics date range', [
      { field: 'from', message: '`from` must be on or before `to`', code: 'invalid_range' },
    ]);
  }

  const inclusiveDays = Math.round((toUtcDayMs(to) - toUtcDayMs(from)) / MS_PER_DAY) + 1;
  if (inclusiveDays > MAX_ANALYTICS_DAYS) {
    throw new ValidationError('Invalid analytics date range', [
      {
        field: 'to',
        message: `Date range must not exceed ${MAX_ANALYTICS_DAYS} days`,
        code: 'range_too_large',
      },
    ]);
  }

  return { from, to, timeZone };
}
