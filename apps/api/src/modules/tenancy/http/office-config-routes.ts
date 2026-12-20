import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  OfficeConfigSettingsDtoSchema,
  UpdateOfficeConfigSettingsRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import {
  type ActorSessionResolverPort,
  type AuthorizationEnginePort,
  type AuthzEnvVariables,
  asOfficeId,
  asTenantId,
  createAuthorizeActorMiddleware,
  PERMISSIONS,
} from '../../authz/index.js';
import type {
  GetOfficeConfigSettingsUseCase,
  OfficeConfigDecision,
  UpdateOfficeConfigSettingsUseCase,
} from '../application/office-config-settings.js';

const OfficeParamsSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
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

export interface OfficeConfigRouterDeps {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly getOfficeConfigSettings: GetOfficeConfigSettingsUseCase;
  readonly updateOfficeConfigSettings: UpdateOfficeConfigSettingsUseCase;
}

export function createOfficeConfigRouter(
  deps: OfficeConfigRouterDeps,
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  router.use('/api/v1/tenants/:tenantId/offices/:officeId/config/settings', async (c, next) => {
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

  return router;
}
