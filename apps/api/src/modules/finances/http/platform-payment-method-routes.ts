import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  CreatePaymentMethodRequestSchema,
  PaymentMethodDtoSchema,
  PaymentMethodListDtoSchema,
  RenamePaymentMethodRequestSchema,
  ReorderPaymentMethodsRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { createRequireAuthMiddleware } from '../../authn/index.js';
import {
  type AuthorizationDecision,
  type AuthorizationEnginePort,
  type AuthzEnvVariables,
  asOfficeId,
  asTenantId,
  createAuthorizeMiddleware,
  PERMISSIONS,
  type Permission,
} from '../../authz/index.js';
import { createRequireGrantedModule } from '../../commerce/index.js';
import type { OfficeModuleRepositoryPort } from '../../tenancy/index.js';
import type { PaymentMethodActor } from '../application/decision.js';
import type {
  ArchivePaymentMethodUseCase,
  CreatePaymentMethodUseCase,
  ListPaymentMethodsUseCase,
  RenamePaymentMethodUseCase,
  ReorderPaymentMethodsUseCase,
} from '../application/payment-methods.js';

const BASE = '/api/v1/platform/tenants/{tenantId}/offices/{officeId}/finances/payment-methods';
const HONO_BASE = '/api/v1/platform/tenants/:tenantId/offices/:officeId/finances/payment-methods';

const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });
const MethodParamsSchema = OfficeParamsSchema.extend({ methodId: UuidV7Schema });

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { 'application/json': { schema } },
  description,
});

const body = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { 'application/json': { schema } },
});

const errors = {
  401: json(ApiErrorSchema, 'Unauthorized'),
  403: json(ApiErrorSchema, 'Forbidden'),
  404: json(ApiErrorSchema, 'Not found'),
  409: json(ApiErrorSchema, 'Conflict'),
  422: json(ApiErrorSchema, 'Validation error'),
};

const tags = ['Platform Admin'];

const listMethodsRoute = createRoute({
  method: 'get',
  path: BASE,
  tags,
  summary: 'List payment methods for an office (platform admin)',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(PaymentMethodListDtoSchema, 'Payment methods'), ...errors },
});

const createMethodRoute = createRoute({
  method: 'post',
  path: BASE,
  tags,
  summary: 'Add a payment method for an office (platform admin)',
  request: { params: OfficeParamsSchema, body: body(CreatePaymentMethodRequestSchema) },
  responses: { 201: json(PaymentMethodDtoSchema, 'Method added'), ...errors },
});

const reorderMethodsRoute = createRoute({
  method: 'post',
  path: `${BASE}/reorder`,
  tags,
  summary: 'Set the order of payment methods for an office (platform admin)',
  request: { params: OfficeParamsSchema, body: body(ReorderPaymentMethodsRequestSchema) },
  responses: { 200: json(PaymentMethodListDtoSchema, 'Payment methods in order'), ...errors },
});

const renameMethodRoute = createRoute({
  method: 'patch',
  path: `${BASE}/{methodId}`,
  tags,
  summary: 'Rename a payment method for an office (platform admin)',
  request: { params: MethodParamsSchema, body: body(RenamePaymentMethodRequestSchema) },
  responses: { 200: json(PaymentMethodDtoSchema, 'Method renamed'), ...errors },
});

const archiveMethodRoute = createRoute({
  method: 'post',
  path: `${BASE}/{methodId}/archive`,
  tags,
  summary: 'Archive a payment method for an office (platform admin)',
  request: { params: MethodParamsSchema },
  responses: { 200: json(PaymentMethodDtoSchema, 'Method archived'), ...errors },
});

function toPlatformActor(
  decision: AuthorizationDecision<{ readonly kind: 'platform' }>,
  tenantId: string,
  officeId: string,
): PaymentMethodActor {
  return {
    scopeType: 'platform',
    actorUserId: decision.actorUserId,
    actorMembershipId: null,
    scope: { tenantId: asTenantId(tenantId), officeId: asOfficeId(officeId) },
  };
}

export interface PlatformPaymentMethodRouterDeps {
  readonly sessionResolver: Parameters<typeof createRequireAuthMiddleware>[0];
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly officeModuleRepo: Pick<OfficeModuleRepositoryPort, 'findOfficeModuleConfig'>;
  readonly listPaymentMethods: ListPaymentMethodsUseCase;
  readonly createPaymentMethod: CreatePaymentMethodUseCase;
  readonly renamePaymentMethod: RenamePaymentMethodUseCase;
  readonly archivePaymentMethod: ArchivePaymentMethodUseCase;
  readonly reorderPaymentMethods: ReorderPaymentMethodsUseCase;
}

export function createPlatformPaymentMethodRouter(
  deps: PlatformPaymentMethodRouterDeps,
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  const requireAuth = createRequireAuthMiddleware(deps.sessionResolver);
  const authorize = (permission: Permission) =>
    createAuthorizeMiddleware(deps.authorizationEngine, () => ({ kind: 'platform' }), permission);
  const requireGranted = createRequireGrantedModule(deps.officeModuleRepo)('finances');

  const guard = (method: 'GET' | 'POST' | 'PATCH', path: string, permission: Permission) => {
    router.on(method, `${HONO_BASE}${path}`, requireAuth, authorize(permission), requireGranted);
  };

  guard('GET', '', PERMISSIONS.PLATFORM_OFFICE_MODULE_READ);
  guard('POST', '', PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE);
  guard('POST', '/reorder', PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE);
  guard('PATCH', '/:methodId', PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE);
  guard('POST', '/:methodId/archive', PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE);

  const actorOf = (c: { get(key: 'authzDecision'): unknown }, tenantId: string, officeId: string) =>
    toPlatformActor(
      c.get('authzDecision') as AuthorizationDecision<{ readonly kind: 'platform' }>,
      tenantId,
      officeId,
    );

  router.openapi(listMethodsRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    const items = await deps.listPaymentMethods.execute({
      decision: actorOf(c, tenantId, officeId),
    });
    return c.json({ items: [...items] }, 200);
  });

  router.openapi(createMethodRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    const method = await deps.createPaymentMethod.execute({
      decision: actorOf(c, tenantId, officeId),
      method: c.req.valid('json'),
    });
    return c.json(method, 201);
  });

  router.openapi(reorderMethodsRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    const items = await deps.reorderPaymentMethods.execute({
      decision: actorOf(c, tenantId, officeId),
      order: c.req.valid('json'),
    });
    return c.json({ items: [...items] }, 200);
  });

  router.openapi(renameMethodRoute, async (c) => {
    const { tenantId, officeId, methodId } = c.req.valid('param');
    const method = await deps.renamePaymentMethod.execute({
      decision: actorOf(c, tenantId, officeId),
      methodId,
      rename: c.req.valid('json'),
    });
    return c.json(method, 200);
  });

  router.openapi(archiveMethodRoute, async (c) => {
    const { tenantId, officeId, methodId } = c.req.valid('param');
    const method = await deps.archivePaymentMethod.execute({
      decision: actorOf(c, tenantId, officeId),
      methodId,
    });
    return c.json(method, 200);
  });

  return router;
}
