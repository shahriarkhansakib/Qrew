import { z } from 'zod';
import { createPaginatedResponseSchema, PaginationQuerySchema, UuidV7Schema } from './common.js';

export const CatalogStatusSchema = z.enum(['active', 'archived']);
export type CatalogStatus = z.infer<typeof CatalogStatusSchema>;

const ProductNameSchema = z.string().trim().min(1).max(200);
const SkuSchema = z.string().trim().min(1).max(64);
const OptionNameSchema = z.string().trim().min(1).max(60);
const OptionNamesSchema = z
  .array(OptionNameSchema)
  .max(5)
  .refine((names) => new Set(names).size === names.length, 'Option names must be unique');
const VariantOptionsSchema = z.record(z.string(), z.string().trim().min(1).max(120));
/** Money in minor units of the office currency. */
const PriceMinorSchema = z.number().int().min(0);
/** The most units a variant can hold. */
export const MAX_STOCK = 1_000_000_000;
const StockQuantitySchema = z.number().int().min(0).max(MAX_STOCK);
/** Values are checked against the office's field definitions; `null` clears a field. */
const CustomFieldsSchema = z.record(z.string(), z.unknown());

export const CreateVariantRequestSchema = z.strictObject({
  sku: SkuSchema,
  /** One value for each of the product's `optionNames`. */
  options: VariantOptionsSchema.default({}),
  priceMinor: PriceMinorSchema,
  /** Recorded as an `opening` stock movement. */
  initialStock: StockQuantitySchema.default(0),
  lowStockThreshold: StockQuantitySchema.optional(),
  fields: CustomFieldsSchema.default({}),
});
export type CreateVariantRequest = z.infer<typeof CreateVariantRequestSchema>;

export const CreateProductRequestSchema = z.strictObject({
  name: ProductNameSchema,
  optionNames: OptionNamesSchema.default([]),
  fields: CustomFieldsSchema.default({}),
  variants: z.array(CreateVariantRequestSchema).min(1).max(100),
});
export type CreateProductRequest = z.infer<typeof CreateProductRequestSchema>;

/** `optionNames` is fixed once the product exists. */
export const UpdateProductRequestSchema = z
  .strictObject({
    name: ProductNameSchema.optional(),
    fields: CustomFieldsSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one property to update');
export type UpdateProductRequest = z.infer<typeof UpdateProductRequestSchema>;

/** `options` are fixed, and stock only changes through stock movements. */
export const UpdateVariantRequestSchema = z
  .strictObject({
    sku: SkuSchema.optional(),
    priceMinor: PriceMinorSchema.optional(),
    lowStockThreshold: StockQuantitySchema.optional(),
    fields: CustomFieldsSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one property to update');
export type UpdateVariantRequest = z.infer<typeof UpdateVariantRequestSchema>;

export const ListProductsQuerySchema = PaginationQuerySchema.extend({
  /** Matches part of the product name or of a variant SKU. */
  search: z.string().trim().max(200).optional(),
  status: CatalogStatusSchema.default('active'),
});
export type ListProductsQuery = z.infer<typeof ListProductsQuerySchema>;

export const ImageContentTypeSchema = z.enum(['image/jpeg', 'image/png', 'image/webp']);
export type ImageContentType = z.infer<typeof ImageContentTypeSchema>;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_PRODUCT_IMAGES = 20;

const ImageAltSchema = z.string().trim().min(1).max(200);

export const CreateImageUploadRequestSchema = z.strictObject({
  contentType: ImageContentTypeSchema,
  /** The exact size of the file that will be uploaded. */
  bytes: z.number().int().min(1).max(MAX_IMAGE_BYTES),
  variantId: UuidV7Schema.optional(),
});
export type CreateImageUploadRequest = z.infer<typeof CreateImageUploadRequestSchema>;

export const ImageUploadDtoSchema = z.object({
  /** `PUT` the file here with the same `Content-Type`. */
  uploadUrl: z.string(),
  storageKey: z.string(),
  expiresAt: z.string(),
});
export type ImageUploadDto = z.infer<typeof ImageUploadDtoSchema>;

export const ConfirmImageRequestSchema = z.strictObject({
  storageKey: z.string().min(1).max(300),
  variantId: UuidV7Schema.optional(),
  alt: ImageAltSchema.optional(),
});
export type ConfirmImageRequest = z.infer<typeof ConfirmImageRequestSchema>;

/** `null` clears the alt text, or makes the image one of the whole product. */
export const UpdateImageRequestSchema = z
  .strictObject({
    alt: ImageAltSchema.nullable().optional(),
    variantId: UuidV7Schema.nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one property to update');
export type UpdateImageRequest = z.infer<typeof UpdateImageRequestSchema>;

/** Every image of the product, in the new order. */
export const ReorderImagesRequestSchema = z.strictObject({
  imageIds: z
    .array(UuidV7Schema)
    .min(1)
    .max(MAX_PRODUCT_IMAGES)
    .refine((ids) => new Set(ids).size === ids.length, 'Image ids must be unique'),
});
export type ReorderImagesRequest = z.infer<typeof ReorderImagesRequestSchema>;

export const ProductImageDtoSchema = z.object({
  id: UuidV7Schema,
  url: z.string(),
  variantId: UuidV7Schema.nullable(),
  alt: z.string().nullable(),
  position: z.number().int(),
});
export type ProductImageDto = z.infer<typeof ProductImageDtoSchema>;

export const ProductImageListDtoSchema = z.object({ items: z.array(ProductImageDtoSchema) });
export type ProductImageListDto = z.infer<typeof ProductImageListDtoSchema>;

export const ProductDtoSchema = z.object({
  id: UuidV7Schema,
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  name: z.string(),
  optionNames: z.array(z.string()),
  imageKeys: z.array(z.string()),
  /** Ordered by `position`; empty when object storage is not configured. */
  images: z.array(ProductImageDtoSchema),
  fields: CustomFieldsSchema,
  status: CatalogStatusSchema,
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProductDto = z.infer<typeof ProductDtoSchema>;

export const ProductVariantDtoSchema = z.object({
  id: UuidV7Schema,
  productId: UuidV7Schema,
  sku: z.string(),
  options: z.record(z.string(), z.string()),
  priceMinor: z.number().int(),
  stockOnHand: z.number().int(),
  lowStockThreshold: z.number().int(),
  fields: CustomFieldsSchema,
  status: CatalogStatusSchema,
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProductVariantDto = z.infer<typeof ProductVariantDtoSchema>;

export const ProductDetailDtoSchema = ProductDtoSchema.extend({
  variants: z.array(ProductVariantDtoSchema),
});
export type ProductDetailDto = z.infer<typeof ProductDetailDtoSchema>;

export const ProductListDtoSchema = createPaginatedResponseSchema(ProductDtoSchema);
export type ProductListDto = z.infer<typeof ProductListDtoSchema>;
