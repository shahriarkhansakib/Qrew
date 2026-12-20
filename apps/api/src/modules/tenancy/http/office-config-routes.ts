import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  EffectiveOfficeLabelsDtoSchema,
  OfficeConfigSettingsDtoSchema,
  OfficeModuleConfigDtoSchema,
  OfficeModuleKeySchema,
  TenantInterfaceLabelsDtoSchema,
  UpdateOfficeConfigSettingsRequestSchema,
  UpdateOfficeModuleConfigRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import type { MiddlewareHandler } from 'hono';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import {
  type ActorSessionResolverPort,
  type AuthorizationEnginePort,
  type AuthzEnvVariables,
  asOfficeId,
  asTenantId,
  createAuthorizeActorMiddleware,
  createRequireActorForTenantMiddleware,
  PERMISSIONS,
} from '../../authz/index.js';
import type {
  GetEffectiveOfficeLabelsUseCase,
  GetOfficeModuleConfigUseCase,
  GetTenantInterfaceLabelsUseCase,
  UpdateOfficeModuleConfigUseCase,
} from '../application/module-config.js';
import type {
  GetOfficeConfigSettingsUseCase,
  OfficeConfigDecision,
  UpdateOfficeConfigSettingsUseCase,
} from '../application/office-config-settings.js';

const OfficeParamsSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
});

const OfficeModuleParamsSchema = OfficeParamsSchema.extend({
  moduleKey: OfficeModuleKeySchema,
});

const TenantParamsSchema = z.object({ tenantId: UuidV7Schema });

const getTenantInterfaceLabelsRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/labels',
  tags: ['Office Config'],
  summary: 'Read the tenant interface labels and structure words for a tenant member',
  request: { params: TenantParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: TenantInterfaceLabelsDtoSchema } },
      description: 'Tenant module labels over defaults and effective structure words',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
  },
});

const getOfficeConfigSettingsRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/config/settings',
  tags: ['Office Config'],
  summary: 'Read Office Configuration Center settings for an office',
  request: { params: OfficeParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: OfficeConfigSettingsDtoSchema } },
      description: 'Office config settings',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

const updateOfficeConfigSettingsRoute = createRoute({
  method: 'patch',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/config/settings',
  tags: ['Office Config'],
  summary: 'Update Office Configuration Center settings for an office',
  request: {
    params: OfficeParamsSchema,
    body: {
      content: { 'application/json': { schema: UpdateOfficeConfigSettingsRequestSchema } },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: OfficeConfigSettingsDtoSchema } },
      description: 'Updated office config settings',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
  },
});

const getOfficeModuleConfigRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/modules/{moduleKey}/config',
  tags: ['Office Config'],
  summary: 'Read module configuration for an office',
  request: { params: OfficeModuleParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: OfficeModuleConfigDtoSchema } },
      description: 'Module configuration',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
  },
});

const updateOfficeModuleConfigRoute = createRoute({
  method: 'put',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/modules/{moduleKey}/config',
  tags: ['Office Config'],
  summary: 'Replace module configuration for an office',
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
      description: 'Updated module configuration',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Version conflict',
    },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
  },
});

const getEffectiveOfficeLabelsRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/labels',
  tags: ['Office Config'],
  summary: 'Read effective module labels (office own labels over defaults) and structure words',
  request: { params: OfficeParamsSchema },
  responses: {
    200: {
      content: { 'application/json': { schema: EffectiveOfficeLabelsDtoSchema } },
      description: 'Effective module labels for the office',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export interface OfficeConfigRouterDeps {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly getOfficeConfigSettings: GetOfficeConfigSettingsUseCase;
  readonly updateOfficeConfigSettings: UpdateOfficeConfigSettingsUseCase;
  readonly getOfficeModuleConfig: GetOfficeModuleConfigUseCase;
  readonly updateOfficeModuleConfig: UpdateOfficeModuleConfigUseCase;
  readonly getEffectiveOfficeLabels: GetEffectiveOfficeLabelsUseCase;
  readonly getTenantInterfaceLabels: GetTenantInterfaceLabelsUseCase;
}

export function createOfficeConfigRouter(
  deps: OfficeConfigRouterDeps,
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  const guardOfficeSettings: MiddlewareHandler<{ Variables: AuthzEnvVariables }> = async (
    c,
    next,
  ) => {
    const parsed = OfficeParamsSchema.safeParse(c.req.param());
    if (!parsed.success) return next();
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () =>
        ({
          kind: 'office',
          tenantId: asTenantId(parsed.data.tenantId),
          officeId: asOfficeId(parsed.data.officeId),
        }) as const,
      PERMISSIONS.OFFICE_SETTINGS_UPDATE,
    )(c, next);
  };

  router.use('/api/v1/tenants/:tenantId/offices/:officeId/config/settings', guardOfficeSettings);
  router.use(
    '/api/v1/tenants/:tenantId/offices/:officeId/modules/:moduleKey/config',
    guardOfficeSettings,
  );
  router.use('/api/v1/tenants/:tenantId/offices/:officeId/labels', async (c, next) => {
    const parsed = OfficeParamsSchema.safeParse(c.req.param());
    if (!parsed.success) return next();
    return createRequireActorForTenantMiddleware(deps.actorSessionResolver, () =>
      asTenantId(parsed.data.tenantId),
    )(c, next);
  });

  router.use('/api/v1/tenants/:tenantId/labels', async (c, next) => {
    const parsed = TenantParamsSchema.safeParse(c.req.param());
    if (!parsed.success) return next();
    return createRequireActorForTenantMiddleware(deps.actorSessionResolver, () =>
      asTenantId(parsed.data.tenantId),
    )(c, next);
  });

  router.openapi(getOfficeConfigSettingsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeConfigDecision;
    return c.json(await deps.getOfficeConfigSettings.execute({ decision }), 200);
  });

  router.openapi(updateOfficeConfigSettingsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeConfigDecision;
    const body = c.req.valid('json');
    return c.json(
      await deps.updateOfficeConfigSettings.execute({
        decision,
        officeAdminRoleManagement: body.officeAdminRoleManagement,
      }),
      200,
    );
  });

  router.openapi(getOfficeModuleConfigRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeConfigDecision;
    const { moduleKey } = c.req.valid('param');
    return c.json(await deps.getOfficeModuleConfig.execute({ decision, moduleKey }), 200);
  });

  router.openapi(updateOfficeModuleConfigRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeConfigDecision;
    const { moduleKey } = c.req.valid('param');
    const body = c.req.valid('json');
    return c.json(
      await deps.updateOfficeModuleConfig.execute({
        decision,
        moduleKey,
        expectedVersion: body.expectedVersion,
        config: body.config,
      }),
      200,
    );
  });

  router.openapi(getEffectiveOfficeLabelsRoute, async (c) => {
    const actor = c.get('actor');
    const { tenantId, officeId } = c.req.valid('param');
    return c.json(
      await deps.getEffectiveOfficeLabels.execute({
        actor,
        tenantId: asTenantId(tenantId),
        officeId: asOfficeId(officeId),
      }),
      200,
    );
  });

  router.openapi(getTenantInterfaceLabelsRoute, async (c) => {
    const actor = c.get('actor');
    const { tenantId } = c.req.valid('param');
    return c.json(
      await deps.getTenantInterfaceLabels.execute({ actor, tenantId: asTenantId(tenantId) }),
      200,
    );
  });

  return router;
}
