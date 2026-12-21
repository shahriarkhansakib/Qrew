import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  ApplyInvoiceTemplateUpgradeRequestSchema,
  CreateInvoiceRequestSchema,
  InvoiceDtoSchema,
  InvoiceListDtoSchema,
  InvoicePreviewDtoSchema,
  InvoiceTemplateUpgradeDtoSchema,
  ListInvoicesQuerySchema,
  UpdateInvoiceRequestSchema,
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
  PERMISSIONS,
  type Permission,
} from '../../authz/index.js';
import { createRequireModule } from '../../commerce/index.js';
import type { OfficeModuleRepositoryPort } from '../../tenancy/index.js';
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

  return router;
}
