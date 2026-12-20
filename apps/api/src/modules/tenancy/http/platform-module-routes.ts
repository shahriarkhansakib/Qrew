import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  OfficeModuleConfigDtoSchema,
  OfficeModuleKeySchema,
  PlatformOfficeModulesDtoSchema,
  PlatformTenantModulesDtoSchema,
  TenantLabelsDtoSchema,
  UpdateOfficeModuleConfigRequestSchema,
  UpdatePlatformOfficeModulesRequestSchema,
  UpdatePlatformTenantModulesRequestSchema,
  UpdateTenantLabelsRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { createRequireAuthMiddleware } from '../../authn/index.js';
import {
  type AuthorizationEnginePort,
  type AuthzEnvVariables,
  asOfficeId,
  asTenantId,
  createAuthorizeMiddleware,
  PERMISSIONS,
} from '../../authz/index.js';
import type {
  GetPlatformOfficeModuleConfigUseCase,
  GetTenantLabelsUseCase,
  UpdatePlatformOfficeModuleConfigUseCase,
  UpdateTenantLabelsUseCase,
} from '../application/module-config.js';
import type {
  GetPlatformOfficeModulesUseCase,
  GetPlatformTenantModulesUseCase,
  PlatformDecision,
  UpdatePlatformOfficeModulesUseCase,
  UpdatePlatformTenantModulesUseCase,
} from '../application/platform-modules.js';

const TenantParamsSchema = z.object({
  tenantId: UuidV7Schema,
});

const OfficeParamsSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
});

const OfficeModuleParamsSchema = OfficeParamsSchema.extend({
  moduleKey: OfficeModuleKeySchema,
});

const errorResponses = {
  401: {
    content: { 'application/json': { schema: ApiErrorSchema } },
    description: 'Unauthenticated',
  },
  403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
  404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
  422: {
    content: { 'application/json': { schema: ApiErrorSchema } },
    description: 'Validation error',
  },
};

const getPlatformTenantModulesRoute = createRoute({
  method: 'get',
  path: '/api/v1/platform/tenants/{tenantId}/modules',
  tags: ['Platform Admin'],
  summary: 'Read module grants and toggle setting for a tenant',
  request: { params: TenantParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: PlatformTenantModulesDtoSchema } },
      description: 'Tenant module configuration',
    },
    ...errorResponses,
  },
});

const updatePlatformTenantModulesRoute = createRoute({
  method: 'put',
  path: '/api/v1/platform/tenants/{tenantId}/modules',
  tags: ['Platform Admin'],
  summary: 'Replace the full module grant set and/or toggle setting for a tenant',
  request: {
    params: TenantParamsSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: UpdatePlatformTenantModulesRequestSchema } },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: PlatformTenantModulesDtoSchema } },
      description: 'Updated tenant module configuration',
    },
    ...errorResponses,
  },
});

const getPlatformOfficeModulesRoute = createRoute({
  method: 'get',
  path: '/api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules',
  tags: ['Platform Admin'],
  summary: 'Read module grants and enabled state for an office',
  request: { params: OfficeParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: PlatformOfficeModulesDtoSchema } },
      description: 'Office module configuration',
    },
    ...errorResponses,
  },
});

const updatePlatformOfficeModulesRoute = createRoute({
  method: 'put',
  path: '/api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules',
  tags: ['Platform Admin'],
  summary: 'Replace the full module grant (and optional enabled) set for an office',
  request: {
    params: OfficeParamsSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: UpdatePlatformOfficeModulesRequestSchema } },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: PlatformOfficeModulesDtoSchema } },
      description: 'Updated office module configuration',
    },
    ...errorResponses,
  },
});

const getPlatformOfficeModuleConfigRoute = createRoute({
  method: 'get',
  path: '/api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules/{moduleKey}/config',
  tags: ['Platform Admin'],
  summary: 'Read module configuration for an office (platform admin)',
  request: { params: OfficeModuleParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: OfficeModuleConfigDtoSchema } },
      description: 'Office module configuration',
    },
    ...errorResponses,
  },
});

const updatePlatformOfficeModuleConfigRoute = createRoute({
  method: 'put',
  path: '/api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules/{moduleKey}/config',
  tags: ['Platform Admin'],
  summary: 'Replace module configuration for an office (platform admin)',
  request: {
    params: OfficeModuleParamsSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: UpdateOfficeModuleConfigRequestSchema } },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: OfficeModuleConfigDtoSchema } },
      description: 'Updated office module configuration',
    },
    ...errorResponses,
  },
});

const getPlatformTenantLabelsRoute = createRoute({
  method: 'get',
  path: '/api/v1/platform/tenants/{tenantId}/labels',
  tags: ['Platform Admin'],
  summary: 'Read tenant-level module label overrides',
  request: { params: TenantParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: TenantLabelsDtoSchema } },
      description: 'Tenant label overrides',
    },
    ...errorResponses,
  },
});

const updatePlatformTenantLabelsRoute = createRoute({
  method: 'put',
  path: '/api/v1/platform/tenants/{tenantId}/labels',
  tags: ['Platform Admin'],
  summary: 'Replace tenant-level module label overrides and structure words',
  request: {
    params: TenantParamsSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: UpdateTenantLabelsRequestSchema } },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: TenantLabelsDtoSchema } },
      description: 'Updated tenant label overrides',
    },
    ...errorResponses,
  },
});

export interface PlatformModuleRouterDeps {
  readonly sessionResolver: Parameters<typeof createRequireAuthMiddleware>[0];
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly getTenantModules: GetPlatformTenantModulesUseCase;
  readonly updateTenantModules: UpdatePlatformTenantModulesUseCase;
  readonly getOfficeModules: GetPlatformOfficeModulesUseCase;
  readonly updateOfficeModules: UpdatePlatformOfficeModulesUseCase;
  readonly getOfficeModuleConfig: GetPlatformOfficeModuleConfigUseCase;
  readonly updateOfficeModuleConfig: UpdatePlatformOfficeModuleConfigUseCase;
  readonly getTenantLabels: GetTenantLabelsUseCase;
  readonly updateTenantLabels: UpdateTenantLabelsUseCase;
}

export function createPlatformModuleRouter(deps: PlatformModuleRouterDeps) {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  const requireAuth = createRequireAuthMiddleware(deps.sessionResolver);
  const authorize = (permission: (typeof PERMISSIONS)[keyof typeof PERMISSIONS]) =>
    createAuthorizeMiddleware(deps.authorizationEngine, () => ({ kind: 'platform' }), permission);

  router.use('/api/v1/platform/tenants/:tenantId/modules', requireAuth, async (c, next) => {
    const permission =
      c.req.method === 'GET'
        ? PERMISSIONS.PLATFORM_TENANT_MODULE_READ
        : PERMISSIONS.PLATFORM_TENANT_MODULE_UPDATE;
    return authorize(permission)(c, next);
  });

  router.use(
    '/api/v1/platform/tenants/:tenantId/offices/:officeId/modules',
    requireAuth,
    async (c, next) => {
      const permission =
        c.req.method === 'GET'
          ? PERMISSIONS.PLATFORM_OFFICE_MODULE_READ
          : PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE;
      return authorize(permission)(c, next);
    },
  );

  router.use(
    '/api/v1/platform/tenants/:tenantId/offices/:officeId/modules/:moduleKey/config',
    requireAuth,
    async (c, next) => {
      const permission =
        c.req.method === 'GET'
          ? PERMISSIONS.PLATFORM_OFFICE_MODULE_READ
          : PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE;
      return authorize(permission)(c, next);
    },
  );

  router.use('/api/v1/platform/tenants/:tenantId/labels', requireAuth, async (c, next) => {
    const permission =
      c.req.method === 'GET'
        ? PERMISSIONS.PLATFORM_TENANT_MODULE_READ
        : PERMISSIONS.PLATFORM_TENANT_MODULE_UPDATE;
    return authorize(permission)(c, next);
  });

  router.openapi(getPlatformTenantModulesRoute, async (c) => {
    const { tenantId } = c.req.valid('param');
    const result = await deps.getTenantModules.execute({ tenantId: asTenantId(tenantId) });
    return c.json(result, 200);
  });

  router.openapi(updatePlatformTenantModulesRoute, async (c) => {
    const decision = c.get('authzDecision') as PlatformDecision;
    const { tenantId } = c.req.valid('param');
    const changes = c.req.valid('json');
    const result = await deps.updateTenantModules.execute({
      decision,
      tenantId: asTenantId(tenantId),
      changes,
    });
    return c.json(result, 200);
  });

  router.openapi(getPlatformOfficeModulesRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    const result = await deps.getOfficeModules.execute({
      tenantId: asTenantId(tenantId),
      officeId: asOfficeId(officeId),
    });
    return c.json(result, 200);
  });

  router.openapi(updatePlatformOfficeModulesRoute, async (c) => {
    const decision = c.get('authzDecision') as PlatformDecision;
    const { tenantId, officeId } = c.req.valid('param');
    const changes = c.req.valid('json');
    const result = await deps.updateOfficeModules.execute({
      decision,
      tenantId: asTenantId(tenantId),
      officeId: asOfficeId(officeId),
      changes,
    });
    return c.json(result, 200);
  });

  router.openapi(getPlatformOfficeModuleConfigRoute, async (c) => {
    const { tenantId, officeId, moduleKey } = c.req.valid('param');
    const result = await deps.getOfficeModuleConfig.execute({
      tenantId: asTenantId(tenantId),
      officeId: asOfficeId(officeId),
      moduleKey,
    });
    return c.json(result, 200);
  });

  router.openapi(updatePlatformOfficeModuleConfigRoute, async (c) => {
    const decision = c.get('authzDecision') as PlatformDecision;
    const { tenantId, officeId, moduleKey } = c.req.valid('param');
    const body = c.req.valid('json');
    const result = await deps.updateOfficeModuleConfig.execute({
      decision,
      tenantId: asTenantId(tenantId),
      officeId: asOfficeId(officeId),
      moduleKey,
      expectedVersion: body.expectedVersion,
      config: body.config,
    });
    return c.json(result, 200);
  });

  router.openapi(getPlatformTenantLabelsRoute, async (c) => {
    const { tenantId } = c.req.valid('param');
    const result = await deps.getTenantLabels.execute({ tenantId: asTenantId(tenantId) });
    return c.json(result, 200);
  });

  router.openapi(updatePlatformTenantLabelsRoute, async (c) => {
    const decision = c.get('authzDecision') as PlatformDecision;
    const { tenantId } = c.req.valid('param');
    const body = c.req.valid('json');
    const result = await deps.updateTenantLabels.execute({
      decision,
      tenantId: asTenantId(tenantId),
      expectedVersion: body.expectedVersion,
      labels: body.labels,
      terms: body.terms,
    });
    return c.json(result, 200);
  });

  return router;
}
