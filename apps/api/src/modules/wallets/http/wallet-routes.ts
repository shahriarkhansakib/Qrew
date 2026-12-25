import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import {
  AdjustWalletRequestSchema,
  ApproveRequisitionRequestSchema,
  CreateRequisitionRequestSchema,
  CreateWalletRequestSchema,
  GroupTotalListDtoSchema,
  ListRequisitionsQuerySchema,
  ListWalletsQuerySchema,
  PaginationQuerySchema,
  RejectRequisitionRequestSchema,
  RequisitionDtoSchema,
  RequisitionGroupTotalsQuerySchema,
  RequisitionListDtoSchema,
  SettleWalletRequestSchema,
  WalletDtoSchema,
  WalletListDtoSchema,
  WalletStatementDtoSchema,
  WalletTransactionDtoSchema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { type AuthzEnvVariables, PERMISSIONS } from '../../authz/index.js';
import type { OfficeDecision } from '../application/decision.js';
import { toRequisitionDto, toTransactionDto, toWalletDto } from '../application/dto.js';
import type {
  ApproveRequisitionUseCase,
  CreateRequisitionUseCase,
  DisburseRequisitionUseCase,
  GetRequisitionGroupTotalsUseCase,
  ListRequisitionsUseCase,
  RejectRequisitionUseCase,
} from '../application/requisitions.js';
import type {
  AdjustWalletUseCase,
  CreateWalletUseCase,
  GetWalletStatementUseCase,
  GetWalletUseCase,
  ListWalletsUseCase,
  SettleWalletUseCase,
} from '../application/wallets.js';
import {
  body,
  createModuleGuard,
  errors,
  IdempotencyHeadersSchema,
  json,
  OfficeParamsSchema,
  PREFIX,
  pageMeta,
  RequisitionParamsSchema,
  toPage,
  type WalletGuardDeps,
  WalletParamsSchema,
} from './route-helpers.js';

const createWalletRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/wallets`,
  tags: ['Wallets'],
  summary: 'Open a wallet for an office member',
  request: { params: OfficeParamsSchema, body: body(CreateWalletRequestSchema) },
  responses: { 201: json(WalletDtoSchema, 'Wallet created'), ...errors },
});

const listWalletsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/wallets`,
  tags: ['Wallets'],
  summary: 'List wallets with their balances, oldest first unless `sort` says otherwise',
  request: { params: OfficeParamsSchema, query: ListWalletsQuerySchema },
  responses: { 200: json(WalletListDtoSchema, 'A page of wallets'), ...errors },
});

const getWalletRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/wallets/{walletId}`,
  tags: ['Wallets'],
  summary: 'Read a wallet and its balance',
  request: { params: WalletParamsSchema },
  responses: { 200: json(WalletDtoSchema, 'The wallet'), ...errors },
});

const statementRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/wallets/{walletId}/statement`,
  tags: ['Wallets'],
  summary: 'Read the ledger of a wallet, newest first',
  request: { params: WalletParamsSchema, query: PaginationQuerySchema },
  responses: { 200: json(WalletStatementDtoSchema, 'A page of ledger entries'), ...errors },
});

const settleRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/wallets/{walletId}/settlements`,
  tags: ['Wallets'],
  summary: 'Settle a wallet: staff returns cash, or the office reimburses staff',
  request: {
    params: WalletParamsSchema,
    headers: IdempotencyHeadersSchema,
    body: body(SettleWalletRequestSchema),
  },
  responses: { 201: json(WalletTransactionDtoSchema, 'Entry recorded'), ...errors },
});

const adjustRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/wallets/{walletId}/adjustments`,
  tags: ['Wallets'],
  summary: 'Correct a wallet by hand; a reason is required',
  request: {
    params: WalletParamsSchema,
    headers: IdempotencyHeadersSchema,
    body: body(AdjustWalletRequestSchema),
  },
  responses: { 201: json(WalletTransactionDtoSchema, 'Entry recorded'), ...errors },
});

const createRequisitionRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/requisitions`,
  tags: ['Requisitions'],
  summary: 'Ask for money to be paid into your wallet',
  request: {
    params: OfficeParamsSchema,
    headers: IdempotencyHeadersSchema,
    body: body(CreateRequisitionRequestSchema),
  },
  responses: { 201: json(RequisitionDtoSchema, 'Requisition created'), ...errors },
});

const listRequisitionsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/requisitions`,
  tags: ['Requisitions'],
  summary: 'List requisitions, newest first unless `sort` says otherwise',
  description:
    "Search, filters and sorting cover the whole list, not one page. Shows your own requests, or everyone's to those who decide on them. `amount` is the requested amount.",
  request: { params: OfficeParamsSchema, query: ListRequisitionsQuerySchema },
  responses: { 200: json(RequisitionListDtoSchema, 'A page of requisitions'), ...errors },
});

const requisitionGroupTotalsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/requisitions/group-totals`,
  tags: ['Requisitions'],
  summary: 'Count and sum requisitions per month, status, file or wallet',
  description:
    'Takes the filters of the requisition list and covers exactly the rows that list shows you. Sums the requested amounts of every status, rejected ones too; filter or group by `status` to separate them.',
  request: { params: OfficeParamsSchema, query: RequisitionGroupTotalsQuerySchema },
  responses: { 200: json(GroupTotalListDtoSchema, 'A page of groups'), ...errors },
});

const approveRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/requisitions/{requisitionId}/approve`,
  tags: ['Requisitions'],
  summary: 'Approve a pending requisition',
  request: { params: RequisitionParamsSchema, body: body(ApproveRequisitionRequestSchema) },
  responses: { 200: json(RequisitionDtoSchema, 'Approved'), ...errors },
});

const rejectRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/requisitions/{requisitionId}/reject`,
  tags: ['Requisitions'],
  summary: 'Reject a pending or approved requisition',
  request: { params: RequisitionParamsSchema, body: body(RejectRequisitionRequestSchema) },
  responses: { 200: json(RequisitionDtoSchema, 'Rejected'), ...errors },
});

const disburseRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/requisitions/{requisitionId}/disburse`,
  tags: ['Requisitions'],
  summary: 'Pay an approved requisition into its wallet',
  request: { params: RequisitionParamsSchema },
  responses: { 200: json(RequisitionDtoSchema, 'Disbursed'), ...errors },
});

export function createWalletRouter(
  deps: WalletGuardDeps & {
    readonly createWallet: CreateWalletUseCase;
    readonly listWallets: ListWalletsUseCase;
    readonly getWallet: GetWalletUseCase;
    readonly getWalletStatement: GetWalletStatementUseCase;
    readonly settleWallet: SettleWalletUseCase;
    readonly adjustWallet: AdjustWalletUseCase;
    readonly createRequisition: CreateRequisitionUseCase;
    readonly listRequisitions: ListRequisitionsUseCase;
    readonly getRequisitionGroupTotals: GetRequisitionGroupTotalsUseCase;
    readonly approveRequisition: ApproveRequisitionUseCase;
    readonly rejectRequisition: RejectRequisitionUseCase;
    readonly disburseRequisition: DisburseRequisitionUseCase;
  },
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });
  const guard = createModuleGuard(router, deps);

  guard('POST', '/wallets', PERMISSIONS.OFFICE_WALLET_CREATE);
  guard('GET', '/wallets', PERMISSIONS.OFFICE_WALLET_READ);
  guard('GET', '/wallets/:walletId', PERMISSIONS.OFFICE_WALLET_READ);
  guard('GET', '/wallets/:walletId/statement', PERMISSIONS.OFFICE_WALLET_READ);
  guard('POST', '/wallets/:walletId/settlements', PERMISSIONS.OFFICE_WALLET_SETTLE);
  guard('POST', '/wallets/:walletId/adjustments', PERMISSIONS.OFFICE_WALLET_ADJUST);
  guard('POST', '/requisitions', PERMISSIONS.OFFICE_REQUISITION_CREATE);
  guard('GET', '/requisitions', PERMISSIONS.OFFICE_REQUISITION_READ);
  guard('GET', '/requisitions/group-totals', PERMISSIONS.OFFICE_REQUISITION_READ);
  guard('POST', '/requisitions/:requisitionId/approve', PERMISSIONS.OFFICE_REQUISITION_APPROVE);
  guard('POST', '/requisitions/:requisitionId/reject', PERMISSIONS.OFFICE_REQUISITION_REJECT);
  guard('POST', '/requisitions/:requisitionId/disburse', PERMISSIONS.OFFICE_REQUISITION_DISBURSE);

  router.openapi(createWalletRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const wallet = await deps.createWallet.execute({ decision, request: c.req.valid('json') });
    return c.json(toWalletDto(wallet), 201);
  });

  router.openapi(listWalletsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const query = c.req.valid('query');
    const page = await deps.listWallets.execute({ decision, query });
    return c.json(toPage(page, query, toWalletDto), 200);
  });

  router.openapi(getWalletRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { walletId } = c.req.valid('param');
    return c.json(toWalletDto(await deps.getWallet.execute({ decision, walletId })), 200);
  });

  router.openapi(statementRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { walletId } = c.req.valid('param');
    const query = c.req.valid('query');
    const result = await deps.getWalletStatement.execute({ decision, walletId, query });
    return c.json(
      { ...toPage(result, query, toTransactionDto), balanceMinor: result.balanceMinor },
      200,
    );
  });

  router.openapi(settleRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { walletId } = c.req.valid('param');
    const entry = await deps.settleWallet.execute({
      decision,
      walletId,
      request: c.req.valid('json'),
      idempotencyKey: c.req.valid('header')['idempotency-key'],
    });
    return c.json(entry, 201);
  });

  router.openapi(adjustRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { walletId } = c.req.valid('param');
    const entry = await deps.adjustWallet.execute({
      decision,
      walletId,
      request: c.req.valid('json'),
      idempotencyKey: c.req.valid('header')['idempotency-key'],
    });
    return c.json(entry, 201);
  });

  router.openapi(createRequisitionRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const requisition = await deps.createRequisition.execute({
      decision,
      request: c.req.valid('json'),
      idempotencyKey: c.req.valid('header')['idempotency-key'],
    });
    return c.json(requisition, 201);
  });

  router.openapi(listRequisitionsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const query = c.req.valid('query');
    const page = await deps.listRequisitions.execute({ decision, query });
    return c.json(toPage(page, query, toRequisitionDto), 200);
  });

  router.openapi(requisitionGroupTotalsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const query = c.req.valid('query');
    const { items, totalItems } = await deps.getRequisitionGroupTotals.execute({
      decision,
      query,
    });
    return c.json({ items, meta: pageMeta(query, totalItems) }, 200);
  });

  router.openapi(approveRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { requisitionId } = c.req.valid('param');
    const { note, approvedAmountMinor } = c.req.valid('json');
    const result = await deps.approveRequisition.execute({
      decision,
      requisitionId,
      note,
      approvedAmountMinor,
    });
    return c.json(toRequisitionDto(result), 200);
  });

  router.openapi(rejectRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { requisitionId } = c.req.valid('param');
    const { reason } = c.req.valid('json');
    const result = await deps.rejectRequisition.execute({ decision, requisitionId, reason });
    return c.json(toRequisitionDto(result), 200);
  });

  router.openapi(disburseRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { requisitionId } = c.req.valid('param');
    const result = await deps.disburseRequisition.execute({ decision, requisitionId });
    return c.json(toRequisitionDto(result), 200);
  });

  return router;
}
