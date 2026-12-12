import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  CancelOrderRequestSchema,
  CreateOrderRequestSchema,
  IdempotencyKeySchema,
  ListOrdersQuerySchema,
  OrderDetailDtoSchema,
  OrderListDtoSchema,
  UpdateOrderStatusRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { type AuthzEnvVariables, PERMISSIONS } from '../../authz/index.js';
import type { OfficeDecision } from '../application/office-modules.js';
import {
  type CancelOrderUseCase,
  type CreateOrderUseCase,
  type GetOrderUseCase,
  type ListOrdersUseCase,
  toOrderDetailDto,
  toOrderDto,
  type UpdateOrderStatusUseCase,
} from '../application/orders.js';
import {
  body,
  type CommerceGuardDeps,
  createCommerceGuard,
  errors,
  json,
  OfficeParamsSchema,
  PREFIX,
} from './commerce-route-helpers.js';

const OrderParamsSchema = OfficeParamsSchema.extend({ orderId: UuidV7Schema });
const IdempotencyHeadersSchema = z.object({ 'idempotency-key': IdempotencyKeySchema });

const listOrdersRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/orders`,
  tags: ['Orders'],
  summary: 'List, filter and search the orders of an office',
  request: { params: OfficeParamsSchema, query: ListOrdersQuerySchema },
  responses: { 200: json(OrderListDtoSchema, 'A page of orders, newest first'), ...errors },
});

const getOrderRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/orders/{orderId}`,
  tags: ['Orders'],
  summary: 'Read an order with its items',
  request: { params: OrderParamsSchema },
  responses: { 200: json(OrderDetailDtoSchema, 'Order'), ...errors },
});

const createOrderRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/orders`,
  tags: ['Orders'],
  summary: 'Create an order and take its stock',
  request: {
    params: OfficeParamsSchema,
    headers: IdempotencyHeadersSchema,
    body: body(CreateOrderRequestSchema),
  },
  responses: { 201: json(OrderDetailDtoSchema, 'Order created, or replayed'), ...errors },
});

const updateOrderStatusRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/orders/{orderId}/status`,
  tags: ['Orders'],
  summary: 'Move an order to its next status',
  request: { params: OrderParamsSchema, body: body(UpdateOrderStatusRequestSchema) },
  responses: { 200: json(OrderDetailDtoSchema, 'Order updated'), ...errors },
});

const cancelOrderRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/orders/{orderId}/cancel`,
  tags: ['Orders'],
  summary: 'Cancel an order and return its stock',
  request: { params: OrderParamsSchema, body: body(CancelOrderRequestSchema) },
  responses: { 200: json(OrderDetailDtoSchema, 'Order cancelled'), ...errors },
});

export function createOrderRouter(
  deps: CommerceGuardDeps & {
    readonly listOrders: ListOrdersUseCase;
    readonly getOrder: GetOrderUseCase;
    readonly createOrder: CreateOrderUseCase;
    readonly updateOrderStatus: UpdateOrderStatusUseCase;
    readonly cancelOrder: CancelOrderUseCase;
  },
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });
  const guard = createCommerceGuard(router, deps);

  guard('GET', '/orders', PERMISSIONS.OFFICE_COMMERCE_ORDER_READ);
  guard('GET', '/orders/:orderId', PERMISSIONS.OFFICE_COMMERCE_ORDER_READ);
  guard('POST', '/orders', PERMISSIONS.OFFICE_COMMERCE_ORDER_CREATE);
  guard('POST', '/orders/:orderId/status', PERMISSIONS.OFFICE_COMMERCE_ORDER_UPDATE);
  guard('POST', '/orders/:orderId/cancel', PERMISSIONS.OFFICE_COMMERCE_ORDER_CANCEL);

  router.openapi(listOrdersRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const query = c.req.valid('query');
    const { items, totalItems } = await deps.listOrders.execute({ decision, query });
    return c.json(
      {
        items: items.map(toOrderDto),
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

  router.openapi(getOrderRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { orderId } = c.req.valid('param');
    const detail = await deps.getOrder.execute({ decision, orderId });
    return c.json(toOrderDetailDto(detail), 200);
  });

  router.openapi(createOrderRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const idempotencyKey = c.req.valid('header')['idempotency-key'];
    const request = c.req.valid('json');
    const order = await deps.createOrder.execute({ decision, idempotencyKey, request });
    return c.json(order, 201);
  });

  router.openapi(updateOrderStatusRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { orderId } = c.req.valid('param');
    const { status } = c.req.valid('json');
    const detail = await deps.updateOrderStatus.execute({ decision, orderId, status });
    return c.json(toOrderDetailDto(detail), 200);
  });

  router.openapi(cancelOrderRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { orderId } = c.req.valid('param');
    const { reason } = c.req.valid('json');
    const detail = await deps.cancelOrder.execute({ decision, orderId, reason });
    return c.json(toOrderDetailDto(detail), 200);
  });

  return router;
}
