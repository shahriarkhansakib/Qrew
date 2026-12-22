import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  CreateOfficeCustomRoleRequestSchema,
  PermissionCatalogItemDtoSchema,
  RoleDtoSchema,
  UpdateCustomRoleRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import type { MiddlewareHandler } from 'hono';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { createRequireAuthMiddleware } from '../../authn/index.js';
import type { CreateCustomRoleUseCase } from '../application/create-custom-role.js';
import type { DeleteCustomRoleUseCase } from '../application/delete-custom-role.js';
import type { ListOfficeRolesUseCase } from '../application/list-office-roles.js';
import type { ListPermissionsUseCase } from '../application/list-permissions.js';
import type { PlatformRoleActor } from '../application/role-actor.js';
import type { UpdateCustomRoleUseCase } from '../application/update-custom-role.js';
import {
  type AuthorizationDecision,
  type AuthorizationEnginePort,
  asOfficeId,
  asTenantId,
  PERMISSIONS,
  type Permission,
} from '../domain/policy.js';
import { type AuthzEnvVariables, createAuthorizeMiddleware } from './guard-middleware.js';
import { toRoleDto } from './role-routes.js';

const BASE = '/api/v1/platform/tenants/{tenantId}/offices/{officeId}/roles';
const HONO_BASE = '/api/v1/platform/tenants/:tenantId/offices/:officeId/roles';

const tags = ['Platform Admin'];

const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });
const RoleParamsSchema = OfficeParamsSchema.extend({ roleId: UuidV7Schema });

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

const listPermissionsRoute = createRoute({
  method: 'get',
  path: `${BASE}/permissions`,
  tags,
  summary: 'List the permissions an office role may hold (platform admin)',
  request: { params: OfficeParamsSchema },
  responses: {
    200: json(z.array(PermissionCatalogItemDtoSchema), 'Permissions'),
    ...errors,
  },
});

const listRolesRoute = createRoute({
  method: 'get',
  path: BASE,
  tags,
  summary: 'List the roles available within an office (platform admin)',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(z.array(RoleDtoSchema), 'Office roles'), ...errors },
});

const createRoleRoute = createRoute({
  method: 'post',
  path: BASE,
  tags,
  summary: 'Create a custom office role (platform admin)',
  request: {
    params: OfficeParamsSchema,
    body: {
      content: { 'application/json': { schema: CreateOfficeCustomRoleRequestSchema } },
    },
  },
  responses: { 201: json(RoleDtoSchema, 'Role created'), ...errors },
});

const updateRoleRoute = createRoute({
  method: 'patch',
  path: `${BASE}/{roleId}`,
  tags,
  summary: 'Rename a custom office role or change its permissions (platform admin)',
  request: {
    params: RoleParamsSchema,
    body: { content: { 'application/json': { schema: UpdateCustomRoleRequestSchema } } },
  },
  responses: { 200: json(RoleDtoSchema, 'Role updated'), ...errors },
});

const deleteRoleRoute = createRoute({
  method: 'delete',
  path: `${BASE}/{roleId}`,
  tags,
  summary: 'Delete an unused custom office role (platform admin)',
  request: { params: RoleParamsSchema },
  responses: {
    200: json(z.object({ deleted: z.literal(true) }), 'Role deleted'),
    ...errors,
  },
});

/**
 * Role setup for one office, done by the platform team (ADR-0011 section 5). It only manages
 * roles: assigning them, and naming an owner, stays with the customer.
 */
export function createPlatformOfficeRoleRouter(deps: {
  readonly sessionResolver: Parameters<typeof createRequireAuthMiddleware>[0];
  readonly authorizationEngine: AuthorizationEnginePort;
  /** Injected: the module check lives in `commerce`, which already depends on this module. */
  readonly requireRolesGranted: MiddlewareHandler<{ Variables: AuthzEnvVariables }>;
  readonly listPermissions: ListPermissionsUseCase;
  readonly listOfficeRoles: ListOfficeRolesUseCase;
  readonly createCustomRole: CreateCustomRoleUseCase;
  readonly updateCustomRole: UpdateCustomRoleUseCase;
  readonly deleteCustomRole: DeleteCustomRoleUseCase;
}): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  const requireAuth = createRequireAuthMiddleware(deps.sessionResolver);
  const guard = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    permission: Permission,
  ) => {
    router.on(
      method,
      `${HONO_BASE}${path}`,
      requireAuth,
      createAuthorizeMiddleware(deps.authorizationEngine, () => ({ kind: 'platform' }), permission),
      deps.requireRolesGranted,
    );
  };

  guard('GET', '', PERMISSIONS.PLATFORM_OFFICE_MODULE_READ);
  guard('GET', '/permissions', PERMISSIONS.PLATFORM_OFFICE_MODULE_READ);
  guard('POST', '', PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE);
  guard('PATCH', '/:roleId', PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE);
  guard('DELETE', '/:roleId', PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE);

  const actorOf = (
    c: { get(key: 'authzDecision'): unknown },
    params: { readonly tenantId: string; readonly officeId: string },
  ): PlatformRoleActor => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'platform';
    }>;
    return {
      scopeType: 'platform',
      actorKind: 'universal_user',
      actorUserId: decision.actorUserId,
      actorMembershipId: null,
      actorEmail: decision.actorEmail,
      actorName: decision.actorName,
      scope: {
        kind: 'office',
        tenantId: asTenantId(params.tenantId),
        officeId: asOfficeId(params.officeId),
      },
    };
  };

  router.openapi(listPermissionsRoute, async (c) => {
    const items = await deps.listPermissions.execute({ eligibleForCustomRole: 'office' });
    return c.json(
      items.map((item) => ({
        id: item.id,
        catalogCode: item.catalogCode,
        key: item.key,
        scopeType: item.scopeType,
        moduleKey: item.moduleKey,
        description: item.description,
        isActive: item.isActive,
      })),
      200,
    );
  });

  router.openapi(listRolesRoute, async (c) => {
    const roles = await deps.listOfficeRoles.execute({
      decision: actorOf(c, c.req.valid('param')),
    });
    return c.json(roles.map(toRoleDto), 200);
  });

  router.openapi(createRoleRoute, async (c) => {
    const decision = actorOf(c, c.req.valid('param'));
    const body = c.req.valid('json');
    const created = await deps.createCustomRole.execute({
      decision,
      key: body.key,
      name: body.name,
      scopeType: 'office',
      permissions: body.permissions,
    });
    return c.json(toRoleDto(created), 201);
  });

  router.openapi(updateRoleRoute, async (c) => {
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    const updated = await deps.updateCustomRole.execute({
      decision: actorOf(c, params),
      roleId: params.roleId,
      name: body.name,
      permissions: body.permissions,
    });
    return c.json(toRoleDto(updated), 200);
  });

  router.openapi(deleteRoleRoute, async (c) => {
    const params = c.req.valid('param');
    await deps.deleteCustomRole.execute({
      decision: actorOf(c, params),
      roleId: params.roleId,
    });
    return c.json({ deleted: true as const }, 200);
  });

  return router;
}
