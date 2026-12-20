/**
 * The public Storefront API (`/api/storefront/v1`), called from a shop's own website. Everything
 * here can be read by anyone who visits that website, so no DTO carries stock numbers, costs or
 * private fields.
 */
import { z } from 'zod';
import { OrderStatusSchema } from './commerce-orders.js';
import { UuidV7Schema } from './common.js';

/** Names the storefront channel. It is public by design. */
export const STOREFRONT_KEY_HEADER = 'X-Qrew-Storefront-Key';
export const STOREFRONT_MAX_ORDER_LINES = 50;
/**
 * The most of one variant a guest may order at once. It keeps one unpaid order from taking all
 * the stock, and stops stock counts above it from being probed.
 */
export const STOREFRONT_MAX_QUANTITY = 20;

export const StorefrontCatalogDtoSchema = z.object({
  storeName: z.string(),
  /** ISO 4217 code of every price. */
  currency: z.string().regex(/^[A-Z]{3}$/),
  categories: z.array(z.string()),
});
export type StorefrontCatalogDto = z.infer<typeof StorefrontCatalogDtoSchema>;

export const StorefrontImageDtoSchema = z.object({
  url: z.url(),
  alt: z.string().nullable(),
  /** Set when the image shows one variant only. */
  variantId: UuidV7Schema.nullable(),
});
export type StorefrontImageDto = z.infer<typeof StorefrontImageDtoSchema>;

export const StorefrontVariantDtoSchema = z.object({
  id: UuidV7Schema,
  options: z.record(z.string(), z.string()),
  priceMinor: z.number().int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  /** Whether at least one can be ordered. The count is never sent. */
  available: z.boolean(),
});
export type StorefrontVariantDto = z.infer<typeof StorefrontVariantDtoSchema>;

export const StorefrontProductDtoSchema = z.object({
  id: UuidV7Schema,
  name: z.string(),
  /** Public custom fields only, by field key. */
  fields: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])),
  optionNames: z.array(z.string()),
  images: z.array(StorefrontImageDtoSchema),
  variants: z.array(StorefrontVariantDtoSchema),
});
export type StorefrontProductDto = z.infer<typeof StorefrontProductDtoSchema>;

export const ListStorefrontProductsQuerySchema = z.object({
  category: z.string().trim().min(1).max(120).optional(),
  /** Matches part of the product name. */
  q: z.string().trim().max(200).optional(),
  /** `nextCursor` of the previous page. */
  cursor: UuidV7Schema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(24),
});
export type ListStorefrontProductsQuery = z.infer<typeof ListStorefrontProductsQuerySchema>;

export const StorefrontProductListDtoSchema = z.object({
  /** Newest first. */
  items: z.array(StorefrontProductDtoSchema),
  nextCursor: UuidV7Schema.nullable(),
});
export type StorefrontProductListDto = z.infer<typeof StorefrontProductListDtoSchema>;

/** A Bangladesh mobile number, returned in its 11 digit local form (`01XXXXXXXXX`). */
export const StorefrontPhoneSchema = z
  .string()
  .trim()
  .max(32)
  .transform((phone) => phone.replace(/[\s().-]/g, ''))
  .pipe(z.string().regex(/^(?:\+?88)?01[3-9][0-9]{8}$/, 'Expected a Bangladesh mobile number'))
  .transform((phone) => phone.slice(-11));

export const StorefrontCheckoutRequestSchema = z.strictObject({
  customer: z.strictObject({
    name: z.string().trim().min(1).max(200),
    phone: StorefrontPhoneSchema,
  }),
  address: z.string().trim().min(5).max(800),
  district: z.string().trim().min(2).max(100),
  note: z.string().trim().min(1).max(500).nullable().default(null),
  /** A variant named twice becomes one line. */
  lines: z
    .array(
      z.strictObject({
        variantId: UuidV7Schema,
        quantity: z.number().int().min(1).max(STOREFRONT_MAX_QUANTITY),
      }),
    )
    .min(1)
    .max(STOREFRONT_MAX_ORDER_LINES)
    // A variant split over several lines still counts as one.
    .superRefine((lines, ctx) => {
      const totals = new Map<string, number>();
      for (const [index, { variantId, quantity }] of lines.entries()) {
        const id = variantId.toLowerCase();
        const total = (totals.get(id) ?? 0) + quantity;
        totals.set(id, total);
        if (total > STOREFRONT_MAX_QUANTITY) {
          ctx.addIssue({
            code: 'custom',
            path: [index, 'quantity'],
            message: `At most ${STOREFRONT_MAX_QUANTITY} of one variant can be ordered at once`,
          });
        }
      }
    }),
  /** From the Turnstile widget. A token works once. */
  turnstileToken: z.string().max(2048).optional(),
});
export type StorefrontCheckoutRequest = z.infer<typeof StorefrontCheckoutRequestSchema>;
/** What a website sends: `note` and `turnstileToken` may be left out. */
export type StorefrontCheckoutInput = z.input<typeof StorefrontCheckoutRequestSchema>;

export const StorefrontCheckoutDtoSchema = z.object({
  orderNumber: z.number().int(),
  orderDisplayNumber: z.string(),
  status: OrderStatusSchema,
  /** Paid in cash on delivery. */
  totalMinor: z.number().int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
export type StorefrontCheckoutDto = z.infer<typeof StorefrontCheckoutDtoSchema>;
