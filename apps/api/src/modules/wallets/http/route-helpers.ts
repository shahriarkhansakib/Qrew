import { type OpenAPIHono, z } from '@hono/zod-openapi';
import { ApiErrorSchema, type OfficeModuleKey, UuidV7Schema } from '@qrew/contracts';
import { createMiddleware } from 'hono/factory';
import { ForbiddenError, InternalServerError } from '../../../shared/errors.js';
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
import type { Page, PageQuery } from '../domain/wallets.js';

export const PREFIX = '/api/v1/tenants/{tenantId}/offices/{officeId}';

export const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });
export const WalletParamsSchema = OfficeParamsSchema.extend({ walletId: UuidV7Schema });
export const RequisitionParamsSchema = OfficeParamsSchema.extend({ requisitionId: UuidV7Schema });
export const ExpenseParamsSchema = OfficeParamsSchema.extend({ expenseId: UuidV7Schema });
export const ReceiptParamsSchema = ExpenseParamsSchema.extend({ receiptId: UuidV7Schema });
export const CategoryParamsSchema = OfficeParamsSchema.extend({ categoryId: UuidV7Schema });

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

export function pageMeta({ page, pageSize }: PageQuery, totalItems: number) {
  return { page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) };
}

export function toPage<T, U>(page: Page<T>, query: PageQuery, map: (item: T) => U) {
  return { items: page.items.map(map), meta: pageMeta(query, page.totalItems) };
}

export interface WalletGuardDeps {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly officeModuleRepo: Pick<OfficeModuleRepositoryPort, 'isModuleEnabled'>;
}

/**
 * Returns `guard(method, path, permission)`: office-scope permission first, then the module
 * gate, so callers learn nothing about a module before they are authorized.
 */
export function createModuleGuard(
  router: OpenAPIHono<{ Variables: AuthzEnvVariables }>,
  deps: WalletGuardDeps,
  moduleKey: OfficeModuleKey,
) {
  const requireModule = createMiddleware<{ Variables: AuthzEnvVariables }>(async (c, next) => {
    const scope = c.get('authzDecision')?.scope;
    if (scope?.kind !== 'office') {
      throw new InternalServerError('requireModule needs an office-scope authorization first');
    }
    if (!(await deps.officeModuleRepo.isModuleEnabled(scope, moduleKey))) {
      throw new ForbiddenError(
        'MODULE_NOT_ENABLED',
        `The ${moduleKey} module is not enabled for this office`,
      );
    }
    await next();
  });

  return (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, permission: Permission) => {
    router.on(method, `/api/v1/tenants/:tenantId/offices/:officeId${path}`, async (c, next) => {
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
    });
  };
}
