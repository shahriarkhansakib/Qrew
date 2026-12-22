import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import {
  ApiErrorSchema,
  ConfirmReceiptRequestSchema,
  CreateReceiptUploadRequestSchema,
  ReceiptDtoSchema,
  ReceiptLinkDtoSchema,
  ReceiptListDtoSchema,
  ReceiptUploadDtoSchema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { type AuthzEnvVariables, PERMISSIONS } from '../../authz/index.js';
import type { OfficeDecision } from '../application/decision.js';
import type {
  ConfirmReceiptUseCase,
  DeleteReceiptUseCase,
  GetReceiptLinkUseCase,
  ListReceiptsUseCase,
  RequestReceiptUploadUseCase,
} from '../application/receipts.js';
import type { ReceiptRecord } from '../domain/receipts.js';
import {
  body,
  createModuleGuard,
  ExpenseParamsSchema,
  errors,
  json,
  PREFIX,
  ReceiptParamsSchema,
  type WalletGuardDeps,
} from './route-helpers.js';

const RECEIPTS = `${PREFIX}/expenses/{expenseId}/receipts`;
const tags = ['Expense receipts'];
const receiptErrors = {
  ...errors,
  503: json(ApiErrorSchema, 'Receipt storage is not configured'),
};
const fileErrors = {
  ...receiptErrors,
  413: json(ApiErrorSchema, 'File too large'),
  415: json(ApiErrorSchema, 'File type not accepted'),
};

const uploadRoute = createRoute({
  method: 'post',
  path: `${RECEIPTS}/upload-url`,
  tags,
  summary: 'Get a URL to upload one receipt straight to private storage',
  request: { params: ExpenseParamsSchema, body: body(CreateReceiptUploadRequestSchema) },
  responses: { 200: json(ReceiptUploadDtoSchema, 'Upload URL, valid 5 minutes'), ...fileErrors },
});

const confirmRoute = createRoute({
  method: 'post',
  path: RECEIPTS,
  tags,
  summary: 'Attach an uploaded file to the expense',
  request: { params: ExpenseParamsSchema, body: body(ConfirmReceiptRequestSchema) },
  responses: { 201: json(ReceiptDtoSchema, 'Receipt attached'), ...fileErrors },
});

const listRoute = createRoute({
  method: 'get',
  path: RECEIPTS,
  tags,
  summary: 'List the receipts of an expense',
  request: { params: ExpenseParamsSchema },
  responses: { 200: json(ReceiptListDtoSchema, 'Receipts, oldest first'), ...receiptErrors },
});

const linkRoute = createRoute({
  method: 'get',
  path: `${RECEIPTS}/{receiptId}/link`,
  tags,
  summary: 'Get a short-lived link to read one receipt',
  request: { params: ReceiptParamsSchema },
  responses: { 200: json(ReceiptLinkDtoSchema, 'Signed link, valid 5 minutes'), ...receiptErrors },
});

const deleteRoute = createRoute({
  method: 'delete',
  path: `${RECEIPTS}/{receiptId}`,
  tags,
  summary: 'Delete a receipt and its file',
  request: { params: ReceiptParamsSchema },
  responses: { 204: { description: 'Receipt deleted' }, ...receiptErrors },
});

function toReceiptDto(receipt: ReceiptRecord) {
  const { storageKey: _key, createdAt, ...rest } = receipt;
  return { ...rest, createdAt: createdAt.toISOString() };
}

export function createReceiptRouter(
  deps: WalletGuardDeps & {
    readonly requestUpload: RequestReceiptUploadUseCase;
    readonly confirmReceipt: ConfirmReceiptUseCase;
    readonly listReceipts: ListReceiptsUseCase;
    readonly getReceiptLink: GetReceiptLinkUseCase;
    readonly deleteReceipt: DeleteReceiptUseCase;
  },
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });
  const guard = createModuleGuard(router, deps, 'expenses');
  const path = '/expenses/:expenseId/receipts';

  guard('POST', `${path}/upload-url`, PERMISSIONS.OFFICE_EXPENSE_RECEIPT_UPLOAD);
  guard('POST', path, PERMISSIONS.OFFICE_EXPENSE_RECEIPT_UPLOAD);
  guard('DELETE', `${path}/:receiptId`, PERMISSIONS.OFFICE_EXPENSE_RECEIPT_DELETE);
  // Reading a receipt also takes the right to read its expense.
  for (const readPath of [path, `${path}/:receiptId/link`]) {
    guard('GET', readPath, PERMISSIONS.OFFICE_EXPENSE_READ);
    guard('GET', readPath, PERMISSIONS.OFFICE_EXPENSE_RECEIPT_READ);
  }

  router.openapi(uploadRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { expenseId } = c.req.valid('param');
    const upload = c.req.valid('json');
    const result = await deps.requestUpload.execute({ decision, expenseId, upload });
    return c.json({ ...result, expiresAt: result.expiresAt.toISOString() }, 200);
  });

  router.openapi(confirmRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { expenseId } = c.req.valid('param');
    const receipt = c.req.valid('json');
    const created = await deps.confirmReceipt.execute({ decision, expenseId, receipt });
    return c.json(toReceiptDto(created), 201);
  });

  router.openapi(listRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { expenseId } = c.req.valid('param');
    const items = await deps.listReceipts.execute({ decision, expenseId });
    return c.json({ items: items.map(toReceiptDto) }, 200);
  });

  router.openapi(linkRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { expenseId, receiptId } = c.req.valid('param');
    const link = await deps.getReceiptLink.execute({ decision, expenseId, receiptId });
    c.header('Cache-Control', 'no-store');
    return c.json({ url: link.url, expiresAt: link.expiresAt.toISOString() }, 200);
  });

  router.openapi(deleteRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { expenseId, receiptId } = c.req.valid('param');
    await deps.deleteReceipt.execute({ decision, expenseId, receiptId });
    return c.body(null, 204);
  });

  return router;
}
