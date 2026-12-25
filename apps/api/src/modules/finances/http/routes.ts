import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  AdjustLedgerRequestSchema,
  ApiErrorSchema,
  ClientBalanceListDtoSchema,
  CreatePaymentMethodRequestSchema,
  FinanceSummaryDtoSchema,
  GroupTotalListDtoSchema,
  IdempotencyKeySchema,
  LedgerEntryDtoSchema,
  LedgerStatementDtoSchema,
  LedgerStatementQuerySchema,
  ListBalancesQuerySchema,
  ListPaymentsQuerySchema,
  PaymentGroupTotalsQuerySchema,
  PaymentListDtoSchema,
  PaymentMethodDtoSchema,
  PaymentMethodListDtoSchema,
  PaymentResultDtoSchema,
  RecordPaymentRequestSchema,
  RenamePaymentMethodRequestSchema,
  ReorderPaymentMethodsRequestSchema,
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
import { toEntryDto, toPaymentDto, toPaymentResultDto } from '../application/dto.js';
import type {
  AdjustLedgerUseCase,
  GetClientLedgerUseCase,
  GetFinanceSummaryUseCase,
  GetPaymentGroupTotalsUseCase,
  ListBalancesUseCase,
  ListPaymentsUseCase,
  OfficeDecision,
  RecordPaymentUseCase,
  VoidPaymentUseCase,
} from '../application/ledger.js';
import type {
  ArchivePaymentMethodUseCase,
  CreatePaymentMethodUseCase,
  ListPaymentMethodsUseCase,
  RenamePaymentMethodUseCase,
  ReorderPaymentMethodsUseCase,
} from '../application/payment-methods.js';

const PREFIX = '/api/v1/tenants/{tenantId}/offices/{officeId}/finances';

const OfficeParamsSchema = z.object({ tenantId: UuidV7Schema, officeId: UuidV7Schema });
const ClientParamsSchema = OfficeParamsSchema.extend({ clientId: UuidV7Schema });
const PaymentParamsSchema = OfficeParamsSchema.extend({ paymentId: UuidV7Schema });
const MethodParamsSchema = OfficeParamsSchema.extend({ methodId: UuidV7Schema });

/** Optional: send one new key per form, and the same key when sending it again. */
const IdempotencyHeadersSchema = z.object({ 'idempotency-key': IdempotencyKeySchema.optional() });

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
  request: {
    params: ClientParamsSchema,
    headers: IdempotencyHeadersSchema,
    body: body(RecordPaymentRequestSchema),
  },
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

const balancesRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/balances`,
  tags: ['Finances'],
  summary: 'List the clients with a non-zero balance',
  request: { params: OfficeParamsSchema, query: ListBalancesQuerySchema },
  responses: { 200: json(ClientBalanceListDtoSchema, 'A page of balances'), ...errors },
});

const paymentsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/payments`,
  tags: ['Finances'],
  summary:
    'List payments with the total of the recorded ones, newest first unless `sort` says otherwise',
  description:
    'Search, filters and sorting cover the whole list, not one page. Amounts compare as plain numbers, so ask for one `currency` when sorting or filtering by amount.',
  request: { params: OfficeParamsSchema, query: ListPaymentsQuerySchema },
  responses: { 200: json(PaymentListDtoSchema, 'A page of payments'), ...errors },
});

const paymentGroupTotalsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/payments/group-totals`,
  tags: ['Finances'],
  summary: 'Count and sum payments per month, status, client or file, per currency',
  description:
    "Takes the filters of the payment list. Voided payments are counted but not summed, as in the list's own totals.",
  request: { params: OfficeParamsSchema, query: PaymentGroupTotalsQuerySchema },
  responses: { 200: json(GroupTotalListDtoSchema, 'A page of groups'), ...errors },
});

const summaryRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/summary`,
  tags: ['Finances'],
  summary: 'Totals owed, held as credit and collected this month',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(FinanceSummaryDtoSchema, 'Finance totals'), ...errors },
});

const listMethodsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/payment-methods`,
  tags: ['Finances'],
  summary: 'List the payment methods of the office',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(PaymentMethodListDtoSchema, 'Payment methods'), ...errors },
});

const createMethodRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/payment-methods`,
  tags: ['Finances'],
  summary: 'Add a payment method',
  request: { params: OfficeParamsSchema, body: body(CreatePaymentMethodRequestSchema) },
  responses: { 201: json(PaymentMethodDtoSchema, 'Method added'), ...errors },
});

const reorderMethodsRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/payment-methods/reorder`,
  tags: ['Finances'],
  summary: 'Set the order of the payment methods',
  request: { params: OfficeParamsSchema, body: body(ReorderPaymentMethodsRequestSchema) },
  responses: { 200: json(PaymentMethodListDtoSchema, 'Payment methods in order'), ...errors },
});

const renameMethodRoute = createRoute({
  method: 'patch',
  path: `${PREFIX}/payment-methods/{methodId}`,
  tags: ['Finances'],
  summary: 'Rename a payment method',
  request: { params: MethodParamsSchema, body: body(RenamePaymentMethodRequestSchema) },
  responses: { 200: json(PaymentMethodDtoSchema, 'Method renamed'), ...errors },
});

const archiveMethodRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/payment-methods/{methodId}/archive`,
  tags: ['Finances'],
  summary: 'Archive a payment method',
  request: { params: MethodParamsSchema },
  responses: { 200: json(PaymentMethodDtoSchema, 'Method archived'), ...errors },
});

const adjustRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/clients/{clientId}/adjustments`,
  tags: ['Finances'],
  summary: 'Post a manual ledger adjustment with a reason',
  request: {
    params: ClientParamsSchema,
    headers: IdempotencyHeadersSchema,
    body: body(AdjustLedgerRequestSchema),
  },
  responses: { 201: json(LedgerEntryDtoSchema, 'Adjustment posted'), ...errors },
});

function pageMeta({ page, pageSize }: { page: number; pageSize: number }, totalItems: number) {
  return { page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) };
}

export interface FinancesRouterDeps {
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly getClientLedger: GetClientLedgerUseCase;
  readonly recordPayment: RecordPaymentUseCase;
  readonly voidPayment: VoidPaymentUseCase;
  readonly adjustLedger: AdjustLedgerUseCase;
  readonly listBalances: ListBalancesUseCase;
  readonly listPayments: ListPaymentsUseCase;
  readonly getPaymentGroupTotals: GetPaymentGroupTotalsUseCase;
  readonly getFinanceSummary: GetFinanceSummaryUseCase;
  readonly listPaymentMethods: ListPaymentMethodsUseCase;
  readonly createPaymentMethod: CreatePaymentMethodUseCase;
  readonly renamePaymentMethod: RenamePaymentMethodUseCase;
  readonly archivePaymentMethod: ArchivePaymentMethodUseCase;
  readonly reorderPaymentMethods: ReorderPaymentMethodsUseCase;
}

export function createFinancesRouter(
  deps: FinancesRouterDeps,
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  /** The office-scope permission covers the module. Malformed ids fall through to a 422. */
  const guard = (method: 'GET' | 'POST' | 'PATCH', path: string, permission: Permission) => {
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
        return authorize(c, next);
      },
    );
  };

  guard('GET', '/clients/:clientId/ledger', PERMISSIONS.OFFICE_FINANCE_LEDGER_READ);
  guard('POST', '/clients/:clientId/payments', PERMISSIONS.OFFICE_FINANCE_LEDGER_RECORD_PAYMENT);
  guard('POST', '/payments/:paymentId/void', PERMISSIONS.OFFICE_FINANCE_LEDGER_VOID_PAYMENT);
  guard('GET', '/balances', PERMISSIONS.OFFICE_FINANCE_LEDGER_READ);
  guard('GET', '/payments', PERMISSIONS.OFFICE_FINANCE_LEDGER_READ);
  guard('GET', '/payments/group-totals', PERMISSIONS.OFFICE_FINANCE_LEDGER_READ);
  guard('GET', '/summary', PERMISSIONS.OFFICE_FINANCE_LEDGER_READ);
  guard('GET', '/payment-methods', PERMISSIONS.OFFICE_FINANCE_LEDGER_READ);
  guard('POST', '/payment-methods', PERMISSIONS.OFFICE_FINANCE_PAYMENT_METHODS_MANAGE);
  guard('POST', '/payment-methods/reorder', PERMISSIONS.OFFICE_FINANCE_PAYMENT_METHODS_MANAGE);
  guard('PATCH', '/payment-methods/:methodId', PERMISSIONS.OFFICE_FINANCE_PAYMENT_METHODS_MANAGE);
  guard(
    'POST',
    '/payment-methods/:methodId/archive',
    PERMISSIONS.OFFICE_FINANCE_PAYMENT_METHODS_MANAGE,
  );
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
    const idempotencyKey = c.req.valid('header')['idempotency-key'];
    const input = { decision, clientId, payment, idempotencyKey };
    return c.json(await deps.recordPayment.execute(input), 201);
  });

  router.openapi(voidPaymentRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { paymentId } = c.req.valid('param');
    const request = c.req.valid('json');
    const result = await deps.voidPayment.execute({ decision, paymentId, void: request });
    return c.json(toPaymentResultDto(result), 200);
  });

  router.openapi(balancesRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const query = c.req.valid('query');
    const { items, totalItems } = await deps.listBalances.execute({ decision, query });
    return c.json({ items, meta: pageMeta(query, totalItems) }, 200);
  });

  router.openapi(paymentsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const query = c.req.valid('query');
    const { items, totalItems, totalMinor, totals } = await deps.listPayments.execute({
      decision,
      query,
    });
    return c.json(
      { items: items.map(toPaymentDto), meta: pageMeta(query, totalItems), totalMinor, totals },
      200,
    );
  });

  router.openapi(paymentGroupTotalsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const query = c.req.valid('query');
    const { items, totalItems } = await deps.getPaymentGroupTotals.execute({ decision, query });
    return c.json({ items, meta: pageMeta(query, totalItems) }, 200);
  });

  router.openapi(summaryRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    return c.json(await deps.getFinanceSummary.execute({ decision }), 200);
  });

  router.openapi(listMethodsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    return c.json({ items: [...(await deps.listPaymentMethods.execute({ decision }))] }, 200);
  });

  router.openapi(createMethodRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const method = c.req.valid('json');
    return c.json(await deps.createPaymentMethod.execute({ decision, method }), 201);
  });

  router.openapi(reorderMethodsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const order = c.req.valid('json');
    return c.json(
      { items: [...(await deps.reorderPaymentMethods.execute({ decision, order }))] },
      200,
    );
  });

  router.openapi(renameMethodRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { methodId } = c.req.valid('param');
    const rename = c.req.valid('json');
    return c.json(await deps.renamePaymentMethod.execute({ decision, methodId, rename }), 200);
  });

  router.openapi(archiveMethodRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { methodId } = c.req.valid('param');
    return c.json(await deps.archivePaymentMethod.execute({ decision, methodId }), 200);
  });

  router.openapi(adjustRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { clientId } = c.req.valid('param');
    const adjustment = c.req.valid('json');
    const idempotencyKey = c.req.valid('header')['idempotency-key'];
    const input = { decision, clientId, adjustment, idempotencyKey };
    return c.json(await deps.adjustLedger.execute(input), 201);
  });

  return router;
}
