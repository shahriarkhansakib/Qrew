import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import {
  CreateExpenseCategoryRequestSchema,
  CreateExpenseRequestSchema,
  ExpenseCategoryDtoSchema,
  ExpenseCategoryListDtoSchema,
  ExpenseDtoSchema,
  ExpenseGroupTotalsQuerySchema,
  ExpenseListDtoSchema,
  ExpenseTotalsDtoSchema,
  ExpenseTotalsQuerySchema,
  GroupTotalListDtoSchema,
  ListExpensesQuerySchema,
  UpdateExpenseCategoryRequestSchema,
  VoidExpenseRequestSchema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { type AuthzEnvVariables, PERMISSIONS } from '../../authz/index.js';
import type { OfficeDecision } from '../application/decision.js';
import { toExpenseDto } from '../application/dto.js';
import type {
  ArchiveExpenseCategoryUseCase,
  CreateExpenseCategoryUseCase,
  CreateExpenseUseCase,
  GetExpenseGroupTotalsUseCase,
  GetExpenseTotalsUseCase,
  ListExpenseCategoriesUseCase,
  ListExpensesUseCase,
  UpdateExpenseCategoryUseCase,
  VoidExpenseUseCase,
} from '../application/expenses.js';
import type { ExpenseCategoryRecord } from '../domain/expenses.js';
import {
  body,
  CategoryParamsSchema,
  createModuleGuard,
  ExpenseParamsSchema,
  errors,
  IdempotencyHeadersSchema,
  json,
  OfficeParamsSchema,
  PREFIX,
  pageMeta,
  toPage,
  type WalletGuardDeps,
} from './route-helpers.js';

const createCategoryRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/expense-categories`,
  tags: ['Expenses'],
  summary: 'Create an expense category with its formula token',
  request: { params: OfficeParamsSchema, body: body(CreateExpenseCategoryRequestSchema) },
  responses: { 201: json(ExpenseCategoryDtoSchema, 'Category created'), ...errors },
});

const listCategoriesRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/expense-categories`,
  tags: ['Expenses'],
  summary: 'List expense categories',
  request: { params: OfficeParamsSchema },
  responses: { 200: json(ExpenseCategoryListDtoSchema, 'Categories'), ...errors },
});

const updateCategoryRoute = createRoute({
  method: 'patch',
  path: `${PREFIX}/expense-categories/{categoryId}`,
  tags: ['Expenses'],
  summary: 'Rename a category or change its token; expenses keep their history',
  request: { params: CategoryParamsSchema, body: body(UpdateExpenseCategoryRequestSchema) },
  responses: { 200: json(ExpenseCategoryDtoSchema, 'Category updated'), ...errors },
});

const archiveCategoryRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/expense-categories/{categoryId}/archive`,
  tags: ['Expenses'],
  summary: 'Archive a category: it takes no new expenses, old ones stay',
  request: { params: CategoryParamsSchema },
  responses: { 200: json(ExpenseCategoryDtoSchema, 'Category archived'), ...errors },
});

const createExpenseRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/expenses`,
  tags: ['Expenses'],
  summary: 'Record an expense paid from your wallet',
  request: {
    params: OfficeParamsSchema,
    headers: IdempotencyHeadersSchema,
    body: body(CreateExpenseRequestSchema),
  },
  responses: { 201: json(ExpenseDtoSchema, 'Expense recorded'), ...errors },
});

const listExpensesRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/expenses`,
  tags: ['Expenses'],
  summary: 'List expenses, newest first unless `sort` says otherwise',
  description:
    "Search, filters and sorting cover the whole list, not one page. Shows your own expenses, or everyone's with `office.expense.read_all`.",
  request: { params: OfficeParamsSchema, query: ListExpensesQuerySchema },
  responses: { 200: json(ExpenseListDtoSchema, 'A page of expenses'), ...errors },
});

const groupTotalsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/expenses/group-totals`,
  tags: ['Expenses'],
  summary: 'Count and sum expenses per month, status, client, file, category or wallet',
  description:
    'Takes the filters of the expense list and covers exactly the rows that list shows you. Voided expenses are counted but not summed, as in the other totals.',
  request: { params: OfficeParamsSchema, query: ExpenseGroupTotalsQuerySchema },
  responses: { 200: json(GroupTotalListDtoSchema, 'A page of groups'), ...errors },
});

const totalsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/expenses/totals`,
  tags: ['Expenses'],
  summary: 'Expense totals per category for one file, optionally within a date range',
  request: { params: OfficeParamsSchema, query: ExpenseTotalsQuerySchema },
  responses: { 200: json(ExpenseTotalsDtoSchema, 'Totals'), ...errors },
});

const voidExpenseRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/expenses/{expenseId}/void`,
  tags: ['Expenses'],
  summary: 'Void an expense; the wallet gets its own reversing entry',
  request: { params: ExpenseParamsSchema, body: body(VoidExpenseRequestSchema) },
  responses: { 200: json(ExpenseDtoSchema, 'Expense voided'), ...errors },
});

const iso = (date: Date) => date.toISOString();

function toCategoryDto(category: ExpenseCategoryRecord) {
  return { ...category, createdAt: iso(category.createdAt) };
}

export function createExpenseRouter(
  deps: WalletGuardDeps & {
    readonly createCategory: CreateExpenseCategoryUseCase;
    readonly listCategories: ListExpenseCategoriesUseCase;
    readonly updateCategory: UpdateExpenseCategoryUseCase;
    readonly archiveCategory: ArchiveExpenseCategoryUseCase;
    readonly createExpense: CreateExpenseUseCase;
    readonly listExpenses: ListExpensesUseCase;
    readonly voidExpense: VoidExpenseUseCase;
    readonly getExpenseTotals: GetExpenseTotalsUseCase;
    readonly getExpenseGroupTotals: GetExpenseGroupTotalsUseCase;
  },
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });
  const guard = createModuleGuard(router, deps);

  guard('POST', '/expense-categories', PERMISSIONS.OFFICE_EXPENSE_CATEGORY_MANAGE);
  guard('GET', '/expense-categories', PERMISSIONS.OFFICE_EXPENSE_CATEGORY_READ);
  guard('PATCH', '/expense-categories/:categoryId', PERMISSIONS.OFFICE_EXPENSE_CATEGORY_MANAGE);
  guard(
    'POST',
    '/expense-categories/:categoryId/archive',
    PERMISSIONS.OFFICE_EXPENSE_CATEGORY_MANAGE,
  );
  guard('POST', '/expenses', PERMISSIONS.OFFICE_EXPENSE_CREATE);
  guard('GET', '/expenses', PERMISSIONS.OFFICE_EXPENSE_READ);
  guard('GET', '/expenses/totals', PERMISSIONS.OFFICE_EXPENSE_READ);
  guard('GET', '/expenses/group-totals', PERMISSIONS.OFFICE_EXPENSE_READ);
  guard('POST', '/expenses/:expenseId/void', PERMISSIONS.OFFICE_EXPENSE_VOID);

  router.openapi(createCategoryRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const category = await deps.createCategory.execute({ decision, request: c.req.valid('json') });
    return c.json(toCategoryDto(category), 201);
  });

  router.openapi(listCategoriesRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const items = await deps.listCategories.execute({ decision });
    return c.json({ items: items.map(toCategoryDto) }, 200);
  });

  router.openapi(updateCategoryRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { categoryId } = c.req.valid('param');
    const category = await deps.updateCategory.execute({
      decision,
      categoryId,
      request: c.req.valid('json'),
    });
    return c.json(toCategoryDto(category), 200);
  });

  router.openapi(archiveCategoryRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { categoryId } = c.req.valid('param');
    return c.json(toCategoryDto(await deps.archiveCategory.execute({ decision, categoryId })), 200);
  });

  router.openapi(createExpenseRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const expense = await deps.createExpense.execute({
      decision,
      request: c.req.valid('json'),
      idempotencyKey: c.req.valid('header')['idempotency-key'],
    });
    return c.json(expense, 201);
  });

  router.openapi(listExpensesRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const query = c.req.valid('query');
    const page = await deps.listExpenses.execute({ decision, query });
    return c.json(toPage(page, query, toExpenseDto), 200);
  });

  router.openapi(groupTotalsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const query = c.req.valid('query');
    const { items, totalItems } = await deps.getExpenseGroupTotals.execute({ decision, query });
    return c.json({ items, meta: pageMeta(query, totalItems) }, 200);
  });

  router.openapi(totalsRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { fileId, from, to } = c.req.valid('query');
    const totals = await deps.getExpenseTotals.execute({ decision, fileId, from, to });
    return c.json({ ...totals, categories: [...totals.categories] }, 200);
  });

  router.openapi(voidExpenseRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { expenseId } = c.req.valid('param');
    const { reason } = c.req.valid('json');
    const expense = await deps.voidExpense.execute({ decision, expenseId, reason });
    return c.json(toExpenseDto(expense), 200);
  });

  return router;
}
