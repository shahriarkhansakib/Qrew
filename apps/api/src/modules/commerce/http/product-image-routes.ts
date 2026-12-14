import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  ConfirmImageRequestSchema,
  CreateImageUploadRequestSchema,
  ImageUploadDtoSchema,
  ProductImageDtoSchema,
  ProductImageListDtoSchema,
  ReorderImagesRequestSchema,
  UpdateImageRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { type AuthzEnvVariables, PERMISSIONS } from '../../authz/index.js';
import type { OfficeDecision } from '../application/office-modules.js';
import type {
  ConfirmProductImageUseCase,
  DeleteProductImageUseCase,
  ReorderProductImagesUseCase,
  RequestImageUploadUseCase,
  UpdateProductImageUseCase,
} from '../application/product-images.js';
import {
  body,
  type CommerceGuardDeps,
  createCommerceGuard,
  errors,
  json,
  OfficeParamsSchema,
  PREFIX,
} from './commerce-route-helpers.js';

const ProductParamsSchema = OfficeParamsSchema.extend({ productId: UuidV7Schema });
const ImageParamsSchema = ProductParamsSchema.extend({ imageId: UuidV7Schema });

const imageErrors = { ...errors, 503: json(ApiErrorSchema, 'Image storage is not configured') };
const IMAGES = `${PREFIX}/products/{productId}/images`;

const uploadUrlRoute = createRoute({
  method: 'post',
  path: `${IMAGES}/upload-url`,
  tags: ['Product images'],
  summary: 'Get a URL to upload one image straight to object storage',
  request: { params: ProductParamsSchema, body: body(CreateImageUploadRequestSchema) },
  responses: { 200: json(ImageUploadDtoSchema, 'Upload URL, valid 5 minutes'), ...imageErrors },
});

const confirmRoute = createRoute({
  method: 'post',
  path: IMAGES,
  tags: ['Product images'],
  summary: 'Add an uploaded image to the product',
  request: { params: ProductParamsSchema, body: body(ConfirmImageRequestSchema) },
  responses: { 201: json(ProductImageDtoSchema, 'Image added'), ...imageErrors },
});

const reorderRoute = createRoute({
  method: 'patch',
  path: `${IMAGES}/order`,
  tags: ['Product images'],
  summary: 'Set the order of the product images',
  request: { params: ProductParamsSchema, body: body(ReorderImagesRequestSchema) },
  responses: { 200: json(ProductImageListDtoSchema, 'Images in order'), ...imageErrors },
});

const updateRoute = createRoute({
  method: 'patch',
  path: `${IMAGES}/{imageId}`,
  tags: ['Product images'],
  summary: 'Change the alt text or variant of an image',
  request: { params: ImageParamsSchema, body: body(UpdateImageRequestSchema) },
  responses: { 200: json(ProductImageDtoSchema, 'Image updated'), ...imageErrors },
});

const deleteRoute = createRoute({
  method: 'delete',
  path: `${IMAGES}/{imageId}`,
  tags: ['Product images'],
  summary: 'Delete an image and its file',
  request: { params: ImageParamsSchema },
  responses: { 204: { description: 'Image deleted' }, ...imageErrors },
});

export function createProductImageRouter(
  deps: CommerceGuardDeps & {
    readonly requestImageUpload: RequestImageUploadUseCase;
    readonly confirmProductImage: ConfirmProductImageUseCase;
    readonly reorderProductImages: ReorderProductImagesUseCase;
    readonly updateProductImage: UpdateProductImageUseCase;
    readonly deleteProductImage: DeleteProductImageUseCase;
  },
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });
  const guard = createCommerceGuard(router, deps);
  const update = PERMISSIONS.OFFICE_COMMERCE_PRODUCT_UPDATE;

  guard('POST', '/products/:productId/images/upload-url', update);
  guard('POST', '/products/:productId/images', update);
  // Also covers `/images/order`, so it is guarded once.
  guard('PATCH', '/products/:productId/images/:imageId', update);
  guard('DELETE', '/products/:productId/images/:imageId', update);

  router.openapi(uploadUrlRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { productId } = c.req.valid('param');
    const upload = c.req.valid('json');
    const result = await deps.requestImageUpload.execute({ decision, productId, upload });
    return c.json({ ...result, expiresAt: result.expiresAt.toISOString() }, 200);
  });

  router.openapi(confirmRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { productId } = c.req.valid('param');
    const image = c.req.valid('json');
    const view = await deps.confirmProductImage.execute({ decision, productId, image });
    return c.json(view, 201);
  });

  // Ahead of `/{imageId}`, which would otherwise take `order` as an id.
  router.openapi(reorderRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { productId } = c.req.valid('param');
    const { imageIds } = c.req.valid('json');
    const items = await deps.reorderProductImages.execute({ decision, productId, imageIds });
    return c.json({ items: [...items] }, 200);
  });

  router.openapi(updateRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { productId, imageId } = c.req.valid('param');
    const changes = c.req.valid('json');
    const input = { decision, productId, imageId, changes };
    return c.json(await deps.updateProductImage.execute(input), 200);
  });

  router.openapi(deleteRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { productId, imageId } = c.req.valid('param');
    await deps.deleteProductImage.execute({ decision, productId, imageId });
    return c.body(null, 204);
  });

  return router;
}
