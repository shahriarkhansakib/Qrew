import { and, asc, count, desc, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { type MoneyView, onlyMember } from '../domain/visibility.js';
import type {
  NewWalletTransaction,
  OfficeRef,
  Page,
  PageQuery,
  RequisitionDecisionRecord,
  RequisitionQuery,
  RequisitionRecord,
  WalletRecord,
  WalletRepositoryPort,
  WalletTransactionRecord,
  WalletWithBalance,
} from '../domain/wallets.js';
import { requisitionDecisions, requisitions, wallets, walletTransactions } from './schema.js';

const { tenantId: _t, officeId: _o, ...walletColumns } = getTableColumns(wallets);
const { tenantId: _t2, officeId: _o2, ...transactionColumns } = getTableColumns(walletTransactions);

export function walletScope(office: OfficeRef) {
  return and(eq(wallets.tenantId, office.tenantId), eq(wallets.officeId, office.officeId));
}

function requisitionScope(office: OfficeRef) {
  return and(
    eq(requisitions.tenantId, office.tenantId),
    eq(requisitions.officeId, office.officeId),
  );
}

export class DrizzleWalletRepository implements WalletRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async isOfficeMember(office: OfficeRef, membershipId: string): Promise<boolean> {
    // `office_assignments` belongs to modules/tenancy; a module may not import its tables.
    const result = await this.db.execute(
      sql`select 1 from office_assignments
        where tenant_id = ${office.tenantId} and office_id = ${office.officeId}
          and membership_id = ${membershipId} and status = 'active' limit 1`,
    );
    return result.rows.length > 0;
  }

  async insertWallet(
    office: OfficeRef,
    wallet: { readonly ownerMembershipId: string; readonly name: string },
    tx: TransactionContext,
  ): Promise<WalletRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(wallets)
      .values({ ...wallet, tenantId: office.tenantId, officeId: office.officeId })
      .onConflictDoNothing()
      .returning(walletColumns);
    return row ?? null;
  }

  async findWallet(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<WalletRecord | null> {
    const query = resolveDbExecutor(this.db, tx)
      .select(walletColumns)
      .from(wallets)
      .where(and(walletScope(office), eq(wallets.id, id)));
    const [row] = tx ? await query.for('update') : await query;
    return row ?? null;
  }

  async findWalletByOwner(
    office: OfficeRef,
    membershipId: string,
    tx?: TransactionContext,
  ): Promise<WalletRecord | null> {
    const query = resolveDbExecutor(this.db, tx)
      .select(walletColumns)
      .from(wallets)
      .where(and(walletScope(office), eq(wallets.ownerMembershipId, membershipId)));
    const [row] = tx ? await query.for('update') : await query;
    return row ?? null;
  }

  async listWallets(office: OfficeRef, view: MoneyView, { page, pageSize }: PageQuery) {
    const owner = onlyMember(view);
    const where = and(
      walletScope(office),
      owner ? eq(wallets.ownerMembershipId, owner) : undefined,
    );
    const balance = sql<string>`coalesce(sum(${walletTransactions.amountMinor}), 0)`;
    const [rows, [total]] = await Promise.all([
      this.db
        .select({ ...walletColumns, balance })
        .from(wallets)
        .leftJoin(walletTransactions, eq(walletTransactions.walletId, wallets.id))
        .where(where)
        .groupBy(wallets.id)
        .orderBy(asc(wallets.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ value: count() }).from(wallets).where(where),
    ]);
    const items: WalletWithBalance[] = rows.map(({ balance: raw, ...wallet }) => ({
      ...wallet,
      balanceMinor: Number(raw),
    }));
    return { items, totalItems: total?.value ?? 0 };
  }

  async getBalance(office: OfficeRef, walletId: string, tx?: TransactionContext): Promise<number> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ total: sql<string>`coalesce(sum(${walletTransactions.amountMinor}), 0)` })
      .from(walletTransactions)
      .where(
        and(
          eq(walletTransactions.tenantId, office.tenantId),
          eq(walletTransactions.officeId, office.officeId),
          eq(walletTransactions.walletId, walletId),
        ),
      );
    return Number(row?.total ?? 0);
  }

  async insertTransaction(
    office: OfficeRef,
    transaction: NewWalletTransaction & { readonly balanceAfterMinor: number },
    tx: TransactionContext,
  ): Promise<WalletTransactionRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(walletTransactions)
      .values({ ...transaction, tenantId: office.tenantId, officeId: office.officeId })
      .returning(transactionColumns);
    if (!row) {
      throw new Error('Failed to insert wallet transaction');
    }
    return row;
  }

  async listTransactions(
    office: OfficeRef,
    walletId: string,
    { page, pageSize }: PageQuery,
  ): Promise<Page<WalletTransactionRecord>> {
    const where = and(
      eq(walletTransactions.tenantId, office.tenantId),
      eq(walletTransactions.officeId, office.officeId),
      eq(walletTransactions.walletId, walletId),
    );
    const [items, [total]] = await Promise.all([
      this.db
        .select(transactionColumns)
        .from(walletTransactions)
        .where(where)
        // UUIDv7 ids are made while the wallet row is locked, so they follow the ledger order.
        .orderBy(desc(walletTransactions.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ value: count() }).from(walletTransactions).where(where),
    ]);
    return { items, totalItems: total?.value ?? 0 };
  }

  async isRequisitionNumberUsed(
    office: OfficeRef,
    number: string,
    tx: TransactionContext,
  ): Promise<boolean> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ id: requisitions.id })
      .from(requisitions)
      .where(
        and(
          eq(requisitions.tenantId, office.tenantId),
          eq(requisitions.officeId, office.officeId),
          eq(requisitions.number, number),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async insertRequisition(
    office: OfficeRef,
    requisition: {
      readonly number: string;
      readonly walletId: string;
      readonly fileId: string | null;
      readonly requestedBy: string | null;
      readonly requestedAmountMinor: number;
      readonly purpose: string;
    },
    tx: TransactionContext,
  ): Promise<RequisitionRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(requisitions)
      .values({ ...requisition, tenantId: office.tenantId, officeId: office.officeId })
      .returning();
    if (!row) {
      throw new Error('Failed to insert requisition');
    }
    return toRequisition(row, []);
  }

  async findRequisition(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<RequisitionRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const query = executor
      .select()
      .from(requisitions)
      .where(and(requisitionScope(office), eq(requisitions.id, id)));
    const [row] = tx ? await query.for('update') : await query;
    if (!row) {
      return null;
    }
    const decisions = await this.decisionsFor([row.id], tx);
    return toRequisition(row, decisions.get(row.id) ?? []);
  }

  async listRequisitions(
    office: OfficeRef,
    view: MoneyView,
    { page, pageSize, walletId, fileId, status }: RequisitionQuery,
  ): Promise<Page<RequisitionRecord>> {
    const requester = onlyMember(view);
    const where = and(
      requisitionScope(office),
      requester ? eq(requisitions.requestedBy, requester) : undefined,
      walletId ? eq(requisitions.walletId, walletId) : undefined,
      fileId ? eq(requisitions.fileId, fileId) : undefined,
      status ? eq(requisitions.status, status) : undefined,
    );
    const [rows, [total]] = await Promise.all([
      this.db
        .select()
        .from(requisitions)
        .where(where)
        .orderBy(desc(requisitions.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ value: count() }).from(requisitions).where(where),
    ]);
    const decisions = await this.decisionsFor(rows.map((row) => row.id));
    return {
      items: rows.map((row) => toRequisition(row, decisions.get(row.id) ?? [])),
      totalItems: total?.value ?? 0,
    };
  }

  async recordDecision(
    office: OfficeRef,
    requisitionId: string,
    decision: {
      readonly step: number;
      readonly decision: 'approve' | 'reject';
      readonly decidedBy: string | null;
      readonly reason: string | null;
      readonly approvedAmountMinor?: number | null;
    },
    status: 'approved' | 'rejected',
    tx: TransactionContext,
  ): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    const { approvedAmountMinor, ...decisionRow } = decision;
    await executor.insert(requisitionDecisions).values({
      ...decisionRow,
      requisitionId,
      tenantId: office.tenantId,
      officeId: office.officeId,
    });
    await executor
      .update(requisitions)
      .set(
        approvedAmountMinor === undefined || approvedAmountMinor === null
          ? { status }
          : { status, approvedAmountMinor },
      )
      .where(and(requisitionScope(office), eq(requisitions.id, requisitionId)));
  }

  async markDisbursed(
    office: OfficeRef,
    requisitionId: string,
    disbursedBy: string | null,
    tx: TransactionContext,
  ): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .update(requisitions)
      .set({ status: 'disbursed', disbursedBy, disbursedAt: new Date() })
      .where(and(requisitionScope(office), eq(requisitions.id, requisitionId)));
  }

  private async decisionsFor(
    ids: readonly string[],
    tx?: TransactionContext,
  ): Promise<Map<string, RequisitionDecisionRecord[]>> {
    const byRequisition = new Map<string, RequisitionDecisionRecord[]>();
    if (ids.length === 0) {
      return byRequisition;
    }
    const rows = await resolveDbExecutor(this.db, tx)
      .select()
      .from(requisitionDecisions)
      .where(inArray(requisitionDecisions.requisitionId, [...ids]))
      .orderBy(asc(requisitionDecisions.step));
    for (const row of rows) {
      const list = byRequisition.get(row.requisitionId) ?? [];
      list.push({
        step: row.step,
        decision: row.decision,
        decidedBy: row.decidedBy,
        reason: row.reason,
        createdAt: row.createdAt,
      });
      byRequisition.set(row.requisitionId, list);
    }
    return byRequisition;
  }
}

function toRequisition(
  row: typeof requisitions.$inferSelect,
  decisions: readonly RequisitionDecisionRecord[],
): RequisitionRecord {
  return {
    id: row.id,
    number: row.number,
    walletId: row.walletId,
    fileId: row.fileId,
    requestedBy: row.requestedBy,
    requestedAmountMinor: row.requestedAmountMinor,
    approvedAmountMinor: row.approvedAmountMinor,
    purpose: row.purpose,
    status: row.status,
    disbursedBy: row.disbursedBy,
    disbursedAt: row.disbursedAt,
    createdAt: row.createdAt,
    decisions,
  };
}
