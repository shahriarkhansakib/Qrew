import { and, asc, count, desc, eq, getTableColumns, gte, inArray, lte, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type {
  CategoryTotal,
  DateRange,
  ExpenseCategoryRecord,
  ExpenseQuery,
  ExpenseRecord,
  ExpenseRepositoryPort,
} from '../domain/expenses.js';
import { type MoneyView, onlyMember } from '../domain/visibility.js';
import type { OfficeRef, Page } from '../domain/wallets.js';
import { expenseCategories, expenses, wallets } from './schema.js';
import { walletScope } from './wallet-repository.js';

const { tenantId: _t, officeId: _o, ...categoryColumns } = getTableColumns(expenseCategories);

/** Postgres unique violation, which drizzle wraps with the driver error as `cause`. */
function isUniqueViolation(error: unknown): boolean {
  const code = error as { code?: string; cause?: { code?: string } } | null;
  return code?.code === '23505' || code?.cause?.code === '23505';
}

function categoryScope(office: OfficeRef) {
  return and(
    eq(expenseCategories.tenantId, office.tenantId),
    eq(expenseCategories.officeId, office.officeId),
  );
}

function expenseScope(office: OfficeRef) {
  return and(eq(expenses.tenantId, office.tenantId), eq(expenses.officeId, office.officeId));
}

const expenseSelect = {
  id: expenses.id,
  number: expenses.number,
  walletId: expenses.walletId,
  categoryId: expenses.categoryId,
  categoryToken: expenseCategories.token,
  categoryName: expenseCategories.name,
  amountMinor: expenses.amountMinor,
  description: expenses.description,
  spentOn: expenses.spentOn,
  fileId: expenses.fileId,
  clientId: expenses.clientId,
  status: expenses.status,
  voidReason: expenses.voidReason,
  voidedAt: expenses.voidedAt,
  createdBy: expenses.createdBy,
  createdAt: expenses.createdAt,
};

export class DrizzleExpenseRepository implements ExpenseRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async insertCategory(
    office: OfficeRef,
    category: { readonly name: string; readonly token: string },
    tx: TransactionContext,
  ): Promise<ExpenseCategoryRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(expenseCategories)
      .values({ ...category, tenantId: office.tenantId, officeId: office.officeId })
      .onConflictDoNothing()
      .returning(categoryColumns);
    return row ?? null;
  }

  async findCategory(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<ExpenseCategoryRecord | null> {
    const query = resolveDbExecutor(this.db, tx)
      .select(categoryColumns)
      .from(expenseCategories)
      .where(and(categoryScope(office), eq(expenseCategories.id, id)));
    const [row] = tx ? await query.for('share') : await query;
    return row ?? null;
  }

  async listCategories(
    office: OfficeRef,
    tx?: TransactionContext,
  ): Promise<readonly ExpenseCategoryRecord[]> {
    return resolveDbExecutor(this.db, tx)
      .select(categoryColumns)
      .from(expenseCategories)
      .where(categoryScope(office))
      .orderBy(asc(expenseCategories.token));
  }

  async updateCategory(
    office: OfficeRef,
    id: string,
    changes: {
      readonly name?: string;
      readonly token?: string;
      readonly status?: 'active' | 'archived';
    },
    tx: TransactionContext,
  ): Promise<ExpenseCategoryRecord | null> {
    try {
      const [row] = await resolveDbExecutor(this.db, tx)
        .update(expenseCategories)
        .set(changes)
        .where(and(categoryScope(office), eq(expenseCategories.id, id)))
        .returning(categoryColumns);
      return row ?? null;
    } catch (error) {
      if (isUniqueViolation(error)) {
        return null;
      }
      throw error;
    }
  }

  async clientExists(
    office: OfficeRef,
    clientId: string,
    tx: TransactionContext,
  ): Promise<boolean> {
    // `customers` belongs to modules/commerce; a module may not import its tables.
    const result = await resolveDbExecutor(this.db, tx).execute(
      sql`select 1 from customers
        where tenant_id = ${office.tenantId} and office_id = ${office.officeId}
          and id = ${clientId} limit 1`,
    );
    return result.rows.length > 0;
  }

  async isExpenseNumberUsed(
    office: OfficeRef,
    number: string,
    tx: TransactionContext,
  ): Promise<boolean> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ id: expenses.id })
      .from(expenses)
      .where(
        and(
          eq(expenses.tenantId, office.tenantId),
          eq(expenses.officeId, office.officeId),
          eq(expenses.number, number),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async insertExpense(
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
  ): Promise<ExpenseRecord> {
    const [inserted] = await resolveDbExecutor(this.db, tx)
      .insert(expenses)
      .values({ ...expense, tenantId: office.tenantId, officeId: office.officeId })
      .returning({ id: expenses.id });
    const found = inserted ? await this.findExpense(office, inserted.id, tx) : null;
    if (!found) {
      throw new Error('Failed to insert expense');
    }
    return found;
  }

  async findExpense(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<ExpenseRecord | null> {
    const query = resolveDbExecutor(this.db, tx)
      .select(expenseSelect)
      .from(expenses)
      .innerJoin(expenseCategories, eq(expenseCategories.id, expenses.categoryId))
      .where(and(expenseScope(office), eq(expenses.id, id)));
    const [row] = tx ? await query.for('update', { of: expenses }) : await query;
    return row ?? null;
  }

  async markVoided(
    office: OfficeRef,
    id: string,
    voided: { readonly reason: string; readonly voidedBy: string | null },
    tx: TransactionContext,
  ): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .update(expenses)
      .set({
        status: 'voided',
        voidReason: voided.reason,
        voidedBy: voided.voidedBy,
        voidedAt: new Date(),
      })
      .where(and(expenseScope(office), eq(expenses.id, id)));
  }

  async listExpenses(
    office: OfficeRef,
    view: MoneyView,
    { page, pageSize, walletId, fileId, clientId, categoryId, status, from, to }: ExpenseQuery,
  ): Promise<Page<ExpenseRecord>> {
    const owner = onlyMember(view);
    const ownWallets = this.db
      .select({ id: wallets.id })
      .from(wallets)
      .where(and(walletScope(office), eq(wallets.ownerMembershipId, owner ?? '')));
    const where = and(
      expenseScope(office),
      owner ? inArray(expenses.walletId, ownWallets) : undefined,
      walletId ? eq(expenses.walletId, walletId) : undefined,
      fileId ? eq(expenses.fileId, fileId) : undefined,
      clientId ? eq(expenses.clientId, clientId) : undefined,
      categoryId ? eq(expenses.categoryId, categoryId) : undefined,
      status ? eq(expenses.status, status) : undefined,
      from ? gte(expenses.spentOn, from) : undefined,
      to ? lte(expenses.spentOn, to) : undefined,
    );
    const [items, [total]] = await Promise.all([
      this.db
        .select(expenseSelect)
        .from(expenses)
        .innerJoin(expenseCategories, eq(expenseCategories.id, expenses.categoryId))
        .where(where)
        .orderBy(desc(expenses.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ value: count() }).from(expenses).where(where),
    ]);
    return { items, totalItems: total?.value ?? 0 };
  }

  async totalsByCategoryForFile(
    office: OfficeRef,
    fileId: string,
    range: DateRange = {},
    tx?: TransactionContext,
  ): Promise<readonly CategoryTotal[]> {
    const rows = await resolveDbExecutor(this.db, tx)
      .select({
        categoryId: expenseCategories.id,
        token: expenseCategories.token,
        name: expenseCategories.name,
        total: sql<string>`sum(${expenses.amountMinor})`,
      })
      .from(expenses)
      .innerJoin(expenseCategories, eq(expenseCategories.id, expenses.categoryId))
      .where(
        and(
          expenseScope(office),
          eq(expenses.fileId, fileId),
          eq(expenses.status, 'recorded'),
          range.from ? gte(expenses.spentOn, range.from) : undefined,
          range.to ? lte(expenses.spentOn, range.to) : undefined,
        ),
      )
      .groupBy(expenseCategories.id, expenseCategories.token, expenseCategories.name)
      .orderBy(asc(expenseCategories.token));
    return rows.map(({ total, ...row }) => ({ ...row, totalMinor: Number(total) }));
  }
}
