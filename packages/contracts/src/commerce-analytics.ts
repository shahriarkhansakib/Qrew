import { z } from 'zod';
import { TodayOrdersByStatusDtoSchema } from './commerce.js';
import { UuidV7Schema } from './common.js';

export const CommerceAnalyticsQuerySchema = z.object({
  /** Inclusive start calendar date (`YYYY-MM-DD`) in `Asia/Dhaka`. */
  from: z.iso.date().optional(),
  /** Inclusive end calendar date (`YYYY-MM-DD`) in `Asia/Dhaka`. */
  to: z.iso.date().optional(),
});
export type CommerceAnalyticsQuery = z.infer<typeof CommerceAnalyticsQuerySchema>;

export const CommerceRevenueByDayDtoSchema = z.object({
  date: z.iso.date(),
  /** Goods-only revenue (`SUM(subtotal_minor - discount_minor)`), excluding delivery fees, over non-cancelled orders (including `pending`). */
  revenueMinor: z.number().int().nonnegative(),
  /** Count of non-cancelled orders (including `pending`) created on this `Asia/Dhaka` calendar date. */
  orderCount: z.number().int().nonnegative(),
});
export type CommerceRevenueByDayDto = z.infer<typeof CommerceRevenueByDayDtoSchema>;

export const CommerceAnalyticsTotalsDtoSchema = z.object({
  /** Sum of goods-only revenue (`subtotal_minor - discount_minor`, excluding delivery fees) across non-cancelled orders (including `pending`) in the range. */
  revenueMinor: z.number().int().nonnegative(),
  /** Count of non-cancelled orders (including `pending`) in the range; excludes `cancelled` orders (unlike `ordersByStatus`). */
  orderCount: z.number().int().nonnegative(),
  /** Rounded average goods-only revenue per non-cancelled order (`Math.round(revenueMinor / orderCount)`, or `0` when `orderCount === 0`). */
  averageOrderMinor: z.number().int().nonnegative(),
  newCustomers: z.number().int().nonnegative(),
});
export type CommerceAnalyticsTotalsDto = z.infer<typeof CommerceAnalyticsTotalsDtoSchema>;

export const CommerceTopVariantDtoSchema = z.object({
  variantId: UuidV7Schema,
  productName: z.string(),
  sku: z.string(),
  options: z.record(z.string(), z.string()),
  quantity: z.number().int().positive(),
  /** Sum of `line_total_minor` across non-cancelled orders (before any order-level discount), so top variants can add up to more than `revenueByDay[].revenueMinor` or `totals.revenueMinor`. */
  revenueMinor: z.number().int().nonnegative(),
});
export type CommerceTopVariantDto = z.infer<typeof CommerceTopVariantDtoSchema>;

export const CommerceAnalyticsDtoSchema = z.object({
  revenueByDay: z.array(CommerceRevenueByDayDtoSchema),
  /** Order counts by status in the requested range, including `cancelled` (whereas `totals.orderCount` and `revenueByDay[].orderCount` exclude `cancelled`). */
  ordersByStatus: TodayOrdersByStatusDtoSchema,
  totals: CommerceAnalyticsTotalsDtoSchema,
  /** Up to 10 variants across non-cancelled orders in the range, ranked by `revenueMinor DESC, quantity DESC, variantId ASC`. */
  topVariants: z.array(CommerceTopVariantDtoSchema),
  /** Current count of active variants with `stock_on_hand <= low_stock_threshold` (live inventory snapshot, not scoped to the requested date range). */
  lowStockCount: z.number().int().nonnegative(),
});
export type CommerceAnalyticsDto = z.infer<typeof CommerceAnalyticsDtoSchema>;
