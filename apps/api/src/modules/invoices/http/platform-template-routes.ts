import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  CreateInvoiceSeriesRequestSchema,
  CreateInvoiceTemplateRequestSchema,
  InvoiceNumberPreviewDtoSchema,
  InvoiceSeriesDtoSchema,
  InvoiceSeriesListDtoSchema,
  InvoiceTemplateDtoSchema,
  InvoiceTemplateListDtoSchema,
  InvoiceTemplateVersionDtoSchema,
  InvoiceTemplateVersionListDtoSchema,
  PublishInvoiceTemplateRequestSchema,
  UpdateInvoiceNumberingRequestSchema,
  UpdateInvoiceSeriesRequestSchema,
  UpdateInvoiceTemplateDraftRequestSchema,
  UpdateInvoiceTemplateRequestSchema,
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
import type { InvoiceSeriesService } from '../application/series.js';
import type { InvoiceTemplateActor, InvoiceTemplatesService } from '../application/templates.js';

const BASE = '/api/v1/platform/tenants/{tenantId}/offices/{officeId}/invoice-templates';
const HONO_BASE = '/api/v1/platform/tenants/:tenantId/offices/:officeId/invoice-templates';

const SERIES_BASE = '/api/v1/platform/tenants/{tenantId}/offices/{officeId}/invoice-number-series';
const HONO_SERIES_BASE =
  '/api/v1/platform/tenants/:tenantId/offices/:officeId/invoice-number-series';

const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });
const SeriesParamsSchema = OfficeParamsSchema.extend({ seriesId: UuidV7Schema });
const TemplateParamsSchema = OfficeParamsSchema.extend({ templateId: UuidV7Schema });
const VersionParamsSchema = TemplateParamsSchema.extend({
  versionNo: z.coerce.number().int().positive().max(2_147_483_647),
});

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

const listRoute = createRoute({
  method: 'get',
  path: BASE,
  tags,
  summary: 'List the invoice templates of an office (platform admin)',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(InvoiceTemplateListDtoSchema, 'Templates'), ...errors },
});

const createTemplateRoute = createRoute({
  method: 'post',
  path: BASE,
  tags,
  summary: 'Create a blank template or copy sourceTemplateId for an office (platform admin)',
  request: { params: OfficeParamsSchema, body: body(CreateInvoiceTemplateRequestSchema) },
  responses: { 201: json(InvoiceTemplateDtoSchema, 'Template created'), ...errors },
});

const getRoute = createRoute({
  method: 'get',
  path: `${BASE}/{templateId}`,
  tags,
  summary: 'Get an invoice template with its working draft and formula problems (platform admin)',
  request: { params: TemplateParamsSchema },
  responses: { 200: json(InvoiceTemplateDtoSchema, 'Template'), ...errors },
});

const updateRoute = createRoute({
  method: 'patch',
  path: `${BASE}/{templateId}`,
  tags,
  summary:
    'Change template name, description, code, default terms or default flag (platform admin)',
  request: { params: TemplateParamsSchema, body: body(UpdateInvoiceTemplateRequestSchema) },
  responses: { 200: json(InvoiceTemplateDtoSchema, 'Template updated'), ...errors },
});

const saveDraftRoute = createRoute({
  method: 'put',
  path: `${BASE}/{templateId}/draft`,
  tags,
  summary: 'Save the working draft of an invoice template (platform admin)',
  request: { params: TemplateParamsSchema, body: body(UpdateInvoiceTemplateDraftRequestSchema) },
  responses: { 200: json(InvoiceTemplateDtoSchema, 'Draft saved'), ...errors },
});

const publishRoute = createRoute({
  method: 'post',
  path: `${BASE}/{templateId}/publish`,
  tags,
  summary: 'Freeze the working draft as the next version (platform admin)',
  request: { params: TemplateParamsSchema, body: body(PublishInvoiceTemplateRequestSchema) },
  responses: { 201: json(InvoiceTemplateVersionDtoSchema, 'Published version'), ...errors },
});

const listVersionsRoute = createRoute({
  method: 'get',
  path: `${BASE}/{templateId}/versions`,
  tags,
  summary: 'List published versions, newest first (platform admin)',
  request: { params: TemplateParamsSchema },
  responses: { 200: json(InvoiceTemplateVersionListDtoSchema, 'Versions'), ...errors },
});

const getVersionRoute = createRoute({
  method: 'get',
  path: `${BASE}/{templateId}/versions/{versionNo}`,
  tags,
  summary: 'Get one published version (platform admin)',
  request: { params: VersionParamsSchema },
  responses: { 200: json(InvoiceTemplateVersionDtoSchema, 'Version'), ...errors },
});

const numberingRoute = createRoute({
  method: 'put',
  path: `${BASE}/{templateId}/numbering`,
  tags,
  summary: 'Set the draft and issued number formats (platform admin)',
  request: { params: TemplateParamsSchema, body: body(UpdateInvoiceNumberingRequestSchema) },
  responses: { 200: json(InvoiceTemplateDtoSchema, 'Numbering saved'), ...errors },
});

const previewRoute = createRoute({
  method: 'get',
  path: `${BASE}/{templateId}/numbering/preview`,
  tags,
  summary: 'Preview the next draft and issued numbers without taking them (platform admin)',
  request: { params: TemplateParamsSchema },
  responses: { 200: json(InvoiceNumberPreviewDtoSchema, 'Next numbers'), ...errors },
});

const archiveRoute = createRoute({
  method: 'post',
  path: `${BASE}/{templateId}/archive`,
  tags,
  summary: 'Archive a template; it stops being the default (platform admin)',
  request: { params: TemplateParamsSchema },
  responses: { 200: json(InvoiceTemplateDtoSchema, 'Template archived'), ...errors },
});

const restoreRoute = createRoute({
  method: 'post',
  path: `${BASE}/{templateId}/restore`,
  tags,
  summary: 'Restore an archived template (platform admin)',
  request: { params: TemplateParamsSchema },
  responses: { 200: json(InvoiceTemplateDtoSchema, 'Template restored'), ...errors },
});

const listSeriesRoute = createRoute({
  method: 'get',
  path: SERIES_BASE,
  tags,
  summary: 'List the number series of an office (platform admin)',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(InvoiceSeriesListDtoSchema, 'Number series'), ...errors },
});

const createSeriesRoute = createRoute({
  method: 'post',
  path: SERIES_BASE,
  tags,
  summary: 'Add a number series (platform admin)',
  request: { params: OfficeParamsSchema, body: body(CreateInvoiceSeriesRequestSchema) },
  responses: { 201: json(InvoiceSeriesDtoSchema, 'Series added'), ...errors },
});

const updateSeriesRoute = createRoute({
  method: 'patch',
  path: `${SERIES_BASE}/{seriesId}`,
  tags,
  summary: 'Change a number series (platform admin)',
  request: { params: SeriesParamsSchema, body: body(UpdateInvoiceSeriesRequestSchema) },
  responses: { 200: json(InvoiceSeriesDtoSchema, 'Series updated'), ...errors },
});

function toPlatformActor(
  decision: AuthorizationDecision<{ readonly kind: 'platform' }>,
  tenantId: string,
  officeId: string,
): InvoiceTemplateActor {
  return {
    scopeType: 'platform',
    actorUserId: decision.actorUserId,
    actorMembershipId: null,
    scope: { tenantId: asTenantId(tenantId), officeId: asOfficeId(officeId) },
  };
}

export interface PlatformInvoiceTemplatesRouterDeps {
  readonly sessionResolver: Parameters<typeof createRequireAuthMiddleware>[0];
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly officeModuleRepo: Pick<OfficeModuleRepositoryPort, 'findOfficeModuleConfig'>;
  readonly invoiceTemplates: InvoiceTemplatesService;
  readonly invoiceSeries: InvoiceSeriesService;
}

export function createPlatformInvoiceTemplatesRouter(deps: PlatformInvoiceTemplatesRouterDeps) {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });
  const service = deps.invoiceTemplates;
  const requireAuth = createRequireAuthMiddleware(deps.sessionResolver);
  const authorize = (permission: Permission) =>
    createAuthorizeMiddleware(deps.authorizationEngine, () => ({ kind: 'platform' }), permission);
  const requireGranted = createRequireGrantedModule(deps.officeModuleRepo)('invoice_templates');

  const guard = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    path: string,
    permission: Permission,
  ) => {
    router.on(method, `${HONO_BASE}${path}`, requireAuth, authorize(permission), requireGranted);
  };

  const read = PERMISSIONS.PLATFORM_OFFICE_MODULE_READ;
  const update = PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE;

  guard('GET', '', read);
  guard('POST', '', update);
  guard('GET', '/:templateId', read);
  guard('PATCH', '/:templateId', update);
  guard('PUT', '/:templateId/draft', update);
  guard('POST', '/:templateId/publish', update);
  guard('GET', '/:templateId/versions', read);
  guard('GET', '/:templateId/versions/:versionNo', read);
  guard('PUT', '/:templateId/numbering', update);
  guard('GET', '/:templateId/numbering/preview', read);
  guard('POST', '/:templateId/archive', update);
  guard('POST', '/:templateId/restore', update);

  router.on('GET', HONO_SERIES_BASE, requireAuth, authorize(read), requireGranted);
  router.on('POST', HONO_SERIES_BASE, requireAuth, authorize(update), requireGranted);
  router.on(
    'PATCH',
    `${HONO_SERIES_BASE}/:seriesId`,
    requireAuth,
    authorize(update),
    requireGranted,
  );

  const actorOf = (c: { get(key: 'authzDecision'): unknown }, tenantId: string, officeId: string) =>
    toPlatformActor(
      c.get('authzDecision') as AuthorizationDecision<{ readonly kind: 'platform' }>,
      tenantId,
      officeId,
    );

  router.openapi(listRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    return c.json(await service.list(actorOf(c, tenantId, officeId)), 200);
  });

  router.openapi(createTemplateRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    return c.json(await service.create(actorOf(c, tenantId, officeId), c.req.valid('json')), 201);
  });

  router.openapi(getRoute, async (c) => {
    const { tenantId, officeId, templateId } = c.req.valid('param');
    return c.json(await service.get(actorOf(c, tenantId, officeId), templateId), 200);
  });

  router.openapi(updateRoute, async (c) => {
    const { tenantId, officeId, templateId } = c.req.valid('param');
    return c.json(
      await service.updateDetails(
        actorOf(c, tenantId, officeId),
        templateId,
        c.req.valid('json'),
        async () => {},
      ),
      200,
    );
  });

  router.openapi(listSeriesRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    return c.json(await deps.invoiceSeries.list(actorOf(c, tenantId, officeId)), 200);
  });

  router.openapi(createSeriesRoute, async (c) => {
    const { tenantId, officeId } = c.req.valid('param');
    const actor = actorOf(c, tenantId, officeId);
    return c.json(await deps.invoiceSeries.create(actor, c.req.valid('json')), 201);
  });

  router.openapi(updateSeriesRoute, async (c) => {
    const { tenantId, officeId, seriesId } = c.req.valid('param');
    const actor = actorOf(c, tenantId, officeId);
    return c.json(await deps.invoiceSeries.update(actor, seriesId, c.req.valid('json')), 200);
  });

  router.openapi(saveDraftRoute, async (c) => {
    const { tenantId, officeId, templateId } = c.req.valid('param');
    const saved = await service.saveDraft(
      actorOf(c, tenantId, officeId),
      templateId,
      c.req.valid('json'),
      async () => {},
    );
    return c.json(saved, 200);
  });

  router.openapi(publishRoute, async (c) => {
    const { tenantId, officeId, templateId } = c.req.valid('param');
    return c.json(
      await service.publish(actorOf(c, tenantId, officeId), templateId, c.req.valid('json')),
      201,
    );
  });

  router.openapi(listVersionsRoute, async (c) => {
    const { tenantId, officeId, templateId } = c.req.valid('param');
    return c.json(await service.listVersions(actorOf(c, tenantId, officeId), templateId), 200);
  });

  router.openapi(getVersionRoute, async (c) => {
    const { tenantId, officeId, templateId, versionNo } = c.req.valid('param');
    return c.json(
      await service.getVersion(actorOf(c, tenantId, officeId), templateId, versionNo),
      200,
    );
  });

  router.openapi(numberingRoute, async (c) => {
    const { tenantId, officeId, templateId } = c.req.valid('param');
    return c.json(
      await service.saveNumbering(actorOf(c, tenantId, officeId), templateId, c.req.valid('json')),
      200,
    );
  });

  router.openapi(previewRoute, async (c) => {
    const { tenantId, officeId, templateId } = c.req.valid('param');
    return c.json(await service.previewNumbers(actorOf(c, tenantId, officeId), templateId), 200);
  });

  router.openapi(archiveRoute, async (c) => {
    const { tenantId, officeId, templateId } = c.req.valid('param');
    return c.json(
      await service.setStatus(actorOf(c, tenantId, officeId), templateId, 'archived'),
      200,
    );
  });

  router.openapi(restoreRoute, async (c) => {
    const { tenantId, officeId, templateId } = c.req.valid('param');
    return c.json(
      await service.setStatus(actorOf(c, tenantId, officeId), templateId, 'active'),
      200,
    );
  });

  return router;
}
