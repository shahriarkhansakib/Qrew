import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  CommerceOfficeSettingsDtoSchema,
  UpdateOfficeCurrencyRequestSchema,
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
} from '../../authz/index.js';
import type {
  GetPlatformOfficeCurrencyUseCase,
  UpdateOfficeCurrencyUseCase,
} from '../application/office-settings.js';

const BASE = '/api/v1/platform/tenants/{tenantId}/offices/{officeId}/currency';

const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { 'application/json': { schema } },
  description,
});

const errors = {
  401: json(ApiErrorSchema, 'Unauthorized'),
  403: json(ApiErrorSchema, 'Forbidden'),
  404: json(ApiErrorSchema, 'Not found'),
  409: json(ApiErrorSchema, 'Conflict'),
  422: json(ApiErrorSchema, 'Validation error'),
};

const getPlatformOfficeCurrencyRoute = createRoute({
  method: 'get',
  path: BASE,
  tags: ['Platform Admin'],
  summary: 'Read the currency and decimal places of an office (platform admin)',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(CommerceOfficeSettingsDtoSchema, 'Office currency settings'), ...errors },
});

const updatePlatformOfficeCurrencyRoute = createRoute({
  method: 'put',
  path: BASE,
  tags: ['Platform Admin'],
  summary: 'Relabel the currency of an office without converting amounts (platform admin)',
  request: {
    params: OfficeParamsSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: UpdateOfficeCurrencyRequestSchema } },
    },
  },
  responses: {
    200: json(CommerceOfficeSettingsDtoSchema, 'Updated office currency settings'),
    ...errors,
  },
});

export function createPlatformSettingsRouter(deps: {
  readonly sessionResolver: Parameters<typeof createRequireAuthMiddleware>[0];
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly getPlatformOfficeCurrency: GetPlatformOfficeCurrencyUseCase;
  readonly updateOfficeCurrency: UpdateOfficeCurrencyUseCase;
}): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  const requireAuth = createRequireAuthMiddleware(deps.sessionResolver);
  const authorize = (permission: (typeof PERMISSIONS)[keyof typeof PERMISSIONS]) =>
    createAuthorizeMiddleware(deps.authorizationEngine, () => ({ kind: 'platform' }), permission);

  router.use(
    '/api/v1/platform/tenants/:tenantId/offices/:officeId/currency',
    requireAuth,
    async (c, next) => {
      const permission =
        c.req.method === 'GET'
          ? PERMISSIONS.PLATFORM_OFFICE_MODULE_READ
          : PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE;
      return authorize(permission)(c, next);
    },
  );

  router.openapi(getPlatformOfficeCurrencyRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    return c.json(
      await deps.getPlatformOfficeCurrency.execute({
        tenantId: asTenantId(tenantId),
        officeId: asOfficeId(officeId),
      }),
      200,
    );
  });

  router.openapi(updatePlatformOfficeCurrencyRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'platform';
    }>;
    const { tenantId, officeId } = c.req.valid('param');
    const { currency } = c.req.valid('json');
    return c.json(
      await deps.updateOfficeCurrency.execute({
        actor: {
          scopeType: 'platform',
          actorUserId: decision.actorUserId,
          actorMembershipId: null,
          scope: { tenantId: asTenantId(tenantId), officeId: asOfficeId(officeId) },
        },
        currency,
      }),
      200,
    );
  });

  return router;
}
