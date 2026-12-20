import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  CreateFieldDefinitionRequestSchema,
  FieldDefinitionDtoSchema,
  ListFieldDefinitionsQuerySchema,
  OfficeModuleDtoSchema,
  OfficeModuleKeySchema,
  OfficeModulesDtoSchema,
  OfficeSummaryDtoSchema,
  UpdateFieldDefinitionRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import {
  type ActorSessionResolverPort,
  type AuthorizationEnginePort,
  type AuthzEnvVariables,
  asOfficeId,
  asTenantId,
  createAuthorizeActorMiddleware,
  createRequireActorForTenantMiddleware,
  PERMISSIONS,
  type Permission,
} from '../../authz/index.js';
import type { OfficeModuleRecord } from '../../tenancy/index.js';
import type {
  CreateFieldDefinitionUseCase,
  ListFieldDefinitionsUseCase,
  RetireFieldDefinitionUseCase,
  UpdateFieldDefinitionUseCase,
} from '../application/field-definitions.js';
import type {
  DisableOfficeModuleUseCase,
  EnableOfficeModuleUseCase,
  ListOfficeModulesUseCase,
  OfficeDecision,
} from '../application/office-modules.js';
import type { GetOfficeSummaryUseCase } from '../application/office-summary.js';
import type { FieldDefinitionRecord } from '../domain/commerce.js';
import {
  createAuthorizeFieldRead,
  type FieldReadEnvVariables,
} from './require-field-read-middleware.js';

const BASE = '/api/v1/tenants/{tenantId}/offices/{officeId}';

const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });
const ModuleParamsSchema = OfficeParamsSchema.extend({ moduleKey: OfficeModuleKeySchema });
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

const listModulesRoute = createRoute({
  method: 'get',
  path: `${BASE}/modules`,
  tags: ['Office modules'],
  summary: 'List every active module with its grant and enabled state for an office',
  description:
    'Returns one entry per active module key: `granted` (the platform granted it to the office) and `enabled` (switched on, with `enabledAt` / `enabledBy`). `allowModuleToggle` says whether the tenant may enable or disable modules.',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(OfficeModulesDtoSchema, 'Office modules and toggle policy'), ...errors },
});

const getOfficeSummaryRoute = createRoute({
  method: 'get',
  path: `${BASE}/summary`,
  tags: ['Offices'],
  summary: 'Read office dashboard summary counts permitted for the caller',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(OfficeSummaryDtoSchema, 'Office dashboard summary'), ...errors },
});

const enableModuleRoute = createRoute({
  method: 'put',
  path: `${BASE}/modules/{moduleKey}`,
  tags: ['Office modules'],
  summary: 'Enable a module for an office',
  request: { params: ModuleParamsSchema },
  responses: { 200: json(OfficeModuleDtoSchema, 'Module enabled'), ...errors },
});

const disableModuleRoute = createRoute({
  method: 'delete',
  path: `${BASE}/modules/{moduleKey}`,
  tags: ['Office modules'],
  summary: 'Disable a module for an office',
  request: { params: ModuleParamsSchema },
  responses: {
    200: json(z.object({ disabled: z.literal(true) }), 'Module disabled'),
    ...errors,
  },
});

const listFieldsRoute = createRoute({
  method: 'get',
  path: `${BASE}/field-definitions`,
  tags: ['Custom fields'],
  summary: 'List the active custom field definitions of an office',
  request: { params: OfficeParamsSchema, query: ListFieldDefinitionsQuerySchema },
  responses: { 200: json(z.array(FieldDefinitionDtoSchema), 'Field definitions'), ...errors },
});

const createFieldRoute = createRoute({
  method: 'post',
  path: `${BASE}/field-definitions`,
  tags: ['Custom fields'],
  summary: 'Define a custom field',
  request: {
    params: OfficeParamsSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: CreateFieldDefinitionRequestSchema } },
    },
  },
  responses: { 201: json(FieldDefinitionDtoSchema, 'Field created'), ...errors },
});

const updateFieldRoute = createRoute({
  method: 'patch',
  path: `${BASE}/field-definitions/{fieldId}`,
  tags: ['Custom fields'],
  summary: 'Change the label, required flag, options or sort order of a custom field',
  request: {
    params: FieldParamsSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: UpdateFieldDefinitionRequestSchema } },
    },
  },
  responses: { 200: json(FieldDefinitionDtoSchema, 'Field updated'), ...errors },
});

const retireFieldRoute = createRoute({
  method: 'post',
  path: `${BASE}/field-definitions/{fieldId}/retire`,
  tags: ['Custom fields'],
  summary: 'Retire a custom field from future data entry',
  request: { params: FieldParamsSchema },
  responses: { 200: json(FieldDefinitionDtoSchema, 'Field retired'), ...errors },
});

function toModuleDto(record: OfficeModuleRecord) {
  return {
    moduleKey: record.moduleKey,
    enabledAt: record.enabledAt.toISOString(),
    enabledBy: record.enabledBy,
  };
}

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

/** Reading follows the entity, so the list route has its own guard and variables. */
function createFieldListRouter(deps: {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly listFieldDefinitions: ListFieldDefinitionsUseCase;
}): OpenAPIHono<{ Variables: FieldReadEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: FieldReadEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  router.on('GET', '/api/v1/tenants/:tenantId/offices/:officeId/field-definitions', (c, next) => {
    const parsed = OfficeParamsSchema.safeParse(c.req.param());
    if (!parsed.success) return next();
    return createAuthorizeFieldRead(
      deps.authorizationEngine,
      deps.actorSessionResolver,
      parsed.data,
    )(c, next);
  });

  router.openapi(listFieldsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { entity } = c.req.valid('query');
    const records = await deps.listFieldDefinitions.execute({
      decision,
      entity,
      readableEntities: c.get('readableFieldEntities'),
    });
    return c.json(records.map(toFieldDto), 200);
  });

  return router;
}

export function createCommerceRouter(deps: {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly getOfficeSummary: GetOfficeSummaryUseCase;
  readonly listOfficeModules: ListOfficeModulesUseCase;
  readonly enableOfficeModule: EnableOfficeModuleUseCase;
  readonly disableOfficeModule: DisableOfficeModuleUseCase;
  readonly listFieldDefinitions: ListFieldDefinitionsUseCase;
  readonly createFieldDefinition: CreateFieldDefinitionUseCase;
  readonly updateFieldDefinition: UpdateFieldDefinitionUseCase;
  readonly retireFieldDefinition: RetireFieldDefinitionUseCase;
}): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  /** Office-scope guard. Malformed ids fall through to the route's validator (422). */
  const guard = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    permission: Permission,
  ) => {
    router.on(method, `/api/v1/tenants/:tenantId/offices/:officeId${path}`, async (c, next) => {
      const parsed = OfficeParamsSchema.safeParse(c.req.param());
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
        permission,
      )(c, next);
    });
  };

  guard('GET', '/modules', PERMISSIONS.OFFICE_MODULE_READ);
  guard('PUT', '/modules/:moduleKey', PERMISSIONS.OFFICE_MODULE_ENABLE);
  guard('DELETE', '/modules/:moduleKey', PERMISSIONS.OFFICE_MODULE_DISABLE);
  guard('POST', '/field-definitions', PERMISSIONS.OFFICE_CUSTOM_FIELD_CREATE);
  guard('PATCH', '/field-definitions/:fieldId', PERMISSIONS.OFFICE_CUSTOM_FIELD_UPDATE);
  guard('POST', '/field-definitions/:fieldId/retire', PERMISSIONS.OFFICE_CUSTOM_FIELD_RETIRE);

  router.use('/api/v1/tenants/:tenantId/offices/:officeId/summary', async (c, next) => {
    const parsed = OfficeParamsSchema.safeParse(c.req.param());
    if (!parsed.success) return next();
    return createRequireActorForTenantMiddleware(deps.actorSessionResolver, () =>
      asTenantId(parsed.data.tenantId),
    )(c, next);
  });

  router.openapi(getOfficeSummaryRoute, async (c) => {
    const actor = c.get('actor');
    const { tenantId, officeId } = c.req.valid('param');
    const summary = await deps.getOfficeSummary.execute({
      actor,
      tenantId: asTenantId(tenantId),
      officeId: asOfficeId(officeId),
    });
    return c.json(summary, 200);
  });

  router.openapi(listModulesRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const view = await deps.listOfficeModules.execute({ decision });
    return c.json(
      {
        allowModuleToggle: view.allowModuleToggle,
        officeAdminRoleManagement: view.officeAdminRoleManagement,
        modules: view.modules.map((state) => ({
          ...state,
          enabledAt: state.enabledAt?.toISOString() ?? null,
        })),
      },
      200,
    );
  });

  router.openapi(enableModuleRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { moduleKey } = c.req.valid('param');
    const record = await deps.enableOfficeModule.execute({ decision, moduleKey });
    return c.json(toModuleDto(record), 200);
  });

  router.openapi(disableModuleRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { moduleKey } = c.req.valid('param');
    await deps.disableOfficeModule.execute({ decision, moduleKey });
    return c.json({ disabled: true as const }, 200);
  });

  router.route('/', createFieldListRouter(deps));

  router.openapi(createFieldRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const definition = c.req.valid('json');
    const record = await deps.createFieldDefinition.execute({ decision, definition });
    return c.json(toFieldDto(record), 201);
  });

  router.openapi(updateFieldRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { fieldId } = c.req.valid('param');
    const changes = c.req.valid('json');
    const record = await deps.updateFieldDefinition.execute({ decision, fieldId, changes });
    return c.json(toFieldDto(record), 200);
  });

  router.openapi(retireFieldRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { fieldId } = c.req.valid('param');
    const record = await deps.retireFieldDefinition.execute({ decision, fieldId });
    return c.json(toFieldDto(record), 200);
  });

  return router;
}
