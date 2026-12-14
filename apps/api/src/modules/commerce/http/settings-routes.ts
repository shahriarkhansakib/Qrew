import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { CommerceOfficeSettingsDtoSchema } from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { type AuthzEnvVariables, PERMISSIONS } from '../../authz/index.js';
import type { OfficeDecision } from '../application/office-modules.js';
import type { GetOfficeSettingsUseCase } from '../application/office-settings.js';
import {
  type CommerceGuardDeps,
  createCommerceGuard,
  errors,
  json,
  OfficeParamsSchema,
  PREFIX,
} from './commerce-route-helpers.js';

const getOfficeSettingsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/settings`,
  tags: ['Commerce settings'],
  summary: 'Read the commerce settings of an office',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(CommerceOfficeSettingsDtoSchema, 'Office commerce settings'), ...errors },
});

export function createSettingsRouter(
  deps: CommerceGuardDeps & { readonly getOfficeSettings: GetOfficeSettingsUseCase },
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  // All system and onboarding-template office roles hold this; a custom role may not.
  createCommerceGuard(router, deps)('GET', '/settings', PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ);

  router.openapi(getOfficeSettingsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    return c.json(await deps.getOfficeSettings.execute({ decision }), 200);
  });

  return router;
}
