import { z } from 'zod';
import { MAX_STOCK } from './commerce-products.js';
import { createPaginatedResponseSchema, PaginationQuerySchema, UuidV7Schema } from './common.js';

export const OrderStatusSchema = z.enum([
  'pending',
  'confirmed',
  'shipped',
  'delivered',
  'cancelled',
]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

/** Where an order came from: staff in Qrew, or the shop's website. */
export const OrderSourceSchema = z.enum(['admin', 'web']);
export type OrderSource = z.infer<typeof OrderSourceSchema>;

/**
 * The `Idempotency-Key` header: 1 to 255 visible ASCII characters. Orders and checkout require it.
 * Client payments, client ledger adjustments, expenses, requisitions, wallet settlements and wallet
 * adjustments accept it, and clients should always send it: one new key per opened form, the same
 * key when the same request is sent again. A repeat answers the first `201`; the same key with
 * another request answers `409 IDEMPOTENCY_KEY_REUSED`.
 */
export const IdempotencyKeySchema = z
  .string()
  .max(255)
  .regex(/^[\x21-\x7e]+$/, 'Expected 1 to 255 visible ASCII characters');

/** Money in minor units of the office currency. */
const MoneyMinorSchema = z.number().int().min(0);
const FreeTextSchema = z.string().trim().min(1).max(1000);

export const CreateOrderItemRequestSchema = z.strictObject({
  variantId: UuidV7Schema,
  quantity: z.number().int().min(1).max(MAX_STOCK),
});

/** Prices are never sent: the server takes them from the variants. */
export const CreateOrderRequestSchema = z.strictObject({
  customerId: UuidV7Schema,
  /** A variant named twice becomes one line. */
  items: z.array(CreateOrderItemRequestSchema).min(1).max(100),
  shippingAddress: FreeTextSchema.nullable().default(null),
  note: FreeTextSchema.nullable().default(null),
  discountMinor: MoneyMinorSchema.default(0),
  deliveryFeeMinor: MoneyMinorSchema.optional(),
});
export type CreateOrderRequest = z.infer<typeof CreateOrderRequestSchema>;

export const UpdateOrderStatusRequestSchema = z.strictObject({ status: OrderStatusSchema });
export type UpdateOrderStatusRequest = z.infer<typeof UpdateOrderStatusRequestSchema>;

export const CancelOrderRequestSchema = z.strictObject({
  reason: z.string().trim().min(1).max(500),
});
export type CancelOrderRequest = z.infer<typeof CancelOrderRequestSchema>;

export const ListOrdersQuerySchema = PaginationQuerySchema.extend({
  status: OrderStatusSchema.optional(),
  /** `web` for orders from a website, `admin` for orders staff made. */
  source: OrderSourceSchema.optional(),
  customerId: UuidV7Schema.optional(),
  /** Created at or after this time. */
  from: z.iso.datetime({ offset: true }).optional(),
  /** Created at or before this time. */
  to: z.iso.datetime({ offset: true }).optional(),
  /** Matches the order number (`1001` or `#1001`), or part of the customer's name or phone. */
  search: z.string().trim().max(200).optional(),
});
export type ListOrdersQuery = z.infer<typeof ListOrdersQuerySchema>;

/** What was sold, as it was at the time of the sale. */
export const OrderItemDtoSchema = z.object({
  id: UuidV7Schema,
  variantId: UuidV7Schema,
  productName: z.string(),
  sku: z.string(),
  options: z.record(z.string(), z.string()),
  fieldsSnapshot: z.object({
    product: z.record(z.string(), z.unknown()),
    variant: z.record(z.string(), z.unknown()),
  }),
  quantity: z.number().int(),
  unitPriceMinor: z.number().int(),
  lineTotalMinor: z.number().int(),
});
export type OrderItemDto = z.infer<typeof OrderItemDtoSchema>;

export const OrderDtoSchema = z.object({
  id: UuidV7Schema,
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  /** Counts up from 1001 in each office. */
  number: z.number().int(),
  /** Formatted order number using the office's orders numbering config (e.g. `#1001` or `ORD-1001`). */
  displayNumber: z.string(),
  customerId: UuidV7Schema,
  customerName: z.string(),
  customerPhone: z.string().nullable(),
  shippingAddress: z.string().nullable(),
  note: z.string().nullable(),
  status: OrderStatusSchema,
  subtotalMinor: z.number().int(),
  discountMinor: z.number().int(),
  deliveryFeeMinor: z.number().int(),
  totalMinor: z.number().int(),
  currency: z.string(),
  createdBy: UuidV7Schema.nullable(),
  source: OrderSourceSchema,
  /** Set on `web` orders. */
  storefrontChannelId: UuidV7Schema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  cancelledAt: z.string().nullable(),
  cancelReason: z.string().nullable(),
});
export type OrderDto = z.infer<typeof OrderDtoSchema>;

export const OrderDetailDtoSchema = OrderDtoSchema.extend({
  items: z.array(OrderItemDtoSchema),
});
export type OrderDetailDto = z.infer<typeof OrderDetailDtoSchema>;

/** Lists do not carry the items. */
export const OrderListDtoSchema = createPaginatedResponseSchema(OrderDtoSchema);
export type OrderListDto = z.infer<typeof OrderListDtoSchema>;
