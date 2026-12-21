import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { CommerceOfficeSettingsDtoSchema } from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import {
  type ActorSessionResolverPort,
  type AuthzEnvVariables,
  asOfficeId,
  asTenantId,
  createRequireActorForTenantMiddleware,
} from '../../authz/index.js';
import type { GetOfficeSettingsUseCase } from '../application/office-settings.js';
import { errors, json, OfficeParamsSchema, PREFIX } from './commerce-route-helpers.js';

const getOfficeSettingsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/settings`,
  tags: ['Commerce settings'],
  summary: 'Read the currency and decimal places of an office',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(CommerceOfficeSettingsDtoSchema, 'Office currency settings'), ...errors },
});

export function createSettingsRouter(deps: {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly getOfficeSettings: GetOfficeSettingsUseCase;
}): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  router.use('/api/v1/tenants/:tenantId/offices/:officeId/commerce/settings', async (c, next) => {
    const parsed = OfficeParamsSchema.safeParse(c.req.param());
    if (!parsed.success) return next();
    return createRequireActorForTenantMiddleware(deps.actorSessionResolver, () =>
      asTenantId(parsed.data.tenantId),
    )(c, next);
  });

  router.openapi(getOfficeSettingsRoute, async (c) => {
    const actor = c.get('actor');
    const { tenantId, officeId } = c.req.valid('param');
    return c.json(
      await deps.getOfficeSettings.execute({
        actor,
        tenantId: asTenantId(tenantId),
        officeId: asOfficeId(officeId),
      }),
      200,
    );
  });

  return router;
}
