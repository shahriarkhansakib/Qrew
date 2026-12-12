import { z } from 'zod';
import { ProductVariantDtoSchema } from './commerce-products.js';
import { createPaginatedResponseSchema, PaginationQuerySchema, UuidV7Schema } from './common.js';

export const StockMovementReasonSchema = z.enum([
  'opening',
  'receive',
  'adjust',
  'order',
  'order_cancel',
]);
export type StockMovementReason = z.infer<typeof StockMovementReasonSchema>;

/** The most units a variant can hold. */
export const MAX_STOCK = 1_000_000_000;

const NoteSchema = z.string().trim().min(1).max(500);

export const AdjustStockRequestSchema = z.strictObject({
  delta: z
    .number()
    .int()
    .min(-MAX_STOCK)
    .max(MAX_STOCK)
    .refine((delta) => delta !== 0, 'Delta cannot be 0'),
  note: NoteSchema,
});
export type AdjustStockRequest = z.infer<typeof AdjustStockRequestSchema>;

export const ReceiveStockRequestSchema = z.strictObject({
  quantity: z.number().int().min(1).max(MAX_STOCK),
  note: NoteSchema.optional(),
});
export type ReceiveStockRequest = z.infer<typeof ReceiveStockRequestSchema>;

export const ListStockMovementsQuerySchema = PaginationQuerySchema.extend({
  variantId: UuidV7Schema.optional(),
  productId: UuidV7Schema.optional(),
  reason: StockMovementReasonSchema.optional(),
});
export type ListStockMovementsQuery = z.infer<typeof ListStockMovementsQuerySchema>;

export const StockMovementDtoSchema = z.object({
  id: UuidV7Schema,
  variantId: UuidV7Schema,
  productId: UuidV7Schema,
  sku: z.string(),
  delta: z.number().int(),
  reason: StockMovementReasonSchema,
  note: z.string().nullable(),
  orderId: UuidV7Schema.nullable(),
  /** Tenant membership id of whoever made the change. */
  performedBy: UuidV7Schema.nullable(),
  stockAfter: z.number().int(),
  createdAt: z.string(),
});
export type StockMovementDto = z.infer<typeof StockMovementDtoSchema>;

export const StockMovementListDtoSchema = createPaginatedResponseSchema(StockMovementDtoSchema);
export type StockMovementListDto = z.infer<typeof StockMovementListDtoSchema>;

export const LowStockVariantDtoSchema = ProductVariantDtoSchema.extend({ productName: z.string() });
export type LowStockVariantDto = z.infer<typeof LowStockVariantDtoSchema>;

export const LowStockListDtoSchema = createPaginatedResponseSchema(LowStockVariantDtoSchema);
export type LowStockListDto = z.infer<typeof LowStockListDtoSchema>;
