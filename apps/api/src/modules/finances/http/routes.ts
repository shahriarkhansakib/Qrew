import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  AdjustLedgerRequestSchema,
  ApiErrorSchema,
  ApplyCreditRequestSchema,
  LedgerEntryDtoSchema,
  LedgerStatementDtoSchema,
  LedgerStatementQuerySchema,
  PaymentResultDtoSchema,
  RecordPaymentRequestSchema,
  UuidV7Schema,
  VoidPaymentRequestSchema,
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
  AdjustLedgerUseCase,
  ApplyCreditUseCase,
  GetClientLedgerUseCase,
  OfficeDecision,
  PaymentResult,
  RecordPaymentUseCase,
  VoidPaymentUseCase,
} from '../application/ledger.js';
import type { LedgerEntryView, PaymentRecord } from '../domain/ledger.js';

const PREFIX = '/api/v1/tenants/{tenantId}/offices/{officeId}/finances';

const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });
const ClientParamsSchema = OfficeParamsSchema.extend({ clientId: UuidV7Schema });
const PaymentParamsSchema = OfficeParamsSchema.extend({ paymentId: UuidV7Schema });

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

const statementRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/clients/{clientId}/ledger`,
  tags: ['Finances'],
  summary: 'Read a client ledger: statement, balance and available credit',
  request: { params: ClientParamsSchema, query: LedgerStatementQuerySchema },
  responses: { 200: json(LedgerStatementDtoSchema, 'A page of the statement'), ...errors },
});

const recordPaymentRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/clients/{clientId}/payments`,
  tags: ['Finances'],
  summary: 'Record a payment received from a client',
  request: { params: ClientParamsSchema, body: body(RecordPaymentRequestSchema) },
  responses: { 201: json(PaymentResultDtoSchema, 'Payment recorded'), ...errors },
});

const voidPaymentRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/payments/{paymentId}/void`,
  tags: ['Finances'],
  summary: 'Void a payment with a reversing ledger entry',
  request: { params: PaymentParamsSchema, body: body(VoidPaymentRequestSchema) },
  responses: { 200: json(PaymentResultDtoSchema, 'Payment voided'), ...errors },
});

const applyCreditRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/clients/{clientId}/credit/apply`,
  tags: ['Finances'],
  summary: 'Set aside client credit (matching to invoices comes later)',
  request: { params: ClientParamsSchema, body: body(ApplyCreditRequestSchema) },
  responses: { 201: json(LedgerEntryDtoSchema, 'Credit applied'), ...errors },
});

const adjustRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/clients/{clientId}/adjustments`,
  tags: ['Finances'],
  summary: 'Post a manual ledger adjustment with a reason',
  request: { params: ClientParamsSchema, body: body(AdjustLedgerRequestSchema) },
  responses: { 201: json(LedgerEntryDtoSchema, 'Adjustment posted'), ...errors },
});

function toPaymentDto(payment: PaymentRecord) {
  return {
    ...payment,
    createdAt: payment.createdAt.toISOString(),
    voidedAt: payment.voidedAt?.toISOString() ?? null,
  };
}

function toEntryDto(entry: LedgerEntryView) {
  return { ...entry, createdAt: entry.createdAt.toISOString() };
}

function toPaymentResultDto({ payment, entry }: PaymentResult) {
  return { payment: toPaymentDto(payment), entry: toEntryDto(entry) };
}

export interface FinancesRouterDeps {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly officeModuleRepo: Pick<OfficeModuleRepositoryPort, 'isModuleEnabled'>;
  readonly getClientLedger: GetClientLedgerUseCase;
  readonly recordPayment: RecordPaymentUseCase;
  readonly voidPayment: VoidPaymentUseCase;
  readonly applyCredit: ApplyCreditUseCase;
  readonly adjustLedger: AdjustLedgerUseCase;
}

export function createFinancesRouter(
  deps: FinancesRouterDeps,
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });
  const requireFinances = createRequireModule(deps.officeModuleRepo)('finances');

  /** Office-scope permission, then the module gate. Malformed ids fall through to a 422. */
  const guard = (method: 'GET' | 'POST', path: string, permission: Permission) => {
    router.on(
      method,
      `/api/v1/tenants/:tenantId/offices/:officeId/finances${path}`,
      async (c, next) => {
        const parsed = OfficeParamsSchema.safeParse(c.req.param());
        if (!parsed.success) return next();
        const authorize = createAuthorizeActorMiddleware(
          deps.authorizationEngine,
          deps.actorSessionResolver,
          () =>
            ({
              kind: 'office',
              tenantId: asTenantId(parsed.data.tenantId),
              officeId: asOfficeId(parsed.data.officeId),
            }) as const,
          permission,
        );
        return authorize(c, async () => {
          await requireFinances(c, next);
        });
      },
    );
  };

  guard('GET', '/clients/:clientId/ledger', PERMISSIONS.OFFICE_FINANCE_LEDGER_READ);
  guard('POST', '/clients/:clientId/payments', PERMISSIONS.OFFICE_FINANCE_LEDGER_RECORD_PAYMENT);
  guard('POST', '/payments/:paymentId/void', PERMISSIONS.OFFICE_FINANCE_LEDGER_VOID_PAYMENT);
  guard('POST', '/clients/:clientId/credit/apply', PERMISSIONS.OFFICE_FINANCE_LEDGER_APPLY_CREDIT);
  guard('POST', '/clients/:clientId/adjustments', PERMISSIONS.OFFICE_FINANCE_LEDGER_ADJUST);

  router.openapi(statementRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { clientId } = c.req.valid('param');
    const query = c.req.valid('query');
    const { entries, totalItems, ...balances } = await deps.getClientLedger.execute({
      decision,
      clientId,
      query,
    });
    return c.json(
      {
        clientId,
        ...balances,
        items: entries.map(toEntryDto),
        meta: {
          page: query.page,
          pageSize: query.pageSize,
          totalItems,
          totalPages: Math.ceil(totalItems / query.pageSize),
        },
      },
      200,
    );
  });

  router.openapi(recordPaymentRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { clientId } = c.req.valid('param');
    const payment = c.req.valid('json');
    const result = await deps.recordPayment.execute({ decision, clientId, payment });
    return c.json(toPaymentResultDto(result), 201);
  });

  router.openapi(voidPaymentRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { paymentId } = c.req.valid('param');
    const request = c.req.valid('json');
    const result = await deps.voidPayment.execute({ decision, paymentId, void: request });
    return c.json(toPaymentResultDto(result), 200);
  });

  router.openapi(applyCreditRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { clientId } = c.req.valid('param');
    const credit = c.req.valid('json');
    const entry = await deps.applyCredit.execute({ decision, clientId, credit });
    return c.json(toEntryDto(entry), 201);
  });

  router.openapi(adjustRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { clientId } = c.req.valid('param');
    const adjustment = c.req.valid('json');
    const entry = await deps.adjustLedger.execute({ decision, clientId, adjustment });
    return c.json(toEntryDto(entry), 201);
  });

  return router;
}
