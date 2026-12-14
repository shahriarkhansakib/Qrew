import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import {
  CreateProductRequestSchema,
  CreateVariantRequestSchema,
  ListProductsQuerySchema,
  ProductDetailDtoSchema,
  ProductListDtoSchema,
  ProductVariantDtoSchema,
  UpdateProductRequestSchema,
  UpdateVariantRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import type { Context } from 'hono';
import { ForbiddenError } from '../../../shared/errors.js';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { type AuthzEnvVariables, PERMISSIONS, type Permission } from '../../authz/index.js';
import type { OfficeDecision } from '../application/office-modules.js';
import type { ImageView } from '../application/product-image-views.js';
import type {
  AddVariantUseCase,
  ArchiveProductUseCase,
  ArchiveVariantUseCase,
  CreateProductUseCase,
  GetProductUseCase,
  ListProductsUseCase,
  ProductDetail,
  UpdateProductUseCase,
  UpdateVariantUseCase,
} from '../application/products.js';
import type { ProductRecord, VariantRecord } from '../domain/products.js';
import {
  body,
  type CommerceGuardDeps,
  createCommerceGuard,
  errors,
  json,
  OfficeParamsSchema,
  PREFIX,
  VariantParamsSchema,
} from './commerce-route-helpers.js';

const ProductParamsSchema = OfficeParamsSchema.extend({ productId: UuidV7Schema });

const listProductsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/products`,
  tags: ['Products'],
  summary: 'List and search the products of an office',
  request: { params: OfficeParamsSchema, query: ListProductsQuerySchema },
  responses: { 200: json(ProductListDtoSchema, 'A page of products'), ...errors },
});

const getProductRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/products/{productId}`,
  tags: ['Products'],
  summary: 'Read a product with its variants',
  request: { params: ProductParamsSchema },
  responses: { 200: json(ProductDetailDtoSchema, 'Product'), ...errors },
});

const createProductRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/products`,
  tags: ['Products'],
  summary: 'Create a product with its variants',
  request: { params: OfficeParamsSchema, body: body(CreateProductRequestSchema) },
  responses: { 201: json(ProductDetailDtoSchema, 'Product created'), ...errors },
});

const updateProductRoute = createRoute({
  method: 'patch',
  path: `${PREFIX}/products/{productId}`,
  tags: ['Products'],
  summary: 'Change the name or custom fields of a product',
  request: { params: ProductParamsSchema, body: body(UpdateProductRequestSchema) },
  responses: { 200: json(ProductDetailDtoSchema, 'Product updated'), ...errors },
});

const archiveProductRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/products/{productId}/archive`,
  tags: ['Products'],
  summary: 'Archive a product and its variants',
  request: { params: ProductParamsSchema },
  responses: { 200: json(ProductDetailDtoSchema, 'Product archived'), ...errors },
});

const addVariantRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/products/{productId}/variants`,
  tags: ['Product variants'],
  summary: 'Add a variant to a product',
  request: { params: ProductParamsSchema, body: body(CreateVariantRequestSchema) },
  responses: { 201: json(ProductVariantDtoSchema, 'Variant created'), ...errors },
});

const updateVariantRoute = createRoute({
  method: 'patch',
  path: `${PREFIX}/variants/{variantId}`,
  tags: ['Product variants'],
  summary: 'Change the SKU, price, low stock threshold or custom fields of a variant',
  request: { params: VariantParamsSchema, body: body(UpdateVariantRequestSchema) },
  responses: { 200: json(ProductVariantDtoSchema, 'Variant updated'), ...errors },
});

const archiveVariantRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/variants/{variantId}/archive`,
  tags: ['Product variants'],
  summary: 'Archive a variant',
  request: { params: VariantParamsSchema },
  responses: { 200: json(ProductVariantDtoSchema, 'Variant archived'), ...errors },
});

function toProductDto(record: ProductRecord, images: readonly ImageView[]) {
  return {
    ...record,
    images: [...images],
    optionNames: [...record.optionNames],
    imageKeys: [...record.imageKeys],
    archivedAt: record.archivedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function toVariantDto({
  tenantId: _tenantId,
  officeId: _officeId,
  ...record
}: VariantRecord) {
  return {
    ...record,
    archivedAt: record.archivedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function toDetailDto({ product, variants, images }: ProductDetail) {
  return { ...toProductDto(product, images), variants: variants.map(toVariantDto) };
}

export function createProductRouter(
  deps: CommerceGuardDeps & {
    readonly listProducts: ListProductsUseCase;
    readonly getProduct: GetProductUseCase;
    readonly createProduct: CreateProductUseCase;
    readonly updateProduct: UpdateProductUseCase;
    readonly archiveProduct: ArchiveProductUseCase;
    readonly addVariant: AddVariantUseCase;
    readonly updateVariant: UpdateVariantUseCase;
    readonly archiveVariant: ArchiveVariantUseCase;
  },
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });
  const guard = createCommerceGuard(router, deps);

  /** A further permission on the scope the guard already authorized. Throws 403. */
  const authorizeAlso = (c: Context<{ Variables: AuthzEnvVariables }>, permission: Permission) =>
    deps.authorizationEngine.authorize({
      actor: c.get('actor'),
      scope: c.get('authzDecision').scope,
      permission,
    });

  guard('GET', '/products', PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ);
  guard('GET', '/products/:productId', PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ);
  guard('POST', '/products', PERMISSIONS.OFFICE_COMMERCE_PRODUCT_CREATE);
  guard('PATCH', '/products/:productId', PERMISSIONS.OFFICE_COMMERCE_PRODUCT_UPDATE);
  guard('POST', '/products/:productId/archive', PERMISSIONS.OFFICE_COMMERCE_PRODUCT_ARCHIVE);
  guard('POST', '/products/:productId/variants', PERMISSIONS.OFFICE_COMMERCE_VARIANT_CREATE);
  guard('PATCH', '/variants/:variantId', PERMISSIONS.OFFICE_COMMERCE_VARIANT_UPDATE);
  guard('POST', '/variants/:variantId/archive', PERMISSIONS.OFFICE_COMMERCE_VARIANT_ARCHIVE);

  router.openapi(listProductsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const query = c.req.valid('query');
    const { items, totalItems } = await deps.listProducts.execute({ decision, query });
    return c.json(
      {
        items: items.map(({ product, images }) => toProductDto(product, images)),
        meta: {
          page: query.page,
          pageSize: query.pageSize,
          totalItems,
          totalPages: Math.ceil(totalItems / query.pageSize),
        },
      },
      200,
    );
  });

  router.openapi(getProductRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { productId } = c.req.valid('param');
    const detail = await deps.getProduct.execute({ decision, productId });
    return c.json(toDetailDto(detail), 200);
  });

  router.openapi(createProductRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    await authorizeAlso(c, PERMISSIONS.OFFICE_COMMERCE_VARIANT_CREATE);
    const product = c.req.valid('json');
    const detail = await deps.createProduct.execute({ decision, product });
    return c.json(toDetailDto(detail), 201);
  });

  router.openapi(updateProductRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { productId } = c.req.valid('param');
    const changes = c.req.valid('json');
    const detail = await deps.updateProduct.execute({ decision, productId, changes });
    return c.json(toDetailDto(detail), 200);
  });

  router.openapi(archiveProductRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { productId } = c.req.valid('param');
    const detail = await deps.archiveProduct.execute({ decision, productId });
    return c.json(toDetailDto(detail), 200);
  });

  router.openapi(addVariantRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { productId } = c.req.valid('param');
    const variant = c.req.valid('json');
    const record = await deps.addVariant.execute({ decision, productId, variant });
    return c.json(toVariantDto(record), 201);
  });

  router.openapi(updateVariantRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { variantId } = c.req.valid('param');
    const changes = c.req.valid('json');
    let canSetPrice = false;
    if (changes.priceMinor !== undefined) {
      try {
        await authorizeAlso(c, PERMISSIONS.OFFICE_COMMERCE_VARIANT_SET_PRICE);
        canSetPrice = true;
      } catch (error) {
        // Sending the current price is not a change, so the use case decides.
        if (!(error instanceof ForbiddenError)) throw error;
      }
    }
    const record = await deps.updateVariant.execute({ decision, variantId, changes, canSetPrice });
    return c.json(toVariantDto(record), 200);
  });

  router.openapi(archiveVariantRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { variantId } = c.req.valid('param');
    const record = await deps.archiveVariant.execute({ decision, variantId });
    return c.json(toVariantDto(record), 200);
  });

  return router;
}
