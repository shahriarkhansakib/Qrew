import { type OpenAPIHono, z } from '@hono/zod-openapi';
import { ApiErrorSchema, type OfficeModuleKey, UuidV7Schema } from '@qrew/contracts';
import {
  type ActorSessionResolverPort,
  type AuthorizationEnginePort,
  type AuthzEnvVariables,
  asOfficeId,
  asTenantId,
  createAuthorizeActorMiddleware,
  type Permission,
} from '../../authz/index.js';
import type { OfficeModuleRepositoryPort } from '../../tenancy/index.js';
import { createRequireModule } from './require-module-middleware.js';

export const PREFIX = '/api/v1/tenants/{tenantId}/offices/{officeId}/commerce';

export const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });
export const VariantParamsSchema = OfficeParamsSchema.extend({ variantId: UuidV7Schema });

export const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { 'application/json': { schema } },
  description,
});

export const body = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { 'application/json': { schema } },
});

export const errors = {
  401: json(ApiErrorSchema, 'Unauthorized'),
  403: json(ApiErrorSchema, 'Forbidden'),
  404: json(ApiErrorSchema, 'Not found'),
  409: json(ApiErrorSchema, 'Conflict'),
  422: json(ApiErrorSchema, 'Validation error'),
};

export interface CommerceGuardDeps {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly officeModuleRepo: Pick<OfficeModuleRepositoryPort, 'isModuleEnabled'>;
}

/**
 * Returns `guard(method, path, permission)`: office-scope permission, then module gate
 * (`moduleKey`, defaulting to `'products'`). Malformed ids fall through to a 422.
 */
export function createCommerceGuard(
  router: OpenAPIHono<{ Variables: AuthzEnvVariables }>,
  deps: CommerceGuardDeps,
  moduleKey: OfficeModuleKey = 'products',
) {
  const requireModule = createRequireModule(deps.officeModuleRepo)(moduleKey);

  return (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, permission: Permission) => {
    router.on(
      method,
      `/api/v1/tenants/:tenantId/offices/:officeId/commerce${path}`,
      async (c, next) => {
        const parsed = OfficeParamsSchema.safeParse(c.req.param());
        if (!parsed.success) return next();
        const authorize = createAuthorizeActorMiddleware(
          deps.authorizationEngine,
          deps.actorSessionResolver,
          () =>
            ({
              kind: 'office',
              tenantId: asTenantId(parsed.data.tenantId),
              officeId: asOfficeId(parsed.data.officeId),
            }) as const,
          permission,
        );
        return authorize(c, async () => {
          await requireModule(c, next);
        });
      },
    );
  };
}
