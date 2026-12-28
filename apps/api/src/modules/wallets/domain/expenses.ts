import type { ExpenseGroupTotalsQuery, ListExpensesQuery } from '@qrew/contracts';
import { ConflictError, NotFoundError } from '../../../shared/errors.js';
import type { GroupTotalPage } from '../../../shared/group-totals.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { MoneyView } from './visibility.js';
import type { OfficeRef, Page } from './wallets.js';

export interface ExpenseCategoryRecord {
  readonly id: string;
  readonly name: string;
  readonly token: string;
  readonly status: 'active' | 'archived';
  readonly createdAt: Date;
}

export interface ExpenseRecord {
  readonly id: string;
  readonly number: string;
  readonly walletId: string;
  readonly categoryId: string;
  readonly categoryToken: string;
  readonly categoryName: string;
  readonly amountMinor: number;
  readonly description: string;
  readonly spentOn: string;
  readonly fileId: string | null;
  readonly clientId: string | null;
  readonly status: 'recorded' | 'voided';
  readonly voidReason: string | null;
  readonly voidedAt: Date | null;
  readonly createdBy: string | null;
  readonly createdAt: Date;
}

export type ExpenseQuery = ListExpensesQuery;
/** The filters alone: what the list and its group totals share. */
export type ExpenseFilter = Omit<ExpenseQuery, 'sort' | 'order' | 'page' | 'pageSize'>;
export type ExpenseGroupQuery = ExpenseGroupTotalsQuery & { readonly officeCurrency: string };

export interface DateRange {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}

export interface CategoryTotal {
  readonly categoryId: string;
  readonly token: string;
  readonly name: string;
  readonly totalMinor: number;
}

export const categoryNotFound = () =>
  new NotFoundError('EXPENSE_CATEGORY_NOT_FOUND', 'Expense category not found');
export const expenseNotFound = () => new NotFoundError('EXPENSE_NOT_FOUND', 'Expense not found');
export const categoryTokenTaken = () =>
  new ConflictError('CATEGORY_TOKEN_TAKEN', 'Another category in this office uses this token');

/** What the invoice engine reads: `EXP_<TOKEN>` resolves to the matching `totalMinor`. */
export interface ExpenseTotalsPort {
  /** Totals of non-voided expenses per category for one file, categories with no expense omitted. */
  totalsByCategoryForFile(
    office: OfficeRef,
    fileId: string,
    range?: DateRange,
    tx?: TransactionContext,
  ): Promise<readonly CategoryTotal[]>;
  /** Archived ones too: a known token with no expense counts as `0`. */
  listCategories(
    office: OfficeRef,
    tx?: TransactionContext,
  ): Promise<readonly ExpenseCategoryRecord[]>;
}

export interface ExpenseRepositoryPort extends ExpenseTotalsPort {
  /** Null when the token is taken. */
  insertCategory(
    office: OfficeRef,
    category: { readonly name: string; readonly token: string },
    tx: TransactionContext,
  ): Promise<ExpenseCategoryRecord | null>;
  findCategory(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<ExpenseCategoryRecord | null>;
  /** Null when the token is taken. */
  updateCategory(
    office: OfficeRef,
    id: string,
    changes: {
      readonly name?: string;
      readonly token?: string;
      readonly status?: 'active' | 'archived';
    },
    tx: TransactionContext,
  ): Promise<ExpenseCategoryRecord | null>;
  clientExists(office: OfficeRef, clientId: string, tx: TransactionContext): Promise<boolean>;
  /** Whether an expense of this office already has the number. */
  isExpenseNumberUsed(office: OfficeRef, number: string, tx: TransactionContext): Promise<boolean>;
  insertExpense(
    office: OfficeRef,
    expense: {
      readonly number: string;
      readonly spentOn: string;
      readonly walletId: string;
      readonly categoryId: string;
      readonly amountMinor: number;
      readonly description: string;
      readonly fileId: string | null;
      readonly clientId: string | null;
      readonly createdBy: string | null;
    },
    tx: TransactionContext,
  ): Promise<ExpenseRecord>;
  /** Locks the row when called with `tx`. */
  findExpense(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<ExpenseRecord | null>;
  markVoided(
    office: OfficeRef,
    id: string,
    voided: { readonly reason: string; readonly voidedBy: string | null },
    tx: TransactionContext,
  ): Promise<void>;
  listExpenses(
    office: OfficeRef,
    view: MoneyView,
    query: ExpenseQuery,
  ): Promise<Page<ExpenseRecord>>;
  /** Totals per group of the same rows: voided ones are counted, not summed. */
  expenseGroupTotals(
    office: OfficeRef,
    view: MoneyView,
    query: ExpenseGroupQuery,
  ): Promise<GroupTotalPage>;
}
