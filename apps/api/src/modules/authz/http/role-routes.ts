import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  AuditLogDtoSchema,
  AuditLogQuerySchema,
  CreateCustomRoleRequestSchema,
  CreateOfficeCustomRoleRequestSchema,
  OfficeAuditLogQuerySchema,
  PermissionCatalogItemDtoSchema,
  RoleDtoSchema,
  UpdateCustomRoleRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import type { CreateCustomRoleUseCase } from '../application/create-custom-role.js';
import type { DeleteCustomRoleUseCase } from '../application/delete-custom-role.js';
import type {
  EnrichedAuditLogItem,
  ListOfficeAuditLogsUseCase,
  ListTenantAuditLogsUseCase,
} from '../application/list-audit-logs.js';
import type { ListOfficeRolesUseCase } from '../application/list-office-roles.js';
import type { ListPermissionsUseCase } from '../application/list-permissions.js';
import type { ListTenantRolesUseCase } from '../application/list-tenant-roles.js';
import type { UpdateCustomRoleUseCase } from '../application/update-custom-role.js';
import {
  type ActorSessionResolverPort,
  type AuthorizationDecision,
  type AuthorizationEnginePort,
  asOfficeId,
  asTenantId,
  type OfficeId,
  PERMISSIONS,
  type TenantId,
} from '../domain/policy.js';
import {
  type AuthzEnvVariables,
  createAuthorizeActorMiddleware,
  createRequireAnyActorMiddleware,
} from './guard-middleware.js';

const TenantParamsSchema = z.object({
  tenantId: UuidV7Schema,
});

const TenantRoleParamsSchema = z.object({
  tenantId: UuidV7Schema,
  roleId: UuidV7Schema,
});

const OfficeParamsSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
});

const OfficeRoleParamsSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  roleId: UuidV7Schema,
});

const ListRolesQuerySchema = z.object({
  officeId: UuidV7Schema.optional(),
});

const listPermissionsRoute = createRoute({
  method: 'get',
  path: '/api/v1/permissions',
  tags: ['Authorization'],
  summary: 'List active Qrew permission catalog entries',
  responses: {
    200: {
      content: { 'application/json': { schema: z.array(PermissionCatalogItemDtoSchema) } },
      description: 'Active permission catalog entries',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
  },
});

const listTenantRolesRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/roles',
  tags: ['Roles'],
  summary: 'List system and custom roles available within a tenant (and optionally an office)',
  request: {
    params: TenantParamsSchema,
    query: ListRolesQuerySchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: z.array(RoleDtoSchema) } },
      description: 'Tenant and office roles',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
  },
});

const createCustomRoleRoute = createRoute({
  method: 'post',
  path: '/api/v1/tenants/{tenantId}/roles',
  tags: ['Roles'],
  summary: 'Create a custom tenant or office role with eligible permissions',
  request: {
    params: TenantParamsSchema,
    body: {
      content: { 'application/json': { schema: CreateCustomRoleRequestSchema } },
    },
  },
  responses: {
    201: {
      content: { 'application/json': { schema: RoleDtoSchema } },
      description: 'Custom role created',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
  },
});

const updateCustomRoleRoute = createRoute({
  method: 'patch',
  path: '/api/v1/tenants/{tenantId}/roles/{roleId}',
  tags: ['Roles'],
  summary: 'Update a custom role name or granted permissions',
  request: {
    params: TenantRoleParamsSchema,
    body: {
      content: { 'application/json': { schema: UpdateCustomRoleRequestSchema } },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: RoleDtoSchema } },
      description: 'Custom role updated',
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

const deleteCustomRoleRoute = createRoute({
  method: 'delete',
  path: '/api/v1/tenants/{tenantId}/roles/{roleId}',
  tags: ['Roles'],
  summary: 'Delete an unused custom role from a tenant',
  request: {
    params: TenantRoleParamsSchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: z.object({ deleted: z.literal(true) }) } },
      description: 'Custom role deleted',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Role is currently in use',
    },
  },
});

const listTenantAuditLogsRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/audit-logs',
  tags: ['Audit'],
  summary: 'List recent tenant and office audit events for monitoring',
  request: {
    params: TenantParamsSchema,
    query: AuditLogQuerySchema.extend({
      scopeType: z.enum(['tenant', 'office']).optional(),
    }),
  },
  responses: {
    200: {
      content: { 'application/json': { schema: z.array(AuditLogDtoSchema) } },
      description: 'Tenant-scoped audit events',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
  },
});

const listOfficeRolesRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/roles',
  tags: ['Office Roles'],
  summary: 'List system and custom office-scoped roles available within an office',
  request: {
    params: OfficeParamsSchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: z.array(RoleDtoSchema) } },
      description: 'Office roles',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

const createOfficeCustomRoleRoute = createRoute({
  method: 'post',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/roles',
  tags: ['Office Roles'],
  summary: 'Create a custom role scoped specifically to an office',
  request: {
    params: OfficeParamsSchema,
    body: {
      content: { 'application/json': { schema: CreateOfficeCustomRoleRequestSchema } },
    },
  },
  responses: {
    201: {
      content: { 'application/json': { schema: RoleDtoSchema } },
      description: 'Office custom role created',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
  },
});

const updateOfficeCustomRoleRoute = createRoute({
  method: 'patch',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/roles/{roleId}',
  tags: ['Office Roles'],
  summary: 'Update an office-specific custom role name or granted permissions',
  request: {
    params: OfficeRoleParamsSchema,
    body: {
      content: { 'application/json': { schema: UpdateCustomRoleRequestSchema } },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: RoleDtoSchema } },
      description: 'Office custom role updated',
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

const deleteOfficeCustomRoleRoute = createRoute({
  method: 'delete',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/roles/{roleId}',
  tags: ['Office Roles'],
  summary: 'Delete an unused office-specific custom role',
  request: {
    params: OfficeRoleParamsSchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: z.object({ deleted: z.literal(true) }) } },
      description: 'Office custom role deleted',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Role is currently in use',
    },
  },
});

const listOfficeAuditLogsRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}/audit-logs',
  tags: ['Audit'],
  summary: 'List recent audit events scoped strictly to an office',
  request: {
    params: OfficeParamsSchema,
    query: OfficeAuditLogQuerySchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: z.array(AuditLogDtoSchema) } },
      description: 'Office-scoped audit events',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
  },
});

export function toRoleDto(role: {
  readonly id: string;
  readonly tenantId: string | null;
  readonly officeId: string | null;
  readonly scopeType: 'platform' | 'tenant' | 'office';
  readonly key: string;
  readonly name: string;
  readonly isSystem: boolean;
  readonly permissions: readonly string[];
  readonly createdAt: Date;
}) {
  return {
    id: role.id,
    tenantId: role.tenantId,
    officeId: role.officeId,
    scopeType: role.scopeType,
    key: role.key,
    name: role.name,
    isSystem: role.isSystem,
    permissions: [...role.permissions],
    createdAt: role.createdAt.toISOString(),
  };
}

function toAuditLogDto(item: EnrichedAuditLogItem) {
  return {
    id: item.id,
    actorUserId: item.actorUserId,
    actorEmail: item.actorEmail,
    actorName: item.actorName,
    tenantId: item.tenantId,
    officeId: item.officeId,
    scopeType: item.scopeType,
    action: item.action,
    targetType: item.targetType,
    targetId: item.targetId,
    metadata: item.metadata,
    createdAt: item.createdAt.toISOString(),
  };
}

export function createAuthzRoleRouter(deps: {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly listPermissions: ListPermissionsUseCase;
  readonly listTenantRoles: ListTenantRolesUseCase;
  readonly listOfficeRoles: ListOfficeRolesUseCase;
  readonly createCustomRole: CreateCustomRoleUseCase;
  readonly updateCustomRole: UpdateCustomRoleUseCase;
  readonly deleteCustomRole: DeleteCustomRoleUseCase;
  readonly listTenantAuditLogs: ListTenantAuditLogsUseCase;
  readonly listOfficeAuditLogs: ListOfficeAuditLogsUseCase;
}): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  router.use('/api/v1/permissions', createRequireAnyActorMiddleware(deps.actorSessionResolver));
  router.openapi(listPermissionsRoute, async (c) => {
    const items = await deps.listPermissions.execute();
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

  router.use('/api/v1/tenants/:tenantId/roles', async (c, next) => {
    const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
    if (!parsed.success) return next();
    const permission =
      c.req.method === 'POST' ? PERMISSIONS.TENANT_ROLE_CREATE : PERMISSIONS.TENANT_ROLE_READ;
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () => ({ kind: 'tenant', tenantId: asTenantId(parsed.data.tenantId) }) as const,
      permission,
    )(c, next);
  });

  router.use('/api/v1/tenants/:tenantId/roles/:roleId', async (c, next) => {
    const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
    if (!parsed.success) return next();
    const permission =
      c.req.method === 'DELETE' ? PERMISSIONS.TENANT_ROLE_DELETE : PERMISSIONS.TENANT_ROLE_UPDATE;
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () => ({ kind: 'tenant', tenantId: asTenantId(parsed.data.tenantId) }) as const,
      permission,
    )(c, next);
  });

  router.openapi(listTenantRolesRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const query = c.req.valid('query');
    const roles = await deps.listTenantRoles.execute({
      decision,
      officeId: query.officeId ? asOfficeId(query.officeId) : undefined,
    });
    return c.json(roles.map(toRoleDto), 200);
  });

  router.openapi(createCustomRoleRoute, async (c) => {
    const actor = c.get('actor');
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const body = c.req.valid('json');
    if (body.officeId) {
      await deps.authorizationEngine.authorize({
        actor,
        scope: {
          kind: 'office',
          tenantId: decision.scope.tenantId,
          officeId: asOfficeId(body.officeId),
        },
        permission: PERMISSIONS.OFFICE_ROLE_CREATE,
      });
    }
    const created = await deps.createCustomRole.execute({
      decision,
      key: body.key,
      name: body.name,
      scopeType: body.scopeType,
      officeId: body.officeId ? asOfficeId(body.officeId) : undefined,
      permissions: body.permissions,
    });
    return c.json(toRoleDto(created), 201);
  });

  router.openapi(updateCustomRoleRoute, async (c) => {
    const actor = c.get('actor');
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    if (body.permissions !== undefined) {
      await deps.authorizationEngine.authorize({
        actor,
        scope: { kind: 'tenant', tenantId: decision.scope.tenantId },
        permission: PERMISSIONS.TENANT_ROLE_GRANT_PERMISSION,
      });
    }
    const updated = await deps.updateCustomRole.execute({
      decision,
      roleId: params.roleId,
      name: body.name,
      permissions: body.permissions,
    });
    return c.json(toRoleDto(updated), 200);
  });

  router.openapi(deleteCustomRoleRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const params = c.req.valid('param');
    await deps.deleteCustomRole.execute({
      decision,
      roleId: params.roleId,
    });
    return c.json({ deleted: true as const }, 200);
  });

  router.use('/api/v1/tenants/:tenantId/audit-logs', async (c, next) => {
    const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
    if (!parsed.success) return next();
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () => ({ kind: 'tenant', tenantId: asTenantId(parsed.data.tenantId) }) as const,
      PERMISSIONS.SHARED_AUDIT_READ,
    )(c, next);
  });

  router.openapi(listTenantAuditLogsRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const query = c.req.valid('query');
    const logs = await deps.listTenantAuditLogs.execute({
      decision,
      scopeType: query.scopeType,
      action: query.action,
      limit: query.limit,
    });
    return c.json(logs.map(toAuditLogDto), 200);
  });

  router.use('/api/v1/tenants/:tenantId/offices/:officeId/roles', async (c, next) => {
    const parsed = OfficeParamsSchema.safeParse({
      tenantId: c.req.param('tenantId'),
      officeId: c.req.param('officeId'),
    });
    if (!parsed.success) return next();
    const permission =
      c.req.method === 'POST' ? PERMISSIONS.OFFICE_ROLE_CREATE : PERMISSIONS.OFFICE_ROLE_READ;
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () =>
        ({
          kind: 'office',
          tenantId: asTenantId(parsed.data.tenantId),
          officeId: asOfficeId(parsed.data.officeId),
        }) as const,
      permission,
    )(c, next);
  });

  router.use('/api/v1/tenants/:tenantId/offices/:officeId/roles/:roleId', async (c, next) => {
    const parsed = OfficeParamsSchema.safeParse({
      tenantId: c.req.param('tenantId'),
      officeId: c.req.param('officeId'),
    });
    if (!parsed.success) return next();
    const permission =
      c.req.method === 'DELETE' ? PERMISSIONS.OFFICE_ROLE_DELETE : PERMISSIONS.OFFICE_ROLE_UPDATE;
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () =>
        ({
          kind: 'office',
          tenantId: asTenantId(parsed.data.tenantId),
          officeId: asOfficeId(parsed.data.officeId),
        }) as const,
      permission,
    )(c, next);
  });

  router.openapi(listOfficeRolesRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const officeRoles = await deps.listOfficeRoles.execute({ decision });
    return c.json(officeRoles.map(toRoleDto), 200);
  });

  router.openapi(createOfficeCustomRoleRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const body = c.req.valid('json');
    const created = await deps.createCustomRole.execute({
      decision,
      key: body.key,
      name: body.name,
      scopeType: 'office',
      officeId: decision.scope.officeId,
      permissions: body.permissions,
    });
    return c.json(toRoleDto(created), 201);
  });

  router.openapi(updateOfficeCustomRoleRoute, async (c) => {
    const actor = c.get('actor');
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    if (body.permissions !== undefined) {
      await deps.authorizationEngine.authorize({
        actor,
        scope: decision.scope,
        permission: PERMISSIONS.OFFICE_ROLE_GRANT_PERMISSION,
      });
    }
    const updated = await deps.updateCustomRole.execute({
      decision,
      roleId: params.roleId,
      name: body.name,
      permissions: body.permissions,
    });
    return c.json(toRoleDto(updated), 200);
  });

  router.openapi(deleteOfficeCustomRoleRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const params = c.req.valid('param');
    await deps.deleteCustomRole.execute({
      decision,
      roleId: params.roleId,
    });
    return c.json({ deleted: true as const }, 200);
  });

  router.use('/api/v1/tenants/:tenantId/offices/:officeId/audit-logs', async (c, next) => {
    const parsed = OfficeParamsSchema.safeParse({
      tenantId: c.req.param('tenantId'),
      officeId: c.req.param('officeId'),
    });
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
      PERMISSIONS.SHARED_AUDIT_READ,
    )(c, next);
  });

  router.openapi(listOfficeAuditLogsRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const query = c.req.valid('query');
    const logs = await deps.listOfficeAuditLogs.execute({
      decision,
      action: query.action,
      limit: query.limit,
    });
    return c.json(logs.map(toAuditLogDto), 200);
  });

  return router;
}
