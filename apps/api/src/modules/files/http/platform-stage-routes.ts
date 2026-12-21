import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  CreateFileStageRequestSchema,
  FileStageDtoSchema,
  FileStageRequiredFieldDtoSchema,
  FileStageTransitionDtoSchema,
  FileWorkflowDtoSchema,
  ReorderFileStagesRequestSchema,
  ReplaceFileStageTransitionsRequestSchema,
  SetStageRequiredFieldsRequestSchema,
  UpdateFileStageRequestSchema,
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
  type Permission,
} from '../../authz/index.js';
import { createRequireGrantedModule } from '../../commerce/index.js';
import type { OfficeModuleRepositoryPort } from '../../tenancy/index.js';
import type { FileStagesActor } from '../application/mappers.js';
import type {
  CreateFileStageUseCase,
  GetFileWorkflowUseCase,
  ReorderFileStagesUseCase,
  ReplaceFileStageTransitionsUseCase,
  RetireFileStageUseCase,
  SetStageRequiredFieldsUseCase,
  UpdateFileStageUseCase,
} from '../application/stages.js';

const BASE = '/api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules/ops_files';
const HONO_BASE = '/api/v1/platform/tenants/:tenantId/offices/:officeId/modules/ops_files';

const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });
const StageParamsSchema = OfficeParamsSchema.extend({ stageId: UuidV7Schema });

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { 'application/json': { schema } },
  description,
});

const body = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { 'application/json': { schema } },
});

const errors = {
  401: json(ApiErrorSchema, 'Unauthorized'),
  403: json(ApiErrorSchema, 'Forbidden'),
  404: json(ApiErrorSchema, 'Not found'),
  409: json(ApiErrorSchema, 'Conflict'),
  422: json(ApiErrorSchema, 'Validation error'),
};

const tags = ['Platform Admin'];

const getWorkflowRoute = createRoute({
  method: 'get',
  path: `${BASE}/workflow`,
  tags,
  summary: 'Read stages, allowed transitions, and stage required fields (platform admin)',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(FileWorkflowDtoSchema, 'File workflow configuration'), ...errors },
});

const createStageRoute = createRoute({
  method: 'post',
  path: `${BASE}/stages`,
  tags,
  summary: 'Create a file workflow stage for an office (platform admin)',
  request: { params: OfficeParamsSchema, body: body(CreateFileStageRequestSchema) },
  responses: { 201: json(FileStageDtoSchema, 'Stage created'), ...errors },
});

const updateStageRoute = createRoute({
  method: 'patch',
  path: `${BASE}/stages/{stageId}`,
  tags,
  summary: 'Rename or recolor a file workflow stage (platform admin)',
  request: { params: StageParamsSchema, body: body(UpdateFileStageRequestSchema) },
  responses: { 200: json(FileStageDtoSchema, 'Stage updated'), ...errors },
});

const reorderStagesRoute = createRoute({
  method: 'put',
  path: `${BASE}/stages/reorder`,
  tags,
  summary: 'Reorder active file workflow stages (platform admin)',
  request: { params: OfficeParamsSchema, body: body(ReorderFileStagesRequestSchema) },
  responses: { 200: json(z.array(FileStageDtoSchema), 'Reordered stages'), ...errors },
});

const retireStageRoute = createRoute({
  method: 'delete',
  path: `${BASE}/stages/{stageId}`,
  tags,
  summary: 'Retire an unused file workflow stage (platform admin)',
  request: { params: StageParamsSchema },
  responses: { 200: json(FileStageDtoSchema, 'Stage retired'), ...errors },
});

const replaceTransitionsRoute = createRoute({
  method: 'put',
  path: `${BASE}/transitions`,
  tags,
  summary: 'Replace allowed stage transitions for an office (platform admin)',
  request: { params: OfficeParamsSchema, body: body(ReplaceFileStageTransitionsRequestSchema) },
  responses: { 200: json(z.array(FileStageTransitionDtoSchema), 'Transitions updated'), ...errors },
});

const setRequiredFieldsRoute = createRoute({
  method: 'put',
  path: `${BASE}/stages/{stageId}/required-fields`,
  tags,
  summary: 'Set required custom fields for entering a file stage (platform admin)',
  request: { params: StageParamsSchema, body: body(SetStageRequiredFieldsRequestSchema) },
  responses: {
    200: json(z.array(FileStageRequiredFieldDtoSchema), 'Required fields updated'),
    ...errors,
  },
});

function toPlatformActor(
  decision: AuthorizationDecision<{ readonly kind: 'platform' }>,
  tenantId: string,
  officeId: string,
): FileStagesActor {
  return {
    scopeType: 'platform',
    actorUserId: decision.actorUserId,
    actorMembershipId: null,
    scope: { tenantId: asTenantId(tenantId), officeId: asOfficeId(officeId) },
  };
}

export interface PlatformFileStagesRouterDeps {
  readonly sessionResolver: Parameters<typeof createRequireAuthMiddleware>[0];
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly officeModuleRepo: Pick<OfficeModuleRepositoryPort, 'findOfficeModuleConfig'>;
  readonly getWorkflow: GetFileWorkflowUseCase;
  readonly createStage: CreateFileStageUseCase;
  readonly updateStage: UpdateFileStageUseCase;
  readonly reorderStages: ReorderFileStagesUseCase;
  readonly retireStage: RetireFileStageUseCase;
  readonly replaceTransitions: ReplaceFileStageTransitionsUseCase;
  readonly setStageRequiredFields: SetStageRequiredFieldsUseCase;
}

export function createPlatformFileStagesRouter(deps: PlatformFileStagesRouterDeps) {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  const requireAuth = createRequireAuthMiddleware(deps.sessionResolver);
  const authorize = (permission: Permission) =>
    createAuthorizeMiddleware(deps.authorizationEngine, () => ({ kind: 'platform' }), permission);
  const requireGranted = createRequireGrantedModule(deps.officeModuleRepo)('ops_files');

  const guard = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    permission: Permission,
  ) => {
    router.on(method, `${HONO_BASE}${path}`, requireAuth, authorize(permission), requireGranted);
  };

  const read = PERMISSIONS.PLATFORM_OFFICE_MODULE_READ;
  const update = PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE;

  guard('GET', '/workflow', read);
  guard('POST', '/stages', update);
  guard('PATCH', '/stages/:stageId', update);
  guard('PUT', '/stages/reorder', update);
  guard('DELETE', '/stages/:stageId', update);
  guard('PUT', '/transitions', update);
  guard('PUT', '/stages/:stageId/required-fields', update);

  const actorOf = (c: { get(key: 'authzDecision'): unknown }, tenantId: string, officeId: string) =>
    toPlatformActor(
      c.get('authzDecision') as AuthorizationDecision<{ readonly kind: 'platform' }>,
      tenantId,
      officeId,
    );

  router.openapi(getWorkflowRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    return c.json(
      await deps.getWorkflow.execute({ decision: actorOf(c, tenantId, officeId) }),
      200,
    );
  });

  router.openapi(createStageRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    const stage = await deps.createStage.execute({
      decision: actorOf(c, tenantId, officeId),
      request: c.req.valid('json'),
    });
    return c.json(stage, 201);
  });

  router.openapi(updateStageRoute, async (c) => {
    const { tenantId, officeId, stageId } = c.req.valid('param');
    const stage = await deps.updateStage.execute({
      decision: actorOf(c, tenantId, officeId),
      stageId,
      request: c.req.valid('json'),
    });
    return c.json(stage, 200);
  });

  router.openapi(reorderStagesRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    const stages = await deps.reorderStages.execute({
      decision: actorOf(c, tenantId, officeId),
      request: c.req.valid('json'),
    });
    return c.json(stages, 200);
  });

  router.openapi(retireStageRoute, async (c) => {
    const { tenantId, officeId, stageId } = c.req.valid('param');
    const stage = await deps.retireStage.execute({
      decision: actorOf(c, tenantId, officeId),
      stageId,
    });
    return c.json(stage, 200);
  });

  router.openapi(replaceTransitionsRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    const transitions = await deps.replaceTransitions.execute({
      decision: actorOf(c, tenantId, officeId),
      request: c.req.valid('json'),
    });
    return c.json(transitions, 200);
  });

  router.openapi(setRequiredFieldsRoute, async (c) => {
    const { tenantId, officeId, stageId } = c.req.valid('param');
    const requiredFields = await deps.setStageRequiredFields.execute({
      decision: actorOf(c, tenantId, officeId),
      stageId,
      request: c.req.valid('json'),
    });
    return c.json(requiredFields, 200);
  });

  return router;
}
