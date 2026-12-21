import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  ApplyInvoiceTemplateUpgradeRequestSchema,
  CreateInvoiceRequestSchema,
  CreateInvoiceRevisionRequestSchema,
  InvoiceDtoSchema,
  InvoiceListDtoSchema,
  InvoicePdfQuerySchema,
  InvoicePreviewDtoSchema,
  InvoiceRevisionDtoSchema,
  InvoiceRevisionListDtoSchema,
  InvoiceRevisionPreviewDtoSchema,
  InvoiceTemplateUpgradeDtoSchema,
  IssueInvoiceRequestSchema,
  ListInvoicesQuerySchema,
  PreviewInvoiceRevisionRequestSchema,
  UpdateInvoiceRequestSchema,
  UuidV7Schema,
  VoidInvoiceRequestSchema,
} from '@qrew/contracts';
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
import { createRequireModule } from '../../commerce/index.js';
import type { OfficeModuleRepositoryPort } from '../../tenancy/index.js';
import type { ExportInvoicePdfUseCase } from '../application/export.js';
import type {
  ApplyTemplateUpgradeUseCase,
  CreateInvoiceUseCase,
  GetInvoiceUseCase,
  GetTemplateUpgradeUseCase,
  InvoiceOfficeDecision,
  ListInvoicesUseCase,
  PreviewInvoiceUseCase,
  UpdateInvoiceUseCase,
} from '../application/invoices.js';
import type { IssueInvoiceUseCase, VoidInvoiceUseCase } from '../application/issue.js';
import type {
  CreateInvoiceRevisionUseCase,
  GetInvoiceRevisionUseCase,
  ListInvoiceRevisionsUseCase,
  PreviewInvoiceRevisionUseCase,
} from '../application/revisions.js';

const BASE = '/api/v1/tenants/{tenantId}/offices/{officeId}';
const HonoBASE = '/api/v1/tenants/:tenantId/offices/:officeId';

const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });
const InvoiceParamsSchema = OfficeParamsSchema.extend({ invoiceId: UuidV7Schema });

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { 'application/json': { schema } },
  description,
});

const body = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { 'application/json': { schema } },
});

const RevisionParamsSchema = InvoiceParamsSchema.extend({
  revisionNo: z.coerce.number().int().min(0),
});

const errors = {
  401: json(ApiErrorSchema, 'Unauthorized'),
  403: json(ApiErrorSchema, 'Forbidden'),
  404: json(ApiErrorSchema, 'Not found'),
  409: json(ApiErrorSchema, 'Conflict'),
  422: json(ApiErrorSchema, 'Validation error'),
};

const listRoute = createRoute({
  method: 'get',
  path: `${BASE}/invoices`,
  tags: ['Invoices'],
  summary: 'List and search invoices in an office',
  request: { params: OfficeParamsSchema, query: ListInvoicesQuerySchema },
  responses: { 200: json(InvoiceListDtoSchema, 'A page of invoices'), ...errors },
});

const createInvoiceRoute = createRoute({
  method: 'post',
  path: `${BASE}/invoices`,
  tags: ['Invoices'],
  summary: 'Create a draft from the latest published version of a template',
  request: { params: OfficeParamsSchema, body: body(CreateInvoiceRequestSchema) },
  responses: { 201: json(InvoiceDtoSchema, 'Draft created'), ...errors },
});

const getRoute = createRoute({
  method: 'get',
  path: `${BASE}/invoices/{invoiceId}`,
  tags: ['Invoices'],
  summary: 'Get an invoice with its computed totals',
  request: { params: InvoiceParamsSchema },
  responses: { 200: json(InvoiceDtoSchema, 'Invoice'), ...errors },
});

const updateRoute = createRoute({
  method: 'put',
  path: `${BASE}/invoices/{invoiceId}`,
  tags: ['Invoices'],
  summary: 'Save a draft; each kind of change needs its own permission',
  request: { params: InvoiceParamsSchema, body: body(UpdateInvoiceRequestSchema) },
  responses: { 200: json(InvoiceDtoSchema, 'Draft saved'), ...errors },
});

const previewRoute = createRoute({
  method: 'post',
  path: `${BASE}/invoices/{invoiceId}/preview`,
  tags: ['Invoices'],
  summary: 'Compute a draft as submitted without saving it',
  request: { params: InvoiceParamsSchema, body: body(UpdateInvoiceRequestSchema) },
  responses: { 200: json(InvoicePreviewDtoSchema, 'Computed draft'), ...errors },
});

const getUpgradeRoute = createRoute({
  method: 'get',
  path: `${BASE}/invoices/{invoiceId}/template-upgrade`,
  tags: ['Invoices'],
  summary: 'Show what moving a draft to the latest template version would change',
  request: { params: InvoiceParamsSchema },
  responses: { 200: json(InvoiceTemplateUpgradeDtoSchema, 'Upgrade preview'), ...errors },
});

const applyUpgradeRoute = createRoute({
  method: 'post',
  path: `${BASE}/invoices/{invoiceId}/template-upgrade`,
  tags: ['Invoices'],
  summary: 'Move a draft to the latest template version',
  request: { params: InvoiceParamsSchema, body: body(ApplyInvoiceTemplateUpgradeRequestSchema) },
  responses: { 200: json(InvoiceDtoSchema, 'Draft upgraded'), ...errors },
});

const issueRoute = createRoute({
  method: 'post',
  path: `${BASE}/invoices/{invoiceId}/issue`,
  tags: ['Invoices'],
  summary: 'Issue a draft: number it, freeze it and charge the client',
  request: { params: InvoiceParamsSchema, body: body(IssueInvoiceRequestSchema) },
  responses: { 200: json(InvoiceDtoSchema, 'Invoice issued'), ...errors },
});

const voidRoute = createRoute({
  method: 'post',
  path: `${BASE}/invoices/{invoiceId}/void`,
  tags: ['Invoices'],
  summary: 'Void a draft or issued invoice for good',
  request: { params: InvoiceParamsSchema, body: body(VoidInvoiceRequestSchema) },
  responses: { 200: json(InvoiceDtoSchema, 'Invoice voided'), ...errors },
});

const previewRevisionRoute = createRoute({
  method: 'post',
  path: `${BASE}/invoices/{invoiceId}/revisions/preview`,
  tags: ['Invoices'],
  summary: 'Show what a revision would change without saving it',
  request: { params: InvoiceParamsSchema, body: body(PreviewInvoiceRevisionRequestSchema) },
  responses: { 200: json(InvoiceRevisionPreviewDtoSchema, 'Revision preview'), ...errors },
});

const createRevisionRoute = createRoute({
  method: 'post',
  path: `${BASE}/invoices/{invoiceId}/revisions`,
  tags: ['Invoices'],
  summary: 'Revise an issued invoice',
  request: { params: InvoiceParamsSchema, body: body(CreateInvoiceRevisionRequestSchema) },
  responses: { 201: json(InvoiceDtoSchema, 'Revision saved'), ...errors },
});

const listRevisionsRoute = createRoute({
  method: 'get',
  path: `${BASE}/invoices/{invoiceId}/revisions`,
  tags: ['Invoices'],
  summary: 'List the revisions of an invoice, oldest first',
  request: { params: InvoiceParamsSchema },
  responses: { 200: json(InvoiceRevisionListDtoSchema, 'Revisions'), ...errors },
});

const getRevisionRoute = createRoute({
  method: 'get',
  path: `${BASE}/invoices/{invoiceId}/revisions/{revisionNo}`,
  tags: ['Invoices'],
  summary: 'Read one revision as it was saved',
  request: { params: RevisionParamsSchema },
  responses: { 200: json(InvoiceRevisionDtoSchema, 'Revision'), ...errors },
});

const pdfRoute = createRoute({
  method: 'get',
  path: `${BASE}/invoices/{invoiceId}/pdf`,
  tags: ['Invoices'],
  summary: 'Download the invoice, or one of its revisions, as a PDF',
  request: { params: InvoiceParamsSchema, query: InvoicePdfQuerySchema },
  responses: {
    200: {
      content: { 'application/pdf': { schema: z.string().openapi({ format: 'binary' }) } },
      description: 'PDF file',
    },
    ...errors,
  },
});

/** The number is the file name; `filename*` carries one outside ASCII. */
const attachment = (filename: string) =>
  `attachment; filename="${filename.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`;

export interface InvoicesRouterDeps {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly officeModuleRepo: Pick<OfficeModuleRepositoryPort, 'isModuleEnabled'>;
  readonly listInvoices: ListInvoicesUseCase;
  readonly getInvoice: GetInvoiceUseCase;
  readonly createInvoice: CreateInvoiceUseCase;
  readonly updateInvoice: UpdateInvoiceUseCase;
  readonly previewInvoice: PreviewInvoiceUseCase;
  readonly getTemplateUpgrade: GetTemplateUpgradeUseCase;
  readonly applyTemplateUpgrade: ApplyTemplateUpgradeUseCase;
  readonly issueInvoice: IssueInvoiceUseCase;
  readonly voidInvoice: VoidInvoiceUseCase;
  readonly previewRevision: PreviewInvoiceRevisionUseCase;
  readonly createRevision: CreateInvoiceRevisionUseCase;
  readonly listRevisions: ListInvoiceRevisionsUseCase;
  readonly getRevision: GetInvoiceRevisionUseCase;
  readonly exportPdf: ExportInvoicePdfUseCase;
}

export function createInvoicesRouter(deps: InvoicesRouterDeps) {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  const requireInvoices = createRequireModule(deps.officeModuleRepo)('invoices');

  const guard = (method: 'GET' | 'POST' | 'PUT', path: string, permission: Permission) => {
    router.on(method, `${HonoBASE}${path}`, async (c, next) => {
      const parsed = OfficeParamsSchema.safeParse(c.req.param());
      if (!parsed.success) return next();
      const authorize = createAuthorizeActorMiddleware(
        deps.authorizationEngine,
        deps.actorSessionResolver,
        () => ({
          kind: 'office' as const,
          tenantId: asTenantId(parsed.data.tenantId),
          officeId: asOfficeId(parsed.data.officeId),
        }),
        permission,
      );
      let authorized = false;
      await authorize(c, async () => {
        authorized = true;
      });
      return authorized ? requireInvoices(c, next) : undefined;
    });
  };

  guard('GET', '/invoices', PERMISSIONS.OFFICE_INVOICE_READ);
  guard('POST', '/invoices', PERMISSIONS.OFFICE_INVOICE_GENERAL_CREATE);
  guard('GET', '/invoices/:invoiceId', PERMISSIONS.OFFICE_INVOICE_READ);
  guard('PUT', '/invoices/:invoiceId', PERMISSIONS.OFFICE_INVOICE_GENERAL_UPDATE);
  guard('POST', '/invoices/:invoiceId/preview', PERMISSIONS.OFFICE_INVOICE_READ);
  guard('GET', '/invoices/:invoiceId/template-upgrade', PERMISSIONS.OFFICE_INVOICE_GENERAL_UPDATE);
  guard('POST', '/invoices/:invoiceId/template-upgrade', PERMISSIONS.OFFICE_INVOICE_GENERAL_UPDATE);

  const revise = PERMISSIONS.OFFICE_INVOICE_GENERAL_REVISE_VALUES;
  guard('POST', '/invoices/:invoiceId/issue', PERMISSIONS.OFFICE_INVOICE_GENERAL_ISSUE);
  guard('POST', '/invoices/:invoiceId/void', PERMISSIONS.OFFICE_INVOICE_GENERAL_VOID);
  guard('POST', '/invoices/:invoiceId/revisions/preview', revise);
  guard('POST', '/invoices/:invoiceId/revisions', revise);
  guard('GET', '/invoices/:invoiceId/revisions', PERMISSIONS.OFFICE_INVOICE_READ);
  guard('GET', '/invoices/:invoiceId/revisions/:revisionNo', PERMISSIONS.OFFICE_INVOICE_READ);
  guard('GET', '/invoices/:invoiceId/pdf', PERMISSIONS.OFFICE_INVOICE_EXPORT);

  /** Asks the engine for a further key, for the actor already authorized on this request. */
  const permissionCheck =
    (actor: AuthzEnvVariables['actor'], { scope }: InvoiceOfficeDecision) =>
    async (permission: Permission) => {
      await deps.authorizationEngine.authorize({ actor, scope, permission });
    };

  router.openapi(listRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const query = c.req.valid('query');
    return c.json(await deps.listInvoices.execute({ decision, query }), 200);
  });

  router.openapi(createInvoiceRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const request = c.req.valid('json');
    return c.json(await deps.createInvoice.execute({ decision, request }), 201);
  });

  router.openapi(getRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const { invoiceId } = c.req.valid('param');
    return c.json(await deps.getInvoice.execute({ decision, invoiceId }), 200);
  });

  router.openapi(updateRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const { invoiceId } = c.req.valid('param');
    const request = c.req.valid('json');
    return c.json(
      await deps.updateInvoice.execute({
        decision,
        invoiceId,
        request,
        requirePermission: permissionCheck(c.get('actor'), decision),
      }),
      200,
    );
  });

  router.openapi(previewRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const { invoiceId } = c.req.valid('param');
    const request = c.req.valid('json');
    const requirePermission = permissionCheck(c.get('actor'), decision);
    return c.json(
      await deps.previewInvoice.execute({ decision, invoiceId, request, requirePermission }),
      200,
    );
  });

  router.openapi(getUpgradeRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const { invoiceId } = c.req.valid('param');
    return c.json(await deps.getTemplateUpgrade.execute({ decision, invoiceId }), 200);
  });

  router.openapi(applyUpgradeRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const { invoiceId } = c.req.valid('param');
    const request = c.req.valid('json');
    return c.json(await deps.applyTemplateUpgrade.execute({ decision, invoiceId, request }), 200);
  });

  router.openapi(issueRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const { invoiceId } = c.req.valid('param');
    const request = c.req.valid('json');
    return c.json(await deps.issueInvoice.execute({ decision, invoiceId, request }), 200);
  });

  router.openapi(voidRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const { invoiceId } = c.req.valid('param');
    const request = c.req.valid('json');
    return c.json(await deps.voidInvoice.execute({ decision, invoiceId, request }), 200);
  });

  router.openapi(previewRevisionRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const { invoiceId } = c.req.valid('param');
    const request = c.req.valid('json');
    const requirePermission = permissionCheck(c.get('actor'), decision);
    return c.json(
      await deps.previewRevision.execute({ decision, invoiceId, request, requirePermission }),
      200,
    );
  });

  router.openapi(createRevisionRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const { invoiceId } = c.req.valid('param');
    const request = c.req.valid('json');
    const requirePermission = permissionCheck(c.get('actor'), decision);
    return c.json(
      await deps.createRevision.execute({ decision, invoiceId, request, requirePermission }),
      201,
    );
  });

  router.openapi(listRevisionsRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const { invoiceId } = c.req.valid('param');
    return c.json(await deps.listRevisions.execute({ decision, invoiceId }), 200);
  });

  router.openapi(getRevisionRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const { invoiceId, revisionNo } = c.req.valid('param');
    return c.json(await deps.getRevision.execute({ decision, invoiceId, revisionNo }), 200);
  });

  router.openapi(pdfRoute, async (c) => {
    const decision = c.get('authzDecision') as InvoiceOfficeDecision;
    const { invoiceId } = c.req.valid('param');
    const { revision } = c.req.valid('query');
    const pdf = await deps.exportPdf.execute({ decision, invoiceId, revision });
    return c.body(new Uint8Array(pdf.bytes), 200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': attachment(pdf.filename),
      'Cache-Control': 'private, no-store',
    });
  });

  return router;
}
