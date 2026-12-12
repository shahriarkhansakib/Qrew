import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { AccessSnapshotDtoSchema, ApiErrorSchema, SlugSchema } from '@qrew/contracts';
import { NotFoundError } from '../../../shared/errors.js';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { createRequireAuthMiddleware, type SessionResolverPort } from '../../authn/index.js';
import type { GetAccessSnapshotUseCase } from '../application/get-access-snapshot.js';
import type { ActorSessionResolverPort } from '../domain/policy.js';
import type { AuthzEnvVariables } from './guard-middleware.js';

const errorResponse = (description: string) => ({
  content: { 'application/json': { schema: ApiErrorSchema } },
  description,
});

const snapshotResponse = {
  content: { 'application/json': { schema: AccessSnapshotDtoSchema } },
  description: 'What the signed-in actor may do, per scope',
};

const getMyAccessRoute = createRoute({
  method: 'get',
  path: '/api/v1/me/access',
  tags: ['Authorization'],
  summary: 'Access snapshot of the signed-in universal user',
  responses: { 200: snapshotResponse, 401: errorResponse('Authentication required') },
});

const getTenantAccessRoute = createRoute({
  method: 'get',
  path: '/api/v1/t/{tenantSlug}/me/access',
  tags: ['Tenant Portal'],
  summary: 'Access snapshot of the signed-in actor inside one tenant',
  request: { params: z.object({ tenantSlug: SlugSchema }) },
  responses: {
    200: snapshotResponse,
    401: errorResponse('Authentication required'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Not found'),
    422: errorResponse('Malformed tenant slug'),
  },
});

export function createAccessSnapshotRouter(deps: {
  readonly sessionResolver: SessionResolverPort;
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly getAccessSnapshot: GetAccessSnapshotUseCase;
}): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  router.use('/api/v1/me/access', createRequireAuthMiddleware(deps.sessionResolver));

  router.openapi(getMyAccessRoute, async (c) => {
    const snapshot = await deps.getAccessSnapshot.forUniversalUser(c.get('identity'));
    c.header('Cache-Control', 'no-store');
    return c.json(snapshot, 200);
  });

  router.openapi(getTenantAccessRoute, async (c) => {
    const { tenantSlug } = c.req.valid('param');
    const tenantId = await deps.getAccessSnapshot.findTenantId(tenantSlug);
    if (!tenantId) {
      // Anonymous callers get 401, so they cannot probe which slugs exist here.
      await deps.actorSessionResolver.requireAnyActor(c.req.raw.headers);
      throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant not found');
    }
    const actor = await deps.actorSessionResolver.requireActorForTenant(
      c.req.raw.headers,
      tenantId,
    );
    const snapshot = await deps.getAccessSnapshot.forTenant(actor, tenantId);
    c.header('Cache-Control', 'no-store');
    return c.json(snapshot, 200);
  });

  return router;
}
