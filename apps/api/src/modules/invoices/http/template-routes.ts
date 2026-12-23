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
import type { InvoiceSeriesService } from '../application/series.js';
import type { InvoiceOfficeDecision, InvoiceTemplatesService } from '../application/templates.js';

const BASE = '/api/v1/tenants/{tenantId}/offices/{officeId}/invoice-templates';
const HonoBASE = '/api/v1/tenants/:tenantId/offices/:officeId/invoice-templates';

const SERIES_BASE = '/api/v1/tenants/{tenantId}/offices/{officeId}/invoice-number-series';
const HONO_SERIES_BASE = '/api/v1/tenants/:tenantId/offices/:officeId/invoice-number-series';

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

const tags = ['Invoice templates'];

const listRoute = createRoute({
  method: 'get',
  path: BASE,
  tags,
  summary: 'List the invoice templates of an office, archived ones included',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(InvoiceTemplateListDtoSchema, 'Templates'), ...errors },
});

const createTemplateRoute = createRoute({
  method: 'post',
  path: BASE,
  tags,
  summary: 'Create a blank template, or copy `sourceTemplateId`',
  request: { params: OfficeParamsSchema, body: body(CreateInvoiceTemplateRequestSchema) },
  responses: { 201: json(InvoiceTemplateDtoSchema, 'Template created'), ...errors },
});

const getRoute = createRoute({
  method: 'get',
  path: `${BASE}/{templateId}`,
  tags,
  summary: 'Get a template with its working draft and formula problems',
  request: { params: TemplateParamsSchema },
  responses: { 200: json(InvoiceTemplateDtoSchema, 'Template'), ...errors },
});

const updateRoute = createRoute({
  method: 'patch',
  path: `${BASE}/{templateId}`,
  tags,
  summary: 'Change name, description, code, default terms or the default flag',
  request: { params: TemplateParamsSchema, body: body(UpdateInvoiceTemplateRequestSchema) },
  responses: { 200: json(InvoiceTemplateDtoSchema, 'Template updated'), ...errors },
});

const saveDraftRoute = createRoute({
  method: 'put',
  path: `${BASE}/{templateId}/draft`,
  tags,
  summary: 'Save the working draft; each changed part needs its own permission',
  request: { params: TemplateParamsSchema, body: body(UpdateInvoiceTemplateDraftRequestSchema) },
  responses: { 200: json(InvoiceTemplateDtoSchema, 'Draft saved'), ...errors },
});

const publishRoute = createRoute({
  method: 'post',
  path: `${BASE}/{templateId}/publish`,
  tags,
  summary: 'Freeze the working draft as the next version',
  request: { params: TemplateParamsSchema, body: body(PublishInvoiceTemplateRequestSchema) },
  responses: { 201: json(InvoiceTemplateVersionDtoSchema, 'Published version'), ...errors },
});

const listVersionsRoute = createRoute({
  method: 'get',
  path: `${BASE}/{templateId}/versions`,
  tags,
  summary: 'List published versions, newest first',
  request: { params: TemplateParamsSchema },
  responses: { 200: json(InvoiceTemplateVersionListDtoSchema, 'Versions'), ...errors },
});

const getVersionRoute = createRoute({
  method: 'get',
  path: `${BASE}/{templateId}/versions/{versionNo}`,
  tags,
  summary: 'Get one published version',
  request: { params: VersionParamsSchema },
  responses: { 200: json(InvoiceTemplateVersionDtoSchema, 'Version'), ...errors },
});

const numberingRoute = createRoute({
  method: 'put',
  path: `${BASE}/{templateId}/numbering`,
  tags,
  summary: 'Set the draft and issued number formats; applies at once',
  request: { params: TemplateParamsSchema, body: body(UpdateInvoiceNumberingRequestSchema) },
  responses: { 200: json(InvoiceTemplateDtoSchema, 'Numbering saved'), ...errors },
});

const previewRoute = createRoute({
  method: 'get',
  path: `${BASE}/{templateId}/numbering/preview`,
  tags,
  summary: 'The next draft and issued numbers, without taking them',
  request: { params: TemplateParamsSchema },
  responses: { 200: json(InvoiceNumberPreviewDtoSchema, 'Next numbers'), ...errors },
});

const archiveRoute = createRoute({
  method: 'post',
  path: `${BASE}/{templateId}/archive`,
  tags,
  summary: 'Archive a template; it stops being the default',
  request: { params: TemplateParamsSchema },
  responses: { 200: json(InvoiceTemplateDtoSchema, 'Template archived'), ...errors },
});

const restoreRoute = createRoute({
  method: 'post',
  path: `${BASE}/{templateId}/restore`,
  tags,
  summary: 'Restore an archived template',
  request: { params: TemplateParamsSchema },
  responses: { 200: json(InvoiceTemplateDtoSchema, 'Template restored'), ...errors },
});

const listSeriesRoute = createRoute({
  method: 'get',
  path: SERIES_BASE,
  tags,
  summary: 'List the number series of an office with their next numbers',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(InvoiceSeriesListDtoSchema, 'Number series'), ...errors },
});

const createSeriesRoute = createRoute({
  method: 'post',
  path: SERIES_BASE,
  tags,
  summary: 'Add a number series',
  request: { params: OfficeParamsSchema, body: body(CreateInvoiceSeriesRequestSchema) },
  responses: { 201: json(InvoiceSeriesDtoSchema, 'Series added'), ...errors },
});

const updateSeriesRoute = createRoute({
  method: 'patch',
  path: `${SERIES_BASE}/{seriesId}`,
  tags,
  summary: 'Change a series, its next number included',
  request: { params: SeriesParamsSchema, body: body(UpdateInvoiceSeriesRequestSchema) },
  responses: { 200: json(InvoiceSeriesDtoSchema, 'Series updated'), ...errors },
});

export interface InvoiceTemplatesRouterDeps {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly invoiceTemplates: InvoiceTemplatesService;
  readonly invoiceSeries: InvoiceSeriesService;
}

export function createInvoiceTemplatesRouter(deps: InvoiceTemplatesRouterDeps) {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });
  const service = deps.invoiceTemplates;
  /** The caller needs any one of the permissions, with that permission's module usable. */
  const guard = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    path: string,
    ...permissions: readonly Permission[]
  ) => {
    const full = path.startsWith('/api/') ? path : `${HonoBASE}${path}`;
    router.on(method, full, async (c, next) => {
      const parsed = OfficeParamsSchema.safeParse(c.req.param());
      if (!parsed.success) return next();
      const scope = () =>
        ({
          kind: 'office',
          tenantId: asTenantId(parsed.data.tenantId),
          officeId: asOfficeId(parsed.data.officeId),
        }) as const;

      let denied: ForbiddenError | undefined;
      for (const permission of permissions) {
        const authorize = createAuthorizeActorMiddleware(
          deps.authorizationEngine,
          deps.actorSessionResolver,
          scope,
          permission,
        );
        try {
          let authorized = false;
          await authorize(c, async () => {
            authorized = true;
          });
          return authorized ? next() : undefined;
        } catch (error) {
          const refused =
            error instanceof ForbiddenError &&
            (error.code === 'FORBIDDEN' || error.code === 'MODULE_DISABLED');
          if (!refused) throw error;
          // A switched-off module says more than a missing permission.
          if (!denied || error.code === 'MODULE_DISABLED') denied = error;
        }
      }
      throw denied;
    });
  };

  const read = PERMISSIONS.OFFICE_INVOICE_TEMPLATE_READ;
  // Whoever creates invoices has to pick a template; the list holds no document.
  guard(
    'GET',
    '',
    read,
    PERMISSIONS.OFFICE_INVOICE_GENERAL_CREATE,
    PERMISSIONS.OFFICE_INVOICE_FILE_CREATE,
  );
  guard('POST', '', PERMISSIONS.OFFICE_INVOICE_TEMPLATE_CREATE);
  guard('GET', '/:templateId', read);
  guard('PATCH', '/:templateId', PERMISSIONS.OFFICE_INVOICE_TEMPLATE_LAYOUT);
  guard(
    'PUT',
    '/:templateId/draft',
    PERMISSIONS.OFFICE_INVOICE_TEMPLATE_LAYOUT,
    PERMISSIONS.OFFICE_INVOICE_TEMPLATE_ROWS,
    PERMISSIONS.OFFICE_INVOICE_TEMPLATE_RESERVED_ITEMS,
    PERMISSIONS.OFFICE_INVOICE_TEMPLATE_HEADER_FIELDS,
  );
  guard('POST', '/:templateId/publish', PERMISSIONS.OFFICE_INVOICE_TEMPLATE_PUBLISH);
  guard('GET', '/:templateId/versions', read);
  guard('GET', '/:templateId/versions/:versionNo', read);
  guard('PUT', '/:templateId/numbering', PERMISSIONS.OFFICE_INVOICE_TEMPLATE_NUMBERING);
  guard('GET', '/:templateId/numbering/preview', PERMISSIONS.OFFICE_INVOICE_TEMPLATE_NUMBERING);
  guard('POST', '/:templateId/archive', PERMISSIONS.OFFICE_INVOICE_TEMPLATE_ARCHIVE);
  guard('POST', '/:templateId/restore', PERMISSIONS.OFFICE_INVOICE_TEMPLATE_ARCHIVE);

  const numbering = PERMISSIONS.OFFICE_INVOICE_TEMPLATE_NUMBERING;
  guard('GET', HONO_SERIES_BASE, read, numbering);
  guard('POST', HONO_SERIES_BASE, numbering);
  guard('PATCH', `${HONO_SERIES_BASE}/:seriesId`, numbering);

  const decisionOf = (c: { get(key: 'authzDecision'): unknown }) =>
    c.get('authzDecision') as InvoiceOfficeDecision;

  router.openapi(listRoute, async (c) => c.json(await service.list(decisionOf(c)), 200));

  router.openapi(createTemplateRoute, async (c) =>
    c.json(await service.create(decisionOf(c), c.req.valid('json')), 201),
  );

  router.openapi(getRoute, async (c) =>
    c.json(await service.get(decisionOf(c), c.req.valid('param').templateId), 200),
  );

  router.openapi(updateRoute, async (c) => {
    const decision = decisionOf(c);
    const actor = c.get('actor');
    const { templateId } = c.req.valid('param');
    const request = c.req.valid('json');
    const saved = await service.updateDetails(decision, templateId, request, (permission) =>
      deps.authorizationEngine.authorize({ actor, scope: decision.scope, permission }),
    );
    return c.json(saved, 200);
  });

  router.openapi(listSeriesRoute, async (c) =>
    c.json(await deps.invoiceSeries.list(decisionOf(c)), 200),
  );

  router.openapi(createSeriesRoute, async (c) =>
    c.json(await deps.invoiceSeries.create(decisionOf(c), c.req.valid('json')), 201),
  );

  router.openapi(updateSeriesRoute, async (c) => {
    const { seriesId } = c.req.valid('param');
    const request = c.req.valid('json');
    return c.json(await deps.invoiceSeries.update(decisionOf(c), seriesId, request), 200);
  });

  router.openapi(saveDraftRoute, async (c) => {
    const decision = decisionOf(c);
    const actor = c.get('actor');
    const { templateId } = c.req.valid('param');
    const request = c.req.valid('json');
    const saved = await service.saveDraft(decision, templateId, request, (permission) =>
      deps.authorizationEngine.authorize({ actor, scope: decision.scope, permission }),
    );
    return c.json(saved, 200);
  });

  router.openapi(publishRoute, async (c) => {
    const { templateId } = c.req.valid('param');
    const request = c.req.valid('json');
    return c.json(await service.publish(decisionOf(c), templateId, request), 201);
  });

  router.openapi(listVersionsRoute, async (c) =>
    c.json(await service.listVersions(decisionOf(c), c.req.valid('param').templateId), 200),
  );

  router.openapi(getVersionRoute, async (c) => {
    const { templateId, versionNo } = c.req.valid('param');
    return c.json(await service.getVersion(decisionOf(c), templateId, versionNo), 200);
  });

  router.openapi(numberingRoute, async (c) => {
    const { templateId } = c.req.valid('param');
    const request = c.req.valid('json');
    return c.json(await service.saveNumbering(decisionOf(c), templateId, request), 200);
  });

  router.openapi(previewRoute, async (c) =>
    c.json(await service.previewNumbers(decisionOf(c), c.req.valid('param').templateId), 200),
  );

  router.openapi(archiveRoute, async (c) => {
    const { templateId } = c.req.valid('param');
    return c.json(await service.setStatus(decisionOf(c), templateId, 'archived'), 200);
  });

  router.openapi(restoreRoute, async (c) => {
    const { templateId } = c.req.valid('param');
    return c.json(await service.setStatus(decisionOf(c), templateId, 'active'), 200);
  });

  return router;
}
