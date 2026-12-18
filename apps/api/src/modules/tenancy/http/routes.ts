import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  CreateOfficeRequestSchema,
  CreateTenantRequestSchema,
  OfficeDtoSchema,
  OfficeWithRoleDtoSchema,
  TenantSummaryDtoSchema,
  TenantWithRoleDtoSchema,
  UpdateOfficeRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { createRequireAuthMiddleware, type SessionResolverPort } from '../../authn/index.js';
import {
  type ActorSessionResolverPort,
  type AuthorizationDecision,
  type AuthzEnvVariables,
  asOfficeId,
  asTenantId,
  createAuthorizeActorMiddleware,
  createRequireActorForTenantMiddleware,
  createRequireCustomerUserMiddleware,
  type OfficeId,
  PERMISSIONS,
  type TenantId,
} from '../../authz/index.js';
import type { CreateOfficeUseCase } from '../application/create-office.js';
import type { CreateTenantUseCase } from '../application/create-tenant.js';
import type { GetOfficeDetailUseCase } from '../application/get-office-detail.js';
import type { GetTenantSummaryUseCase } from '../application/get-tenant-summary.js';
import type { ListAccessibleOfficesUseCase } from '../application/list-accessible-offices.js';
import type { ListOfficesUseCase } from '../application/list-offices.js';
import type { ListUserTenantsUseCase } from '../application/list-user-tenants.js';
import type { UpdateOfficeUseCase } from '../application/update-office.js';
import type { OfficeWithRole } from '../domain/tenancy.js';
import {
  createTenancyManagementRouter,
  type TenancyManagementRouterDeps,
} from './management-routes.js';
import { createTenantPortalRouter, type TenantPortalRouterDeps } from './portal-routes.js';

const TenantParamsSchema = z.object({
  tenantId: UuidV7Schema,
});

const OfficeParamsSchema = z.object({
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
});

function toOfficeWithRoleDto(item: OfficeWithRole) {
  return {
    id: item.id,
    tenantId: item.tenantId,
    tenantName: item.tenantName,
    tenantSlug: item.tenantSlug,
    name: item.name,
    slug: item.slug,
    status: item.status,
    createdAt: item.createdAt.toISOString(),
    effectiveRoleKey: item.effectiveRoleKey,
    effectiveRoleName: item.effectiveRoleName,
    officeRoleKey: item.officeRoleKey,
    assignmentId: item.assignmentId,
    assignmentStatus: item.assignmentStatus,
    customRoles: [...item.customRoles],
    permissions: [...item.permissions],
  };
}

const createTenantRoute = createRoute({
  method: 'post',
  path: '/api/v1/tenants',
  tags: ['Tenancy'],
  summary: 'Create a new tenant and assign caller as Tenant Owner',
  request: {
    body: {
      content: { 'application/json': { schema: CreateTenantRequestSchema } },
    },
  },
  responses: {
    201: {
      content: { 'application/json': { schema: TenantWithRoleDtoSchema } },
      description: 'Tenant created',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Slug taken' },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
  },
});

const listTenantsRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants',
  tags: ['Tenancy'],
  summary: 'List tenants where caller holds an active membership',
  responses: {
    200: {
      content: { 'application/json': { schema: z.array(TenantWithRoleDtoSchema) } },
      description: 'Accessible tenants',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
  },
});

const getTenantSummaryRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/summary',
  tags: ['Tenancy'],
  summary: 'Read tenant dashboard summary counts permitted for the caller',
  request: {
    params: TenantParamsSchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: TenantSummaryDtoSchema } },
      description: 'Tenant dashboard summary',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
  },
});

const createOfficeRoute = createRoute({
  method: 'post',
  path: '/api/v1/tenants/{tenantId}/offices',
  tags: ['Offices'],
  summary: 'Create an office within a tenant',
  request: {
    params: TenantParamsSchema,
    body: {
      content: { 'application/json': { schema: CreateOfficeRequestSchema } },
    },
  },
  responses: {
    201: {
      content: { 'application/json': { schema: OfficeDtoSchema } },
      description: 'Office created',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Slug taken' },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
  },
});

const listOfficesRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/offices',
  tags: ['Offices'],
  summary: 'List active offices within a tenant',
  request: {
    params: TenantParamsSchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: z.array(OfficeDtoSchema) } },
      description: 'Tenant offices',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
  },
});

const listAccessibleOfficesRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/my-offices',
  tags: ['Offices'],
  summary: 'List offices in a tenant accessible to the current member (via tenant or office scope)',
  request: {
    params: TenantParamsSchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: z.array(OfficeWithRoleDtoSchema) } },
      description: 'Accessible offices with effective role context',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
  },
});

const getOfficeDetailRoute = createRoute({
  method: 'get',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}',
  tags: ['Offices'],
  summary: 'Get office profile and caller effective office-scope access context',
  request: {
    params: OfficeParamsSchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: OfficeWithRoleDtoSchema } },
      description: 'Office detail',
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

const updateOfficeRoute = createRoute({
  method: 'patch',
  path: '/api/v1/tenants/{tenantId}/offices/{officeId}',
  tags: ['Offices'],
  summary: 'Update office profile (office scope) or archive status (tenant scope)',
  request: {
    params: OfficeParamsSchema,
    body: {
      content: { 'application/json': { schema: UpdateOfficeRequestSchema } },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: OfficeDtoSchema } },
      description: 'Office updated',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Unauthorized',
    },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Forbidden' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Slug taken' },
    422: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Validation error',
    },
  },
});

export function createTenancyRouter(
  deps: TenancyManagementRouterDeps &
    TenantPortalRouterDeps & {
      readonly sessionResolver: SessionResolverPort;
      readonly actorSessionResolver: ActorSessionResolverPort;
      readonly createTenant: CreateTenantUseCase;
      readonly listUserTenants: ListUserTenantsUseCase;
      readonly getTenantSummary: GetTenantSummaryUseCase;
      readonly createOffice: CreateOfficeUseCase;
      readonly listOffices: ListOfficesUseCase;
      readonly listAccessibleOffices: ListAccessibleOfficesUseCase;
      readonly getOfficeDetail: GetOfficeDetailUseCase;
      readonly updateOffice: UpdateOfficeUseCase;
    },
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  // Universal-only routes: tenant-local members cannot list or create tenants on qrew.org
  router.use('/api/v1/tenants', createRequireAuthMiddleware(deps.sessionResolver));
  router.use('/api/v1/tenants', createRequireCustomerUserMiddleware(deps.authorizationEngine));

  router.openapi(createTenantRoute, async (c) => {
    const identity = c.get('identity');
    const body = c.req.valid('json');
    const created = await deps.createTenant.execute({
      identity,
      name: body.name,
      slug: body.slug,
    });
    return c.json(
      {
        id: created.id,
        name: created.name,
        slug: created.slug,
        status: created.status,
        createdAt: created.createdAt.toISOString(),
        roleKey: created.roleKey,
        membershipStatus: created.membershipStatus,
      },
      201,
    );
  });

  router.openapi(listTenantsRoute, async (c) => {
    const identity = c.get('identity');
    const items = await deps.listUserTenants.execute(identity);
    return c.json(
      items.map((item) => ({
        id: item.id,
        name: item.name,
        slug: item.slug,
        status: item.status,
        createdAt: item.createdAt.toISOString(),
        roleKey: item.roleKey,
        membershipStatus: item.membershipStatus,
      })),
      200,
    );
  });

  router.use('/api/v1/tenants/:tenantId/summary', async (c, next) => {
    const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
    if (!parsed.success) return next();
    return createRequireActorForTenantMiddleware(deps.actorSessionResolver, () =>
      asTenantId(parsed.data.tenantId),
    )(c, next);
  });

  router.openapi(getTenantSummaryRoute, async (c) => {
    const actor = c.get('actor');
    const params = c.req.valid('param');
    const summary = await deps.getTenantSummary.execute({
      actor,
      tenantId: asTenantId(params.tenantId),
    });
    return c.json(summary, 200);
  });

  router.use('/api/v1/tenants/:tenantId/offices', async (c, next) => {
    const rawTenantId = c.req.param('tenantId');
    const parsed = TenantParamsSchema.safeParse({ tenantId: rawTenantId });
    if (!parsed.success) {
      return next();
    }
    return createAuthorizeActorMiddleware(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      () => ({ kind: 'tenant', tenantId: asTenantId(parsed.data.tenantId) }) as const,
      c.req.method === 'POST' ? PERMISSIONS.OFFICE_CREATE : PERMISSIONS.OFFICE_READ,
    )(c, next);
  });

  router.openapi(createOfficeRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const body = c.req.valid('json');
    const created = await deps.createOffice.execute({
      decision,
      name: body.name,
      slug: body.slug,
      currency: body.currency,
    });
    return c.json(
      {
        id: created.id,
        tenantId: created.tenantId,
        name: created.name,
        slug: created.slug,
        status: created.status,
        createdAt: created.createdAt.toISOString(),
      },
      201,
    );
  });

  router.openapi(listOfficesRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    const offices = await deps.listOffices.execute(decision);
    return c.json(
      offices.map((office) => ({
        id: office.id,
        tenantId: office.tenantId,
        name: office.name,
        slug: office.slug,
        status: office.status,
        createdAt: office.createdAt.toISOString(),
      })),
      200,
    );
  });

  router.use('/api/v1/tenants/:tenantId/my-offices', async (c, next) => {
    const parsed = TenantParamsSchema.safeParse({ tenantId: c.req.param('tenantId') });
    if (!parsed.success) return next();
    return createRequireActorForTenantMiddleware(deps.actorSessionResolver, () =>
      asTenantId(parsed.data.tenantId),
    )(c, next);
  });

  router.openapi(listAccessibleOfficesRoute, async (c) => {
    const actor = c.get('actor');
    const params = c.req.valid('param');
    const items = await deps.listAccessibleOffices.execute({
      actor,
      tenantId: asTenantId(params.tenantId),
    });
    return c.json(items.map(toOfficeWithRoleDto), 200);
  });

  router.use('/api/v1/tenants/:tenantId/offices/:officeId', async (c, next) => {
    if (c.req.method !== 'GET') return next();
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
      PERMISSIONS.OFFICE_PROFILE_READ,
    )(c, next);
  });

  router.openapi(getOfficeDetailRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    const detail = await deps.getOfficeDetail.execute(decision);
    return c.json(toOfficeWithRoleDto(detail), 200);
  });

  router.openapi(updateOfficeRoute, async (c) => {
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    const tenantId = asTenantId(params.tenantId);
    const officeId = asOfficeId(params.officeId);
    const actor = await deps.actorSessionResolver.requireActorForTenant(
      c.req.raw.headers,
      tenantId,
    );

    let decision: AuthorizationDecision<
      | { readonly kind: 'tenant'; readonly tenantId: TenantId }
      | { readonly kind: 'office'; readonly tenantId: TenantId; readonly officeId: OfficeId }
    >;

    if (body.status !== undefined) {
      decision = await deps.authorizationEngine.authorize({
        actor,
        scope: { kind: 'tenant', tenantId },
        permission: PERMISSIONS.OFFICE_CREATE,
      });
      if (body.name !== undefined || body.slug !== undefined) {
        await deps.authorizationEngine.authorize({
          actor,
          scope: { kind: 'tenant', tenantId },
          permission: PERMISSIONS.OFFICE_PROFILE_UPDATE,
        });
      }
    } else {
      decision = await deps.authorizationEngine.authorize({
        actor,
        scope: { kind: 'office', tenantId, officeId },
        permission: PERMISSIONS.OFFICE_PROFILE_UPDATE,
      });
    }

    const updated = await deps.updateOffice.execute({
      decision,
      officeId,
      name: body.name,
      slug: body.slug,
      status: body.status,
    });

    return c.json(
      {
        id: updated.id,
        tenantId: updated.tenantId,
        name: updated.name,
        slug: updated.slug,
        status: updated.status,
        createdAt: updated.createdAt.toISOString(),
      },
      200,
    );
  });

  router.route('/', createTenantPortalRouter(deps));
  router.route('/', createTenancyManagementRouter(deps));

  return router;
}
