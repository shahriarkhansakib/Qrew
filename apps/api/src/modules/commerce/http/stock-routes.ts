import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import {
  AdjustStockRequestSchema,
  ListStockMovementsQuerySchema,
  LowStockListDtoSchema,
  PaginationQuerySchema,
  ReceiveStockRequestSchema,
  StockMovementDtoSchema,
  StockMovementListDtoSchema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { type AuthzEnvVariables, PERMISSIONS } from '../../authz/index.js';
import type { OfficeDecision } from '../application/office-modules.js';
import type {
  AdjustStockUseCase,
  ListLowStockUseCase,
  ListStockMovementsUseCase,
  ReceiveStockUseCase,
} from '../application/stock.js';
import type { PageQuery, StockMovementEntry } from '../domain/stock.js';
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
import { toVariantDto } from './product-routes.js';

const adjustStockRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/variants/{variantId}/stock/adjust`,
  tags: ['Stock'],
  summary: 'Correct the stock of a variant',
  request: { params: VariantParamsSchema, body: body(AdjustStockRequestSchema) },
  responses: { 201: json(StockMovementDtoSchema, 'Movement recorded'), ...errors },
});

const receiveStockRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/variants/{variantId}/stock/receive`,
  tags: ['Stock'],
  summary: 'Record inbound stock of a variant',
  request: { params: VariantParamsSchema, body: body(ReceiveStockRequestSchema) },
  responses: { 201: json(StockMovementDtoSchema, 'Movement recorded'), ...errors },
});

const listMovementsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/stock/movements`,
  tags: ['Stock'],
  summary: 'Read the stock history of an office, newest first',
  request: { params: OfficeParamsSchema, query: ListStockMovementsQuerySchema },
  responses: { 200: json(StockMovementListDtoSchema, 'A page of movements'), ...errors },
});

const listLowStockRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/stock/low`,
  tags: ['Stock'],
  summary: 'List variants at or below their low stock threshold',
  request: { params: OfficeParamsSchema, query: PaginationQuerySchema },
  responses: { 200: json(LowStockListDtoSchema, 'A page of variants'), ...errors },
});

function toMovementDto(movement: StockMovementEntry) {
  return { ...movement, createdAt: movement.createdAt.toISOString() };
}

function pageMeta({ page, pageSize }: PageQuery, totalItems: number) {
  return { page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) };
}

export function createStockRouter(
  deps: CommerceGuardDeps & {
    readonly adjustStock: AdjustStockUseCase;
    readonly receiveStock: ReceiveStockUseCase;
    readonly listStockMovements: ListStockMovementsUseCase;
    readonly listLowStock: ListLowStockUseCase;
  },
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });
  const guard = createCommerceGuard(router, deps);

  guard('POST', '/variants/:variantId/stock/adjust', PERMISSIONS.OFFICE_COMMERCE_STOCK_ADJUST);
  guard('POST', '/variants/:variantId/stock/receive', PERMISSIONS.OFFICE_COMMERCE_STOCK_RECEIVE);
  guard('GET', '/stock/movements', PERMISSIONS.OFFICE_COMMERCE_STOCK_READ_MOVEMENTS);
  guard('GET', '/stock/low', PERMISSIONS.OFFICE_COMMERCE_STOCK_READ);

  router.openapi(adjustStockRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { variantId } = c.req.valid('param');
    const adjustment = c.req.valid('json');
    const movement = await deps.adjustStock.execute({ decision, variantId, adjustment });
    return c.json(toMovementDto(movement), 201);
  });

  router.openapi(receiveStockRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { variantId } = c.req.valid('param');
    const receipt = c.req.valid('json');
    const movement = await deps.receiveStock.execute({ decision, variantId, receipt });
    return c.json(toMovementDto(movement), 201);
  });

  router.openapi(listMovementsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const query = c.req.valid('query');
    const { items, totalItems } = await deps.listStockMovements.execute({ decision, query });
    return c.json({ items: items.map(toMovementDto), meta: pageMeta(query, totalItems) }, 200);
  });

  router.openapi(listLowStockRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const query = c.req.valid('query');
    const { items, totalItems } = await deps.listLowStock.execute({ decision, query });
    return c.json(
      {
        items: items.map(({ productName, ...variant }) => ({
          ...toVariantDto(variant),
          productName,
        })),
        meta: pageMeta(query, totalItems),
      },
      200,
    );
  });

  return router;
}
