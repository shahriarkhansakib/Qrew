import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  CreateFileRequestSchema,
  CreateFileStageRequestSchema,
  FileDtoSchema,
  FileListDtoSchema,
  FileStageDtoSchema,
  FileStageHistoryListDtoSchema,
  FileStageRequiredFieldDtoSchema,
  FileStageTransitionDtoSchema,
  FileWorkflowDtoSchema,
  ListFilesQuerySchema,
  MoveFileStageRequestSchema,
  ReorderFileStagesRequestSchema,
  ReplaceFileStageTransitionsRequestSchema,
  SetStageRequiredFieldsRequestSchema,
  UpdateFileRequestSchema,
  UpdateFileStageRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import { ForbiddenError } from '../../../shared/errors.js';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import {
  type ActorSessionResolverPort,
  type AuthorizationEnginePort,
  type AuthzEnvVariables,
  asOfficeId,
  asTenantId,
  createAuthorizeActorMiddleware,
  PERMISSIONS,
  type Permission,
} from '../../authz/index.js';
import type { OfficeSectionAccessPort } from '../../tenancy/index.js';
import type {
  ArchiveFileUseCase,
  CancelFileUseCase,
  CompleteFileUseCase,
  CreateFileUseCase,
  GetFileUseCase,
  ListFileHistoryUseCase,
  ListFilesUseCase,
  MoveFileStageUseCase,
  UpdateFileUseCase,
} from '../application/files.js';
import type { FilesOfficeDecision } from '../application/mappers.js';
import type {
  CreateFileStageUseCase,
  GetFileWorkflowUseCase,
  ReorderFileStagesUseCase,
  ReplaceFileStageTransitionsUseCase,
  RetireFileStageUseCase,
  SetStageRequiredFieldsUseCase,
  UpdateFileStageUseCase,
} from '../application/stages.js';

const BASE = '/api/v1/tenants/{tenantId}/offices/{officeId}';
const HonoBASE = '/api/v1/tenants/:tenantId/offices/:officeId';

const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });
const FileParamsSchema = OfficeParamsSchema.extend({ fileId: UuidV7Schema });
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

const listFilesRoute = createRoute({
  method: 'get',
  path: `${BASE}/files`,
  tags: ['Files'],
  summary: 'List and search files in an office',
  request: { params: OfficeParamsSchema, query: ListFilesQuerySchema },
  responses: { 200: json(FileListDtoSchema, 'A page of files'), ...errors },
});

const createFileRoute = createRoute({
  method: 'post',
  path: `${BASE}/files`,
  tags: ['Files'],
  summary: 'Create an operational file',
  request: { params: OfficeParamsSchema, body: body(CreateFileRequestSchema) },
  responses: { 201: json(FileDtoSchema, 'File created'), ...errors },
});

const getFileRoute = createRoute({
  method: 'get',
  path: `${BASE}/files/{fileId}`,
  tags: ['Files'],
  summary: 'Get a single file',
  request: { params: FileParamsSchema },
  responses: { 200: json(FileDtoSchema, 'File'), ...errors },
});

const updateFileRoute = createRoute({
  method: 'patch',
  path: `${BASE}/files/{fileId}`,
  tags: ['Files'],
  summary: 'Update file title, client, or custom fields',
  request: { params: FileParamsSchema, body: body(UpdateFileRequestSchema) },
  responses: { 200: json(FileDtoSchema, 'File updated'), ...errors },
});

const moveFileStageRoute = createRoute({
  method: 'post',
  path: `${BASE}/files/{fileId}/move-stage`,
  tags: ['Files'],
  summary: 'Move an open file to an allowed target stage',
  request: { params: FileParamsSchema, body: body(MoveFileStageRequestSchema) },
  responses: { 200: json(FileDtoSchema, 'File moved'), ...errors },
});

const completeFileRoute = createRoute({
  method: 'post',
  path: `${BASE}/files/{fileId}/complete`,
  tags: ['Files'],
  summary: 'Mark an open file as completed',
  request: { params: FileParamsSchema },
  responses: { 200: json(FileDtoSchema, 'File completed'), ...errors },
});

const cancelFileRoute = createRoute({
  method: 'post',
  path: `${BASE}/files/{fileId}/cancel`,
  tags: ['Files'],
  summary: 'Cancel an open file',
  request: { params: FileParamsSchema },
  responses: { 200: json(FileDtoSchema, 'File cancelled'), ...errors },
});

const archiveFileRoute = createRoute({
  method: 'post',
  path: `${BASE}/files/{fileId}/archive`,
  tags: ['Files'],
  summary: 'Archive a completed or cancelled file',
  request: { params: FileParamsSchema },
  responses: { 200: json(FileDtoSchema, 'File archived'), ...errors },
});

const listFileHistoryRoute = createRoute({
  method: 'get',
  path: `${BASE}/files/{fileId}/history`,
  tags: ['Files'],
  summary: 'Read stage transition history for a file',
  request: { params: FileParamsSchema },
  responses: { 200: json(FileStageHistoryListDtoSchema, 'File stage history'), ...errors },
});

const getWorkflowRoute = createRoute({
  method: 'get',
  path: `${BASE}/modules/ops_files/workflow`,
  tags: ['Files'],
  summary: 'Read stages, allowed transitions, and stage required fields for an office',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(FileWorkflowDtoSchema, 'File workflow configuration'), ...errors },
});

const createStageRoute = createRoute({
  method: 'post',
  path: `${BASE}/modules/ops_files/stages`,
  tags: ['Files'],
  summary: 'Create a file workflow stage',
  request: { params: OfficeParamsSchema, body: body(CreateFileStageRequestSchema) },
  responses: { 201: json(FileStageDtoSchema, 'Stage created'), ...errors },
});

const updateStageRoute = createRoute({
  method: 'patch',
  path: `${BASE}/modules/ops_files/stages/{stageId}`,
  tags: ['Files'],
  summary: 'Rename or recolor a file workflow stage',
  request: { params: StageParamsSchema, body: body(UpdateFileStageRequestSchema) },
  responses: { 200: json(FileStageDtoSchema, 'Stage updated'), ...errors },
});

const reorderStagesRoute = createRoute({
  method: 'put',
  path: `${BASE}/modules/ops_files/stages/reorder`,
  tags: ['Files'],
  summary: 'Reorder active file workflow stages',
  request: { params: OfficeParamsSchema, body: body(ReorderFileStagesRequestSchema) },
  responses: { 200: json(z.array(FileStageDtoSchema), 'Reordered stages'), ...errors },
});

const retireStageRoute = createRoute({
  method: 'delete',
  path: `${BASE}/modules/ops_files/stages/{stageId}`,
  tags: ['Files'],
  summary: 'Retire an unused file workflow stage',
  request: { params: StageParamsSchema },
  responses: { 200: json(FileStageDtoSchema, 'Stage retired'), ...errors },
});

const replaceTransitionsRoute = createRoute({
  method: 'put',
  path: `${BASE}/modules/ops_files/transitions`,
  tags: ['Files'],
  summary: 'Replace allowed stage transitions for an office',
  request: { params: OfficeParamsSchema, body: body(ReplaceFileStageTransitionsRequestSchema) },
  responses: { 200: json(z.array(FileStageTransitionDtoSchema), 'Transitions updated'), ...errors },
});

const setRequiredFieldsRoute = createRoute({
  method: 'put',
  path: `${BASE}/modules/ops_files/stages/{stageId}/required-fields`,
  tags: ['Files'],
  summary: 'Set required custom fields for entering a file stage',
  request: { params: StageParamsSchema, body: body(SetStageRequiredFieldsRequestSchema) },
  responses: {
    200: json(z.array(FileStageRequiredFieldDtoSchema), 'Required fields updated'),
    ...errors,
  },
});

export interface FilesRouterDeps {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly getWorkflow: GetFileWorkflowUseCase;
  readonly createStage: CreateFileStageUseCase;
  readonly updateStage: UpdateFileStageUseCase;
  readonly reorderStages: ReorderFileStagesUseCase;
  readonly retireStage: RetireFileStageUseCase;
  readonly replaceTransitions: ReplaceFileStageTransitionsUseCase;
  readonly setStageRequiredFields: SetStageRequiredFieldsUseCase;
  readonly sectionAccess: OfficeSectionAccessPort;
  readonly listFiles: ListFilesUseCase;
  readonly getFile: GetFileUseCase;
  readonly createFile: CreateFileUseCase;
  readonly updateFile: UpdateFileUseCase;
  readonly moveFileStage: MoveFileStageUseCase;
  readonly completeFile: CompleteFileUseCase;
  readonly cancelFile: CancelFileUseCase;
  readonly archiveFile: ArchiveFileUseCase;
  readonly listFileHistory: ListFileHistoryUseCase;
}

export function createFilesRouter(deps: FilesRouterDeps) {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  const guard = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    ...permissions: readonly Permission[]
  ) => {
    router.on(method, `${HonoBASE}${path}`, async (c, next) => {
      const parsed = OfficeParamsSchema.safeParse(c.req.param());
      if (!parsed.success) return next();
      const scope = () =>
        ({
          kind: 'office',
          tenantId: asTenantId(parsed.data.tenantId),
          officeId: asOfficeId(parsed.data.officeId),
        }) as const;

      let lastError: unknown;
      for (let i = 0; i < permissions.length; i++) {
        const perm = permissions[i];
        if (!perm) continue;
        const authorize = createAuthorizeActorMiddleware(
          deps.authorizationEngine,
          deps.actorSessionResolver,
          scope,
          perm,
        );
        try {
          let authorized = false;
          await authorize(c, async () => {
            authorized = true;
          });
          if (authorized) {
            return next();
          }
          return;
        } catch (error) {
          if (
            error instanceof ForbiddenError &&
            error.code === 'FORBIDDEN' &&
            i < permissions.length - 1
          ) {
            lastError = error;
            continue;
          }
          throw error;
        }
      }
      throw lastError;
    });
  };

  guard('GET', '/files', PERMISSIONS.OFFICE_OPS_FILE_READ);
  guard('POST', '/files', PERMISSIONS.OFFICE_OPS_FILE_CREATE);
  guard('GET', '/files/:fileId', PERMISSIONS.OFFICE_OPS_FILE_READ);
  guard('PATCH', '/files/:fileId', PERMISSIONS.OFFICE_OPS_FILE_UPDATE);
  guard('POST', '/files/:fileId/move-stage', PERMISSIONS.OFFICE_OPS_FILE_ADVANCE_STAGE);
  guard('POST', '/files/:fileId/complete', PERMISSIONS.OFFICE_OPS_FILE_COMPLETE);
  guard('POST', '/files/:fileId/cancel', PERMISSIONS.OFFICE_OPS_FILE_CANCEL);
  guard('POST', '/files/:fileId/archive', PERMISSIONS.OFFICE_OPS_FILE_ARCHIVE);
  guard('GET', '/files/:fileId/history', PERMISSIONS.OFFICE_OPS_FILE_READ);

  guard(
    'GET',
    '/modules/ops_files/workflow',
    PERMISSIONS.OFFICE_OPS_FILE_READ,
    PERMISSIONS.OFFICE_OPS_FILE_STAGES_CONFIGURE,
  );
  const guardStageSection = (method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string) => {
    router.on(method, `${HonoBASE}${path}`, async (c, next) => {
      const parsed = OfficeParamsSchema.safeParse(c.req.param());
      if (!parsed.success) return next();
      await deps.sectionAccess.assertSectionEditable(parsed.data, 'ops_files', 'stages');
      return next();
    });
  };

  guard('POST', '/modules/ops_files/stages', PERMISSIONS.OFFICE_OPS_FILE_STAGES_CONFIGURE);
  guardStageSection('POST', '/modules/ops_files/stages');
  guard(
    'PATCH',
    '/modules/ops_files/stages/:stageId',
    PERMISSIONS.OFFICE_OPS_FILE_STAGES_CONFIGURE,
  );
  guardStageSection('PATCH', '/modules/ops_files/stages/:stageId');
  guard('PUT', '/modules/ops_files/stages/reorder', PERMISSIONS.OFFICE_OPS_FILE_STAGES_CONFIGURE);
  guardStageSection('PUT', '/modules/ops_files/stages/reorder');
  guard(
    'DELETE',
    '/modules/ops_files/stages/:stageId',
    PERMISSIONS.OFFICE_OPS_FILE_STAGES_CONFIGURE,
  );
  guardStageSection('DELETE', '/modules/ops_files/stages/:stageId');
  guard('PUT', '/modules/ops_files/transitions', PERMISSIONS.OFFICE_OPS_FILE_STAGES_CONFIGURE);
  guardStageSection('PUT', '/modules/ops_files/transitions');
  guard(
    'PUT',
    '/modules/ops_files/stages/:stageId/required-fields',
    PERMISSIONS.OFFICE_OPS_FILE_STAGES_CONFIGURE,
  );
  guardStageSection('PUT', '/modules/ops_files/stages/:stageId/required-fields');

  router.openapi(listFilesRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const query = c.req.valid('query');
    return c.json(await deps.listFiles.execute({ decision, query }), 200);
  });

  router.openapi(createFileRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const request = c.req.valid('json');
    return c.json(await deps.createFile.execute({ decision, request }), 201);
  });

  router.openapi(getFileRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const { fileId } = c.req.valid('param');
    return c.json(await deps.getFile.execute({ decision, fileId }), 200);
  });

  router.openapi(updateFileRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const { fileId } = c.req.valid('param');
    const request = c.req.valid('json');
    return c.json(await deps.updateFile.execute({ decision, fileId, request }), 200);
  });

  router.openapi(moveFileStageRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const { fileId } = c.req.valid('param');
    const request = c.req.valid('json');
    return c.json(await deps.moveFileStage.execute({ decision, fileId, request }), 200);
  });

  router.openapi(completeFileRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const { fileId } = c.req.valid('param');
    return c.json(await deps.completeFile.execute({ decision, fileId }), 200);
  });

  router.openapi(cancelFileRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const { fileId } = c.req.valid('param');
    return c.json(await deps.cancelFile.execute({ decision, fileId }), 200);
  });

  router.openapi(archiveFileRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const { fileId } = c.req.valid('param');
    return c.json(await deps.archiveFile.execute({ decision, fileId }), 200);
  });

  router.openapi(listFileHistoryRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const { fileId } = c.req.valid('param');
    return c.json(await deps.listFileHistory.execute({ decision, fileId }), 200);
  });

  router.openapi(getWorkflowRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    return c.json(await deps.getWorkflow.execute({ decision }), 200);
  });

  router.openapi(createStageRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const request = c.req.valid('json');
    return c.json(await deps.createStage.execute({ decision, request }), 201);
  });

  router.openapi(updateStageRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const { stageId } = c.req.valid('param');
    const request = c.req.valid('json');
    return c.json(await deps.updateStage.execute({ decision, stageId, request }), 200);
  });

  router.openapi(reorderStagesRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const request = c.req.valid('json');
    return c.json(await deps.reorderStages.execute({ decision, request }), 200);
  });

  router.openapi(retireStageRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const { stageId } = c.req.valid('param');
    return c.json(await deps.retireStage.execute({ decision, stageId }), 200);
  });

  router.openapi(replaceTransitionsRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const request = c.req.valid('json');
    return c.json(await deps.replaceTransitions.execute({ decision, request }), 200);
  });

  router.openapi(setRequiredFieldsRoute, async (c) => {
    const decision = c.get('authzDecision') as FilesOfficeDecision;
    const { stageId } = c.req.valid('param');
    const request = c.req.valid('json');
    return c.json(await deps.setStageRequiredFields.execute({ decision, stageId, request }), 200);
  });

  return router;
}
