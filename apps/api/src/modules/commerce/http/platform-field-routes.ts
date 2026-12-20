import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  CreateFieldDefinitionRequestSchema,
  FieldDefinitionDtoSchema,
  ListFieldDefinitionsQuerySchema,
  UpdateFieldDefinitionRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { createRequireAuthMiddleware } from '../../authn/index.js';
import {
  type AuthorizationDecision,
  type AuthorizationEnginePort,
  type AuthzEnvVariables,
  asOfficeId,
  asTenantId,
  createAuthorizeMiddleware,
  PERMISSIONS,
} from '../../authz/index.js';
import type {
  CreateFieldDefinitionUseCase,
  FieldDefinitionActor,
  ListFieldDefinitionsUseCase,
  RetireFieldDefinitionUseCase,
  UpdateFieldDefinitionUseCase,
} from '../application/field-definitions.js';
import type { FieldDefinitionRecord } from '../domain/commerce.js';

const BASE = '/api/v1/platform/tenants/{tenantId}/offices/{officeId}/field-definitions';

const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });
const FieldParamsSchema = OfficeParamsSchema.extend({ fieldId: UuidV7Schema });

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

const listPlatformFieldsRoute = createRoute({
  method: 'get',
  path: BASE,
  tags: ['Platform Admin'],
  summary: 'List active custom field definitions for an office (platform admin)',
  request: { params: OfficeParamsSchema, query: ListFieldDefinitionsQuerySchema },
  responses: { 200: json(z.array(FieldDefinitionDtoSchema), 'Field definitions'), ...errors },
});

const createPlatformFieldRoute = createRoute({
  method: 'post',
  path: BASE,
  tags: ['Platform Admin'],
  summary: 'Define a custom field for an office (platform admin)',
  request: {
    params: OfficeParamsSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: CreateFieldDefinitionRequestSchema } },
    },
  },
  responses: { 201: json(FieldDefinitionDtoSchema, 'Field created'), ...errors },
});

const updatePlatformFieldRoute = createRoute({
  method: 'patch',
  path: `${BASE}/{fieldId}`,
  tags: ['Platform Admin'],
  summary: 'Update a custom field definition for an office (platform admin)',
  request: {
    params: FieldParamsSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: UpdateFieldDefinitionRequestSchema } },
    },
  },
  responses: { 200: json(FieldDefinitionDtoSchema, 'Field updated'), ...errors },
});

const retirePlatformFieldRoute = createRoute({
  method: 'post',
  path: `${BASE}/{fieldId}/retire`,
  tags: ['Platform Admin'],
  summary: 'Retire a custom field definition for an office (platform admin)',
  request: { params: FieldParamsSchema },
  responses: { 200: json(FieldDefinitionDtoSchema, 'Field retired'), ...errors },
});

function toFieldDto(record: FieldDefinitionRecord) {
  return {
    id: record.id,
    tenantId: record.tenantId,
    officeId: record.officeId,
    entity: record.entity,
    key: record.key,
    label: record.label,
    type: record.type,
    required: record.required,
    options: [...record.options],
    sortOrder: record.sortOrder,
    retiredAt: record.retiredAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function toPlatformActor(
  decision: AuthorizationDecision<{ readonly kind: 'platform' }>,
  tenantId: string,
  officeId: string,
): FieldDefinitionActor {
  return {
    scopeType: 'platform',
    actorUserId: decision.actorUserId,
    actorMembershipId: null,
    scope: { tenantId: asTenantId(tenantId), officeId: asOfficeId(officeId) },
  };
}

export function createPlatformFieldRouter(deps: {
  readonly sessionResolver: Parameters<typeof createRequireAuthMiddleware>[0];
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly listFieldDefinitions: ListFieldDefinitionsUseCase;
  readonly createFieldDefinition: CreateFieldDefinitionUseCase;
  readonly updateFieldDefinition: UpdateFieldDefinitionUseCase;
  readonly retireFieldDefinition: RetireFieldDefinitionUseCase;
}): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  const requireAuth = createRequireAuthMiddleware(deps.sessionResolver);
  const authorize = (permission: (typeof PERMISSIONS)[keyof typeof PERMISSIONS]) =>
    createAuthorizeMiddleware(deps.authorizationEngine, () => ({ kind: 'platform' }), permission);

  router.use(
    '/api/v1/platform/tenants/:tenantId/offices/:officeId/field-definitions',
    requireAuth,
    async (c, next) => {
      const permission =
        c.req.method === 'GET'
          ? PERMISSIONS.PLATFORM_OFFICE_MODULE_READ
          : PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE;
      return authorize(permission)(c, next);
    },
  );

  router.use(
    '/api/v1/platform/tenants/:tenantId/offices/:officeId/field-definitions/*',
    requireAuth,
    authorize(PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE),
  );

  router.openapi(listPlatformFieldsRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'platform';
    }>;
    const { tenantId, officeId } = c.req.valid('param');
    const { entity } = c.req.valid('query');
    const records = await deps.listFieldDefinitions.execute({
      decision: toPlatformActor(decision, tenantId, officeId),
      entity,
    });
    return c.json(records.map(toFieldDto), 200);
  });

  router.openapi(createPlatformFieldRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'platform';
    }>;
    const { tenantId, officeId } = c.req.valid('param');
    const definition = c.req.valid('json');
    const record = await deps.createFieldDefinition.execute({
      decision: toPlatformActor(decision, tenantId, officeId),
      definition,
    });
    return c.json(toFieldDto(record), 201);
  });

  router.openapi(updatePlatformFieldRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'platform';
    }>;
    const { tenantId, officeId, fieldId } = c.req.valid('param');
    const changes = c.req.valid('json');
    const record = await deps.updateFieldDefinition.execute({
      decision: toPlatformActor(decision, tenantId, officeId),
      fieldId,
      changes,
    });
    return c.json(toFieldDto(record), 200);
  });

  router.openapi(retirePlatformFieldRoute, async (c) => {
    const decision = c.get('authzDecision') as AuthorizationDecision<{
      readonly kind: 'platform';
    }>;
    const { tenantId, officeId, fieldId } = c.req.valid('param');
    const record = await deps.retireFieldDefinition.execute({
      decision: toPlatformActor(decision, tenantId, officeId),
      fieldId,
    });
    return c.json(toFieldDto(record), 200);
  });

  return router;
}
