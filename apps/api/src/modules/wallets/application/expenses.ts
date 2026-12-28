import type {
  CreateExpenseCategoryRequest,
  CreateExpenseRequest,
  ExpenseGroupTotalsQuery,
  UpdateExpenseCategoryRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ValidationError } from '../../../shared/errors.js';
import { getTodayDateString } from '../../../shared/timezone.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import { assertFileLinkValid, type FileLookupPort } from '../../files/index.js';
import { type IdempotentWrites, personalRequest } from '../../idempotency/index.js';
import {
  categoryNotFound,
  categoryTokenTaken,
  type ExpenseQuery,
  type ExpenseRepositoryPort,
  expenseNotFound,
} from '../domain/expenses.js';
import type { OfficeCurrencyPort, WalletRepositoryPort } from '../domain/wallets.js';
import { requireOfficeCurrency } from './currency.js';
import type { ExpenseCategoryActor, OfficeDecision } from './decision.js';
import { toExpenseDto } from './dto.js';
import { type NumberDeps, takeNumber } from './numbers.js';
import {
  findVisibleExpense,
  findVisibleWallet,
  moneyView,
  type VisibilityDeps,
} from './visibility.js';
import type { WalletLedger } from './wallet-ledger.js';
import { ensureOwnWallet } from './wallets.js';

export interface ExpenseUseCaseDeps extends NumberDeps {
  readonly currencies: OfficeCurrencyPort;
  readonly access: VisibilityDeps['access'];
  readonly expenses: ExpenseRepositoryPort;
  readonly wallets: WalletRepositoryPort;
  readonly ledger: WalletLedger;
  readonly files: FileLookupPort;
  readonly unitOfWork: UnitOfWorkPort;
  readonly idempotentWrites: IdempotentWrites;
  readonly auditLog: AuditLogPort;
}

function audit(
  deps: ExpenseUseCaseDeps,
  decision: ExpenseCategoryActor,
  action: string,
  targetType: 'expense' | 'expense_category',
  targetId: string,
  metadata: Record<string, unknown>,
  tx: Parameters<AuditLogPort['record']>[1],
) {
  const scopeType = 'scopeType' in decision ? decision.scopeType : 'office';
  return deps.auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId: decision.scope.tenantId,
      officeId: decision.scope.officeId,
      scopeType,
      action,
      targetType,
      targetId,
      metadata: {
        ...(decision.actorMembershipId ? { actorMembershipId: decision.actorMembershipId } : {}),
        ...metadata,
      },
    },
    tx,
  );
}

export class CreateExpenseCategoryUseCase {
  constructor(private readonly deps: ExpenseUseCaseDeps) {}

  execute(input: { decision: ExpenseCategoryActor; request: CreateExpenseCategoryRequest }) {
    const { decision, request } = input;
    return this.deps.unitOfWork.execute(async (tx) => {
      const category = await this.deps.expenses.insertCategory(decision.scope, request, tx);
      if (!category) {
        throw categoryTokenTaken();
      }
      await audit(
        this.deps,
        decision,
        'office.expense_category.created',
        'expense_category',
        category.id,
        {
          token: category.token,
        },
        tx,
      );
      return category;
    });
  }
}

export class ListExpenseCategoriesUseCase {
  constructor(private readonly deps: ExpenseUseCaseDeps) {}

  execute(input: { decision: ExpenseCategoryActor }) {
    return this.deps.expenses.listCategories(input.decision.scope);
  }
}

export class UpdateExpenseCategoryUseCase {
  constructor(private readonly deps: ExpenseUseCaseDeps) {}

  execute(input: {
    decision: ExpenseCategoryActor;
    categoryId: string;
    request: UpdateExpenseCategoryRequest;
  }) {
    const { decision, categoryId, request } = input;
    return this.deps.unitOfWork.execute(async (tx) => {
      const current = await this.deps.expenses.findCategory(decision.scope, categoryId, tx);
      if (!current) {
        throw categoryNotFound();
      }
      const updated = await this.deps.expenses.updateCategory(
        decision.scope,
        categoryId,
        request,
        tx,
      );
      if (!updated) {
        throw categoryTokenTaken();
      }
      await audit(
        this.deps,
        decision,
        'office.expense_category.updated',
        'expense_category',
        categoryId,
        {
          previousToken: current.token,
          token: updated.token,
        },
        tx,
      );
      return updated;
    });
  }
}

/** Archiving twice succeeds and writes one audit event. Expenses keep pointing at the category. */
export class ArchiveExpenseCategoryUseCase {
  constructor(private readonly deps: ExpenseUseCaseDeps) {}

  execute(input: { decision: ExpenseCategoryActor; categoryId: string }) {
    const { decision, categoryId } = input;
    return this.deps.unitOfWork.execute(async (tx) => {
      const current = await this.deps.expenses.findCategory(decision.scope, categoryId, tx);
      if (!current) {
        throw categoryNotFound();
      }
      if (current.status === 'archived') {
        return current;
      }
      const updated = await this.deps.expenses.updateCategory(
        decision.scope,
        categoryId,
        { status: 'archived' },
        tx,
      );
      if (!updated) {
        throw categoryNotFound();
      }
      await audit(
        this.deps,
        decision,
        'office.expense_category.archived',
        'expense_category',
        categoryId,
        {
          token: current.token,
        },
        tx,
      );
      return updated;
    });
  }
}

export class CreateExpenseUseCase {
  constructor(private readonly deps: ExpenseUseCaseDeps) {}

  async execute(input: {
    decision: OfficeDecision;
    request: CreateExpenseRequest;
    idempotencyKey?: string;
  }) {
    const { decision, request } = input;
    const office = decision.scope;
    if (request.walletId) {
      await findVisibleWallet(this.deps, decision, request.walletId);
    }
    const once = personalRequest(decision, 'expense', input.idempotencyKey, request);
    return this.deps.idempotentWrites.execute(once, async (tx) => {
      const today = getTodayDateString();
      const spentOn = request.spentOn ?? today;
      if (spentOn > today) {
        throw new ValidationError('Request validation failed', [
          { field: 'spentOn', message: 'The date cannot be in the future', code: 'date_in_future' },
        ]);
      }
      const wallet = await ensureOwnWallet(this.deps, decision, request.walletId, tx);
      const category = await this.deps.expenses.findCategory(office, request.categoryId, tx);
      if (!category) {
        throw categoryNotFound();
      }
      if (category.status === 'archived') {
        throw new ConflictError('CATEGORY_ARCHIVED', 'An archived category cannot take expenses');
      }
      if (
        request.clientId &&
        !(await this.deps.expenses.clientExists(office, request.clientId, tx))
      ) {
        throw new ValidationError('Request validation failed', [
          { field: 'clientId', message: 'Client not found', code: 'client_not_found' },
        ]);
      }
      if (request.fileId) {
        await assertFileLinkValid(
          this.deps.files,
          office,
          { fileId: request.fileId, expectedClientId: request.clientId ?? null },
          tx,
        );
      }
      const number = await takeNumber(
        this.deps,
        'expense',
        office,
        (candidate) => this.deps.expenses.isExpenseNumberUsed(office, candidate, tx),
        tx,
      );
      const expense = await this.deps.expenses.insertExpense(
        office,
        {
          number,
          spentOn,
          walletId: wallet.id,
          categoryId: request.categoryId,
          amountMinor: request.amountMinor,
          description: request.description,
          fileId: request.fileId ?? null,
          clientId: request.clientId ?? null,
          createdBy: decision.actorMembershipId,
        },
        tx,
      );
      const entry = await this.deps.ledger.post(tx, office, {
        walletId: wallet.id,
        kind: 'expense',
        amountMinor: -request.amountMinor,
        expenseId: expense.id,
        performedBy: decision.actorMembershipId,
      });
      await audit(
        this.deps,
        decision,
        'office.expense.created',
        'expense',
        expense.id,
        {
          walletId: request.walletId,
          categoryId: request.categoryId,
          amountMinor: request.amountMinor,
          transactionId: entry.id,
        },
        tx,
      );
      return toExpenseDto(expense);
    });
  }
}

export class ListExpensesUseCase {
  constructor(private readonly deps: ExpenseUseCaseDeps) {}

  async execute(input: { decision: OfficeDecision; query: ExpenseQuery }) {
    const view = await moneyView(this.deps, input.decision, 'expense');
    return this.deps.expenses.listExpenses(input.decision.scope, view, input.query);
  }
}

/** Totals per group over the rows `ListExpensesUseCase` shows this person. */
export class GetExpenseGroupTotalsUseCase {
  constructor(private readonly deps: ExpenseUseCaseDeps) {}

  async execute(input: { decision: OfficeDecision; query: ExpenseGroupTotalsQuery }) {
    const { scope } = input.decision;
    const view = await moneyView(this.deps, input.decision, 'expense');
    const officeCurrency = await requireOfficeCurrency(this.deps.currencies, scope);
    return this.deps.expenses.expenseGroupTotals(scope, view, { ...input.query, officeCurrency });
  }
}

/** Reverses the debit with its own ledger entry; the original entry stays. */
export class VoidExpenseUseCase {
  constructor(private readonly deps: ExpenseUseCaseDeps) {}

  async execute(input: { decision: OfficeDecision; expenseId: string; reason: string }) {
    const { decision, expenseId, reason } = input;
    const office = decision.scope;
    await findVisibleExpense(this.deps, decision, expenseId);
    return this.deps.unitOfWork.execute(async (tx) => {
      const expense = await this.deps.expenses.findExpense(office, expenseId, tx);
      if (!expense) {
        throw expenseNotFound();
      }
      if (expense.status === 'voided') {
        throw new ConflictError('EXPENSE_ALREADY_VOIDED', 'This expense is already voided');
      }
      const entry = await this.deps.ledger.post(tx, office, {
        walletId: expense.walletId,
        kind: 'expense_void',
        amountMinor: expense.amountMinor,
        expenseId,
        reason,
        performedBy: decision.actorMembershipId,
      });
      await this.deps.expenses.markVoided(
        office,
        expenseId,
        { reason, voidedBy: decision.actorMembershipId },
        tx,
      );
      await audit(
        this.deps,
        decision,
        'office.expense.voided',
        'expense',
        expenseId,
        {
          walletId: expense.walletId,
          amountMinor: expense.amountMinor,
          reason,
          transactionId: entry.id,
        },
        tx,
      );
      const updated = await this.deps.expenses.findExpense(office, expenseId, tx);
      if (!updated) {
        throw expenseNotFound();
      }
      return updated;
    });
  }
}

export class GetExpenseTotalsUseCase {
  constructor(private readonly deps: ExpenseUseCaseDeps) {}

  async execute(input: { decision: OfficeDecision; fileId: string; from?: string; to?: string }) {
    const categories = await this.deps.expenses.totalsByCategoryForFile(
      input.decision.scope,
      input.fileId,
      { from: input.from, to: input.to },
    );
    return { fileId: input.fileId, from: input.from ?? null, to: input.to ?? null, categories };
  }
}
