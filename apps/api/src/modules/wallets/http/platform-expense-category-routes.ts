import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import {
  CreateExpenseCategoryRequestSchema,
  ExpenseCategoryDtoSchema,
  ExpenseCategoryListDtoSchema,
  UpdateExpenseCategoryRequestSchema,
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
import type { ExpenseCategoryActor } from '../application/decision.js';
import type {
  ArchiveExpenseCategoryUseCase,
  CreateExpenseCategoryUseCase,
  ListExpenseCategoriesUseCase,
  UpdateExpenseCategoryUseCase,
} from '../application/expenses.js';
import type { ExpenseCategoryRecord } from '../domain/expenses.js';
import { body, CategoryParamsSchema, errors, json, OfficeParamsSchema } from './route-helpers.js';

const BASE = '/api/v1/platform/tenants/{tenantId}/offices/{officeId}/expense-categories';
const HONO_BASE = '/api/v1/platform/tenants/:tenantId/offices/:officeId/expense-categories';

const tags = ['Platform Admin'];

const createCategoryRoute = createRoute({
  method: 'post',
  path: BASE,
  tags,
  summary: 'Create an expense category with its formula token (platform admin)',
  request: { params: OfficeParamsSchema, body: body(CreateExpenseCategoryRequestSchema) },
  responses: { 201: json(ExpenseCategoryDtoSchema, 'Category created'), ...errors },
});

const listCategoriesRoute = createRoute({
  method: 'get',
  path: BASE,
  tags,
  summary: 'List expense categories for an office (platform admin)',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(ExpenseCategoryListDtoSchema, 'Categories'), ...errors },
});

const updateCategoryRoute = createRoute({
  method: 'patch',
  path: `${BASE}/{categoryId}`,
  tags,
  summary: 'Rename a category or change its token (platform admin)',
  request: { params: CategoryParamsSchema, body: body(UpdateExpenseCategoryRequestSchema) },
  responses: { 200: json(ExpenseCategoryDtoSchema, 'Category updated'), ...errors },
});

const archiveCategoryRoute = createRoute({
  method: 'post',
  path: `${BASE}/{categoryId}/archive`,
  tags,
  summary: 'Archive an expense category (platform admin)',
  request: { params: CategoryParamsSchema },
  responses: { 200: json(ExpenseCategoryDtoSchema, 'Category archived'), ...errors },
});

function toCategoryDto(category: ExpenseCategoryRecord) {
  return { ...category, createdAt: category.createdAt.toISOString() };
}

function toPlatformActor(
  decision: AuthorizationDecision<{ readonly kind: 'platform' }>,
  tenantId: string,
  officeId: string,
): ExpenseCategoryActor {
  return {
    scopeType: 'platform',
    actorUserId: decision.actorUserId,
    actorMembershipId: null,
    scope: { tenantId: asTenantId(tenantId), officeId: asOfficeId(officeId) },
  };
}

export interface PlatformExpenseCategoryRouterDeps {
  readonly sessionResolver: Parameters<typeof createRequireAuthMiddleware>[0];
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly officeModuleRepo: Pick<OfficeModuleRepositoryPort, 'findOfficeModuleConfig'>;
  readonly createCategory: CreateExpenseCategoryUseCase;
  readonly listCategories: ListExpenseCategoriesUseCase;
  readonly updateCategory: UpdateExpenseCategoryUseCase;
  readonly archiveCategory: ArchiveExpenseCategoryUseCase;
}

export function createPlatformExpenseCategoryRouter(
  deps: PlatformExpenseCategoryRouterDeps,
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  const requireAuth = createRequireAuthMiddleware(deps.sessionResolver);
  const authorize = (permission: Permission) =>
    createAuthorizeMiddleware(deps.authorizationEngine, () => ({ kind: 'platform' }), permission);
  const requireGranted = createRequireGrantedModule(deps.officeModuleRepo)('expenses');

  const guard = (method: 'GET' | 'POST' | 'PATCH', path: string, permission: Permission) => {
    router.on(method, `${HONO_BASE}${path}`, requireAuth, authorize(permission), requireGranted);
  };

  guard('GET', '', PERMISSIONS.PLATFORM_OFFICE_MODULE_READ);
  guard('POST', '', PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE);
  guard('PATCH', '/:categoryId', PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE);
  guard('POST', '/:categoryId/archive', PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE);

  const actorOf = (c: { get(key: 'authzDecision'): unknown }, tenantId: string, officeId: string) =>
    toPlatformActor(
      c.get('authzDecision') as AuthorizationDecision<{ readonly kind: 'platform' }>,
      tenantId,
      officeId,
    );

  router.openapi(createCategoryRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    const category = await deps.createCategory.execute({
      decision: actorOf(c, tenantId, officeId),
      request: c.req.valid('json'),
    });
    return c.json(toCategoryDto(category), 201);
  });

  router.openapi(listCategoriesRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    const items = await deps.listCategories.execute({
      decision: actorOf(c, tenantId, officeId),
    });
    return c.json({ items: items.map(toCategoryDto) }, 200);
  });

  router.openapi(updateCategoryRoute, async (c) => {
    const { tenantId, officeId, categoryId } = c.req.valid('param');
    const category = await deps.updateCategory.execute({
      decision: actorOf(c, tenantId, officeId),
      categoryId,
      request: c.req.valid('json'),
    });
    return c.json(toCategoryDto(category), 200);
  });

  router.openapi(archiveCategoryRoute, async (c) => {
    const { tenantId, officeId, categoryId } = c.req.valid('param');
    const category = await deps.archiveCategory.execute({
      decision: actorOf(c, tenantId, officeId),
      categoryId,
    });
    return c.json(toCategoryDto(category), 200);
  });

  return router;
}
