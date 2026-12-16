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
  revenueMinor: z.number().int().nonnegative(),
  orderCount: z.number().int().nonnegative(),
});
export type CommerceRevenueByDayDto = z.infer<typeof CommerceRevenueByDayDtoSchema>;

export const CommerceAnalyticsTotalsDtoSchema = z.object({
  revenueMinor: z.number().int().nonnegative(),
  orderCount: z.number().int().nonnegative(),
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
  revenueMinor: z.number().int().nonnegative(),
});
export type CommerceTopVariantDto = z.infer<typeof CommerceTopVariantDtoSchema>;

export const CommerceAnalyticsDtoSchema = z.object({
  revenueByDay: z.array(CommerceRevenueByDayDtoSchema),
  ordersByStatus: TodayOrdersByStatusDtoSchema,
  totals: CommerceAnalyticsTotalsDtoSchema,
  topVariants: z.array(CommerceTopVariantDtoSchema),
  lowStockCount: z.number().int().nonnegative(),
});
export type CommerceAnalyticsDto = z.infer<typeof CommerceAnalyticsDtoSchema>;
