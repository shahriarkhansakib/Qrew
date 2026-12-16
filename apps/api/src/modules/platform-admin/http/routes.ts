import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  AuditLogDtoSchema,
  AuditLogQuerySchema,
  PaginatedPlatformTenantOfficesResponseSchema,
  PaginatedPlatformTenantsResponseSchema,
  PaginationQuerySchema,
  PlatformAdminAssignmentDtoSchema,
  PlatformAdminListItemDtoSchema,
  PlatformSecuritySettingsDtoSchema,
  PlatformStatusDtoSchema,
  PlatformSummaryDtoSchema,
  ProvisionPlatformAdminRequestSchema,
  TenantDtoSchema,
  UpdatePlatformAdminStatusRequestSchema,
  UpdatePlatformSecuritySettingsRequestSchema,
  UpdatePlatformTenantStatusRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { createRequireAuthMiddleware } from '../../authn/index.js';
import {
  type AuthorizationDecision,
  type AuthorizationEnginePort,
  type AuthzEnvVariables,
  asTenantId,
  createAuthorizeMiddleware,
  type ListPlatformAuditLogsUseCase,
  PERMISSIONS,
} from '../../authz/index.js';
import type { GetPlatformSummaryUseCase } from '../application/get-platform-summary.js';
import type { ListPlatformAdminsUseCase } from '../application/list-platform-admins.js';
import type { ListPlatformTenantOfficesUseCase } from '../application/list-platform-tenant-offices.js';
import type { ListPlatformTenantsUseCase } from '../application/list-platform-tenants.js';
import type { ProvisionPlatformAdminUseCase } from '../application/provision-platform-admin.js';
import type { UpdatePlatformAdminStatusUseCase } from '../application/update-platform-admin-status.js';
import type { UpdatePlatformSecuritySettingsUseCase } from '../application/update-platform-security-settings.js';
import type { UpdatePlatformTenantStatusUseCase } from '../application/update-platform-tenant-status.js';
import type { PlatformTenantOversightPort } from '../domain/oversight.js';

export type PlatformTenantStatsPort = PlatformTenantOversightPort;

const getPlatformStatusRoute = createRoute({
  method: 'get',
  path: '/api/v1/platform/status',
  tags: ['Platform Admin'],
  summary: 'Read platform administration status',
  responses: {
    200: {
      content: { 'application/json': { schema: PlatformStatusDtoSchema } },
      description: 'Platform administration status',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthenticated',
    },
    403: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Forbidden or MFA required',
    },
  },
});

const getPlatformSummaryRoute = createRoute({
  method: 'get',
  path: '/api/v1/platform/summary',
  tags: ['Platform Admin'],
  summary: 'Read platform dashboard summary counts and recent tenants',
  responses: {
    200: {
      content: { 'application/json': { schema: PlatformSummaryDtoSchema } },
      description: 'Platform dashboard summary',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthenticated',
    },
    403: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Forbidden or MFA required',
    },
  },
});

const listPlatformAdminsRoute = createRoute({
  method: 'get',
  path: '/api/v1/platform/admins',
  tags: ['Platform Admin'],
  summary: 'List platform administrator assignments',
  responses: {
    200: {
      content: { 'application/json': { schema: z.array(PlatformAdminListItemDtoSchema) } },
      description: 'Platform administrators',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthenticated',
    },
    403: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Forbidden or MFA required',
    },
  },
});

const provisionPlatformAdminRoute = createRoute({
  method: 'post',
  path: '/api/v1/platform/admins',
  tags: ['Platform Admin'],
  summary: 'Provision a subsequent platform administrator (requires Super Admin)',
  request: {
    body: {
      content: { 'application/json': { schema: ProvisionPlatformAdminRequestSchema } },
    },
  },
  responses: {
    201: {
      content: { 'application/json': { schema: PlatformAdminAssignmentDtoSchema } },
      description: 'Platform administrator provisioned',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthenticated',
    },
    403: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Forbidden or MFA required',
    },
    404: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Target user not found',
    },
    409: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Assignment already exists or user has tenant memberships',
    },
  },
});

const updatePlatformSecuritySettingsRoute = createRoute({
  method: 'patch',
  path: '/api/v1/platform/security-settings',
  tags: ['Platform Admin'],
  summary: 'Update platform-wide MFA enforcement policy (requires Super Admin)',
  request: {
    body: {
      content: { 'application/json': { schema: UpdatePlatformSecuritySettingsRequestSchema } },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: PlatformSecuritySettingsDtoSchema } },
      description: 'Platform security settings updated',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthenticated',
    },
    403: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Forbidden or MFA required',
    },
    409: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Super Admin must enroll personal MFA before enabling platform MFA requirement',
    },
  },
});

const AdminAssignmentParamsSchema = z.object({
  assignmentId: UuidV7Schema,
});

const PlatformTenantParamsSchema = z.object({
  tenantId: UuidV7Schema,
});

const updatePlatformAdminStatusRoute = createRoute({
  method: 'patch',
  path: '/api/v1/platform/admins/{assignmentId}/status',
  tags: ['Platform Admin'],
  summary: 'Revoke or restore a platform administrator assignment (requires Super Admin)',
  request: {
    params: AdminAssignmentParamsSchema,
    body: {
      content: { 'application/json': { schema: UpdatePlatformAdminStatusRequestSchema } },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: PlatformAdminAssignmentDtoSchema } },
      description: 'Platform administrator status updated',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthenticated',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Conflict' },
  },
});

const listPlatformTenantsRoute = createRoute({
  method: 'get',
  path: '/api/v1/platform/tenants',
  tags: ['Platform Admin'],
  summary: 'List all customer tenants with status and aggregate counts',
  request: {
    query: PaginationQuerySchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: PaginatedPlatformTenantsResponseSchema } },
      description: 'Paginated customer tenants',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthenticated',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
  },
});

const listPlatformTenantOfficesRoute = createRoute({
  method: 'get',
  path: '/api/v1/platform/tenants/{tenantId}/offices',
  tags: ['Platform Admin'],
  summary: 'List offices belonging to a customer tenant',
  request: {
    params: PlatformTenantParamsSchema,
    query: PaginationQuerySchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: PaginatedPlatformTenantOfficesResponseSchema } },
      description: 'Paginated tenant offices',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthenticated',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

const updatePlatformTenantStatusRoute = createRoute({
  method: 'patch',
  path: '/api/v1/platform/tenants/{tenantId}/status',
  tags: ['Platform Admin'],
  summary: 'Suspend or reactivate a customer tenant',
  request: {
    params: PlatformTenantParamsSchema,
    body: {
      content: { 'application/json': { schema: UpdatePlatformTenantStatusRequestSchema } },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: TenantDtoSchema } },
      description: 'Tenant status updated',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthenticated',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

const listPlatformAuditLogsRoute = createRoute({
  method: 'get',
  path: '/api/v1/platform/audit-logs',
  tags: ['Platform Admin'],
  summary: 'List recent platform-wide audit events for system monitoring',
  request: {
    query: AuditLogQuerySchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: z.array(AuditLogDtoSchema) } },
      description: 'Platform audit events',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthenticated',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
  },
});

export function createPlatformAdminRouter(deps: {
  readonly sessionResolver: Parameters<typeof createRequireAuthMiddleware>[0];
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly getPlatformSummary: GetPlatformSummaryUseCase;
  readonly provisionAdmin: ProvisionPlatformAdminUseCase;
  readonly listAdmins: ListPlatformAdminsUseCase;
  readonly updateAdminStatus: UpdatePlatformAdminStatusUseCase;
  readonly listTenants: ListPlatformTenantsUseCase;
  readonly listTenantOffices: ListPlatformTenantOfficesUseCase;
  readonly updateTenantStatus: UpdatePlatformTenantStatusUseCase;
  readonly updateSecuritySettings: UpdatePlatformSecuritySettingsUseCase;
  readonly listAuditLogs: ListPlatformAuditLogsUseCase;
  readonly tenantStats: PlatformTenantStatsPort;
}): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  router.use('/api/v1/platform/*', createRequireAuthMiddleware(deps.sessionResolver));

  router.use(
    '/api/v1/platform/status',
    createAuthorizeMiddleware(
      deps.authorizationEngine,
      () => ({ kind: 'platform' }) as const,
      PERMISSIONS.PLATFORM_STATUS_READ,
    ),
  );

  router.openapi(getPlatformStatusRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'platform';
    }>;
    const [totalTenants, requirePlatformMfa] = await Promise.all([
      deps.tenantStats.countAllTenants(),
      deps.authorizationEngine.isPlatformMfaRequired(),
    ]);
    return c.json(
      {
        status: 'ok' as const,
        actorUserId: decision.actorUserId,
        roleKey: decision.roleKey as 'super_admin' | 'platform_admin',
        totalTenants,
        requirePlatformMfa,
      },
      200,
    );
  });

  router.use(
    '/api/v1/platform/summary',
    createAuthorizeMiddleware(
      deps.authorizationEngine,
      () => ({ kind: 'platform' }) as const,
      PERMISSIONS.PLATFORM_STATUS_READ,
    ),
  );

  router.openapi(getPlatformSummaryRoute, async (c) => {
    const summary = await deps.getPlatformSummary.execute();
    return c.json(
      {
        tenants: summary.tenants,
        officeCount: summary.officeCount,
        recentTenants: summary.recentTenants.map((tenant) => ({
          id: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
          status: tenant.status,
          createdAt: tenant.createdAt.toISOString(),
        })),
      },
      200,
    );
  });

  router.use('/api/v1/platform/admins', async (c, next) => {
    const permission =
      c.req.method === 'GET'
        ? PERMISSIONS.PLATFORM_STATUS_READ
        : PERMISSIONS.PLATFORM_ADMINS_MANAGE;
    const middleware = createAuthorizeMiddleware(
      deps.authorizationEngine,
      () => ({ kind: 'platform' }) as const,
      permission,
    );
    return middleware(c, next);
  });

  router.openapi(listPlatformAdminsRoute, async (c) => {
    const admins = await deps.listAdmins.execute();
    return c.json(
      admins.map((admin) => ({
        id: admin.id,
        userId: admin.userId,
        email: admin.email,
        name: admin.name,
        emailVerified: admin.emailVerified,
        mfaEnabled: admin.mfaEnabled,
        roleKey: admin.roleKey,
        status: admin.status,
        createdAt: admin.createdAt.toISOString(),
      })),
      200,
    );
  });

  router.openapi(provisionPlatformAdminRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'platform';
    }>;
    const body = c.req.valid('json');
    const created = await deps.provisionAdmin.execute({
      decision,
      email: body.email,
      roleKey: body.roleKey,
    });
    return c.json(
      {
        id: created.id,
        userId: created.userId,
        roleKey: created.roleKey,
        status: created.status,
        createdAt: created.createdAt.toISOString(),
      },
      201,
    );
  });

  router.use(
    '/api/v1/platform/security-settings',
    createAuthorizeMiddleware(
      deps.authorizationEngine,
      () => ({ kind: 'platform' }) as const,
      PERMISSIONS.PLATFORM_ADMINS_MANAGE,
    ),
  );

  router.openapi(updatePlatformSecuritySettingsRoute, async (c) => {
    const identity = c.get('identity');
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'platform';
    }>;
    const body = c.req.valid('json');
    const updated = await deps.updateSecuritySettings.execute({
      identity,
      decision,
      requirePlatformMfa: body.requirePlatformMfa,
    });
    return c.json(
      {
        requirePlatformMfa: updated.requirePlatformMfa,
        updatedAt: updated.updatedAt.toISOString(),
      },
      200,
    );
  });

  router.use(
    '/api/v1/platform/admins/:assignmentId/status',
    createAuthorizeMiddleware(
      deps.authorizationEngine,
      () => ({ kind: 'platform' }) as const,
      PERMISSIONS.PLATFORM_ADMINS_MANAGE,
    ),
  );

  router.openapi(updatePlatformAdminStatusRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'platform';
    }>;
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    const updated = await deps.updateAdminStatus.execute({
      decision,
      assignmentId: params.assignmentId,
      status: body.status,
    });
    return c.json(
      {
        id: updated.id,
        userId: updated.userId,
        roleKey: updated.roleKey,
        status: updated.status,
        createdAt: updated.createdAt.toISOString(),
      },
      200,
    );
  });

  router.use(
    '/api/v1/platform/tenants',
    createAuthorizeMiddleware(
      deps.authorizationEngine,
      () => ({ kind: 'platform' }) as const,
      PERMISSIONS.PLATFORM_TENANTS_READ,
    ),
  );

  router.openapi(listPlatformTenantsRoute, async (c) => {
    const query = c.req.valid('query');
    const result = await deps.listTenants.execute(query);
    return c.json(
      {
        items: result.items.map((t) => ({
          id: t.id,
          name: t.name,
          slug: t.slug,
          status: t.status,
          memberCount: t.memberCount,
          officeCount: t.officeCount,
          ownerName: t.ownerName,
          planKey: t.planKey,
          lifecycleStatus: t.lifecycleStatus,
          createdAt: t.createdAt.toISOString(),
        })),
        meta: result.meta,
      },
      200,
    );
  });

  router.use(
    '/api/v1/platform/tenants/:tenantId/offices',
    createAuthorizeMiddleware(
      deps.authorizationEngine,
      () => ({ kind: 'platform' }) as const,
      PERMISSIONS.PLATFORM_TENANTS_READ,
    ),
  );

  router.openapi(listPlatformTenantOfficesRoute, async (c) => {
    const params = c.req.valid('param');
    const query = c.req.valid('query');
    const result = await deps.listTenantOffices.execute(asTenantId(params.tenantId), query);
    return c.json(
      {
        items: result.items.map((office) => ({
          id: office.id,
          tenantId: office.tenantId,
          name: office.name,
          slug: office.slug,
          status: office.status,
          location: office.location,
          staffCount: office.staffCount,
          lifecycleStatus: office.lifecycleStatus,
          createdAt: office.createdAt.toISOString(),
        })),
        meta: result.meta,
      },
      200,
    );
  });

  router.use(
    '/api/v1/platform/tenants/:tenantId/status',
    createAuthorizeMiddleware(
      deps.authorizationEngine,
      () => ({ kind: 'platform' }) as const,
      PERMISSIONS.PLATFORM_TENANTS_MANAGE,
    ),
  );

  router.openapi(updatePlatformTenantStatusRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'platform';
    }>;
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    const updated = await deps.updateTenantStatus.execute({
      decision,
      tenantId: asTenantId(params.tenantId),
      status: body.status,
      reason: body.reason,
    });
    return c.json(
      {
        id: updated.id,
        name: updated.name,
        slug: updated.slug,
        status: updated.status,
        createdAt: updated.createdAt.toISOString(),
      },
      200,
    );
  });

  router.use(
    '/api/v1/platform/audit-logs',
    createAuthorizeMiddleware(
      deps.authorizationEngine,
      () => ({ kind: 'platform' }) as const,
      PERMISSIONS.SHARED_AUDIT_READ,
    ),
  );

  router.openapi(listPlatformAuditLogsRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'platform';
    }>;
    const query = c.req.valid('query');
    const logs = await deps.listAuditLogs.execute({
      decision,
      scopeType: query.scopeType,
      action: query.action,
      limit: query.limit,
    });
    return c.json(
      logs.map((item) => ({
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
      })),
      200,
    );
  });

  return router;
}
