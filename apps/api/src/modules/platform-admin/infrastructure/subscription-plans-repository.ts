import type { Iso4217CurrencyCode } from '@qrew/contracts';
import { and, asc, count, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { PaginatedResult, PaginationInput } from '../domain/oversight.js';
import {
  BUILT_IN_PLANS,
  type BuiltInPlanSeed,
  type CreateSubscriptionPlanRecordInput,
  type SubscriptionPlanRecord,
  type SubscriptionPlansRepositoryPort,
  type UpdateSubscriptionPlanRecordPatch,
} from '../domain/subscription-plans.js';
import { subscriptionPlans } from './schema.js';

export class DrizzleSubscriptionPlansRepository implements SubscriptionPlansRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async ensureBuiltInPlansSeeded(tx?: TransactionContext): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    const [existing] = await executor
      .select({ value: count() })
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.isCustom, false));

    if (Number(existing?.value ?? 0) >= BUILT_IN_PLANS.length) {
      return;
    }

    for (const seed of BUILT_IN_PLANS) {
      await executor
        .insert(subscriptionPlans)
        .values({
          key: seed.key,
          name: seed.name,
          tagline: seed.tagline,
          badge: seed.badge,
          accentColor: seed.accentColor,
          currency: seed.currency,
          monthlyPriceMinor: seed.monthlyPriceMinor,
          annualPriceMinor: seed.annualPriceMinor,
          isPopular: seed.isPopular,
          isCustom: false,
          auditRetention: seed.auditRetention,
          supportSla: seed.supportSla,
          quotas: seed.quotas,
          entitlements: [...seed.entitlements],
          sortOrder: seed.sortOrder,
        })
        .onConflictDoNothing();
    }
  }

  async listPlans(
    pagination: PaginationInput,
    tx?: TransactionContext,
  ): Promise<PaginatedResult<SubscriptionPlanRecord>> {
    const executor = resolveDbExecutor(this.db, tx);
    const offset = (pagination.page - 1) * pagination.pageSize;
    const [totalRow] = await executor.select({ value: count() }).from(subscriptionPlans);
    const totalItems = Number(totalRow?.value ?? 0);
    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / pagination.pageSize);

    const rows = await executor
      .select()
      .from(subscriptionPlans)
      .orderBy(
        asc(subscriptionPlans.sortOrder),
        asc(subscriptionPlans.createdAt),
        asc(subscriptionPlans.id),
      )
      .limit(pagination.pageSize)
      .offset(offset);

    return {
      items: rows.map((row) => this.toRecord(row)),
      meta: {
        page: pagination.page,
        pageSize: pagination.pageSize,
        totalItems,
        totalPages,
      },
    };
  }

  async findPlanById(
    planId: string,
    tx?: TransactionContext,
  ): Promise<SubscriptionPlanRecord | null> {
    const executor = resolveDbExecutor(this.db, tx);
    const [row] = await executor
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.id, planId.toLowerCase()))
      .limit(1);

    return row ? this.toRecord(row) : null;
  }

  async findNameAndKeyConflicts(
    input: { readonly name: string; readonly key: string; readonly excludePlanId?: string },
    tx?: TransactionContext,
  ): Promise<readonly ('name' | 'key')[]> {
    const executor = resolveDbExecutor(this.db, tx);
    const nameLower = input.name.toLowerCase();
    const keyLower = input.key.toLowerCase();
    const matchCondition = or(
      eq(sql`lower(${subscriptionPlans.name})`, nameLower),
      eq(sql`lower(${subscriptionPlans.key})`, keyLower),
    );
    const whereClause = input.excludePlanId
      ? and(ne(subscriptionPlans.id, input.excludePlanId.toLowerCase()), matchCondition)
      : matchCondition;

    const rows = await executor
      .select({ name: subscriptionPlans.name, key: subscriptionPlans.key })
      .from(subscriptionPlans)
      .where(whereClause);

    const conflicts: ('name' | 'key')[] = [];
    if (rows.some((row) => row.name.toLowerCase() === nameLower)) {
      conflicts.push('name');
    }
    if (rows.some((row) => row.key.toLowerCase() === keyLower)) {
      conflicts.push('key');
    }
    return conflicts;
  }

  async clearPopularPlans(excludePlanId?: string, tx?: TransactionContext): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    const baseCondition = eq(subscriptionPlans.isPopular, true);
    const whereClause = excludePlanId
      ? and(baseCondition, ne(subscriptionPlans.id, excludePlanId.toLowerCase()))
      : baseCondition;

    const popularRows = await executor
      .select({ id: subscriptionPlans.id, badge: subscriptionPlans.badge })
      .from(subscriptionPlans)
      .where(whereClause);

    if (popularRows.length === 0) return;

    const now = new Date();
    const popularIds = popularRows.map((row) => row.id);
    await executor
      .update(subscriptionPlans)
      .set({ isPopular: false, updatedAt: now })
      .where(inArray(subscriptionPlans.id, popularIds));

    const badgeIds = popularRows
      .filter((row) => row.badge === 'Most Popular' || row.badge === 'Best Choice')
      .map((row) => row.id);

    if (badgeIds.length > 0) {
      await executor
        .update(subscriptionPlans)
        .set({ badge: '', updatedAt: now })
        .where(inArray(subscriptionPlans.id, badgeIds));
    }
  }

  async insertPlan(
    input: CreateSubscriptionPlanRecordInput,
    tx?: TransactionContext,
  ): Promise<SubscriptionPlanRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const [row] = await executor
      .insert(subscriptionPlans)
      .values({
        key: input.key,
        name: input.name,
        tagline: input.tagline,
        badge: input.badge,
        accentColor: input.accentColor,
        currency: input.currency,
        monthlyPriceMinor: input.monthlyPriceMinor,
        annualPriceMinor: input.annualPriceMinor,
        isPopular: input.isPopular,
        isCustom: true,
        auditRetention: input.auditRetention,
        supportSla: input.supportSla,
        quotas: input.quotas,
        entitlements: [...input.entitlements],
        sortOrder: 100,
      })
      .returning();

    if (!row) throw new Error('Failed to insert subscription plan');
    return this.toRecord(row);
  }

  async updatePlan(
    planId: string,
    patch: UpdateSubscriptionPlanRecordPatch,
    tx?: TransactionContext,
  ): Promise<SubscriptionPlanRecord> {
    const executor = resolveDbExecutor(this.db, tx);
    const [row] = await executor
      .update(subscriptionPlans)
      .set({
        ...(patch.key !== undefined ? { key: patch.key } : {}),
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.tagline !== undefined ? { tagline: patch.tagline } : {}),
        ...(patch.badge !== undefined ? { badge: patch.badge } : {}),
        ...(patch.accentColor !== undefined ? { accentColor: patch.accentColor } : {}),
        ...(patch.currency !== undefined ? { currency: patch.currency } : {}),
        ...(patch.monthlyPriceMinor !== undefined
          ? { monthlyPriceMinor: patch.monthlyPriceMinor }
          : {}),
        ...(patch.annualPriceMinor !== undefined
          ? { annualPriceMinor: patch.annualPriceMinor }
          : {}),
        ...(patch.isPopular !== undefined ? { isPopular: patch.isPopular } : {}),
        ...(patch.auditRetention !== undefined ? { auditRetention: patch.auditRetention } : {}),
        ...(patch.supportSla !== undefined ? { supportSla: patch.supportSla } : {}),
        ...(patch.quotas !== undefined ? { quotas: patch.quotas } : {}),
        ...(patch.entitlements !== undefined ? { entitlements: [...patch.entitlements] } : {}),
        updatedAt: new Date(),
      })
      .where(eq(subscriptionPlans.id, planId.toLowerCase()))
      .returning();

    if (!row) throw new Error('Subscription plan not found');
    return this.toRecord(row);
  }

  async deletePlan(planId: string, tx?: TransactionContext): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    await executor.delete(subscriptionPlans).where(eq(subscriptionPlans.id, planId.toLowerCase()));
  }

  async listCustomPlans(tx?: TransactionContext): Promise<readonly SubscriptionPlanRecord[]> {
    const executor = resolveDbExecutor(this.db, tx);
    const rows = await executor
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.isCustom, true))
      .orderBy(asc(subscriptionPlans.createdAt), asc(subscriptionPlans.id));

    return rows.map((row) => this.toRecord(row));
  }

  async deleteCustomPlans(tx?: TransactionContext): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    await executor.delete(subscriptionPlans).where(eq(subscriptionPlans.isCustom, true));
  }

  async restoreBuiltInPlan(seed: BuiltInPlanSeed, tx?: TransactionContext): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    await executor
      .update(subscriptionPlans)
      .set({
        tagline: seed.tagline,
        badge: seed.badge,
        accentColor: seed.accentColor,
        currency: seed.currency,
        monthlyPriceMinor: seed.monthlyPriceMinor,
        annualPriceMinor: seed.annualPriceMinor,
        isPopular: seed.isPopular,
        auditRetention: seed.auditRetention,
        supportSla: seed.supportSla,
        quotas: seed.quotas,
        entitlements: [...seed.entitlements],
        sortOrder: seed.sortOrder,
        updatedAt: new Date(),
      })
      .where(eq(sql`lower(${subscriptionPlans.key})`, seed.key.toLowerCase()));
  }

  private toRecord(row: typeof subscriptionPlans.$inferSelect): SubscriptionPlanRecord {
    return {
      id: row.id,
      key: row.key,
      name: row.name,
      tagline: row.tagline,
      badge: row.badge,
      accentColor: row.accentColor,
      currency: row.currency as Iso4217CurrencyCode,
      monthlyPriceMinor: row.monthlyPriceMinor,
      annualPriceMinor: row.annualPriceMinor,
      isPopular: row.isPopular,
      isCustom: row.isCustom,
      auditRetention: row.auditRetention,
      supportSla: row.supportSla,
      quotas: row.quotas,
      entitlements: row.entitlements,
      sortOrder: row.sortOrder,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
