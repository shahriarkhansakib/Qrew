import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { CommerceAnalyticsDtoSchema, CommerceAnalyticsQuerySchema } from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { type AuthzEnvVariables, PERMISSIONS } from '../../authz/index.js';
import type { GetCommerceAnalyticsUseCase } from '../application/analytics.js';
import type { OfficeDecision } from '../application/office-modules.js';
import {
  type CommerceGuardDeps,
  createCommerceGuard,
  errors,
  json,
  OfficeParamsSchema,
  PREFIX,
} from './commerce-route-helpers.js';

const getAnalyticsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/analytics`,
  tags: ['Analytics'],
  summary: 'Read daily revenue, order counts, top variants and low-stock summary for an office',
  request: { params: OfficeParamsSchema, query: CommerceAnalyticsQuerySchema },
  responses: { 200: json(CommerceAnalyticsDtoSchema, 'Commerce analytics summary'), ...errors },
});

export function createAnalyticsRouter(
  deps: CommerceGuardDeps & {
    readonly getCommerceAnalytics: GetCommerceAnalyticsUseCase;
  },
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });
  const guard = createCommerceGuard(router, deps);

  guard('GET', '/analytics', PERMISSIONS.OFFICE_COMMERCE_ORDER_READ);

  router.openapi(getAnalyticsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    await deps.authorizationEngine.authorize({
      actor: c.get('actor'),
      scope: decision.scope,
      permission: PERMISSIONS.OFFICE_COMMERCE_STOCK_READ,
    });
    const query = c.req.valid('query');
    const analytics = await deps.getCommerceAnalytics.execute({ decision, query });
    return c.json(analytics, 200);
  });

  return router;
}
