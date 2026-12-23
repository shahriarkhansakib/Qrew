import { and, eq, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { NumberingCounterRepositoryPort, NumberingOfficeRef } from '../domain/numbering.js';
import { numberingCounters } from './schema.js';

export class DrizzleNumberingCounterRepository implements NumberingCounterRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async takeNext(
    office: NumberingOfficeRef,
    scope: string,
    periodKey: string,
    seedFromScope: boolean,
    tx: TransactionContext,
  ): Promise<number> {
    const c = numberingCounters;
    const scopeMax = sql`coalesce((select max(${c.lastNumber}) from ${c} where ${c.officeId} = ${office.officeId} and ${c.scope} = ${scope}), 0)`;
    const first = seedFromScope ? sql`${scopeMax} + 1` : sql`1`;
    const next = seedFromScope
      ? sql`greatest(${c.lastNumber}, ${scopeMax}) + 1`
      : sql`${c.lastNumber} + 1`;
    const result = await resolveDbExecutor(this.db, tx).execute<{ last_number: string | number }>(
      sql`insert into ${c} (tenant_id, office_id, scope, period_key, last_number)
        values (${office.tenantId}, ${office.officeId}, ${scope}, ${periodKey}, ${first})
        on conflict (office_id, scope, period_key)
        do update set last_number = ${next}
        returning last_number`,
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Failed to take a number');
    }
    return Number(row.last_number);
  }

  async setLast(
    office: NumberingOfficeRef,
    scope: string,
    periodKey: string,
    lastNumber: number,
    clearOthers: boolean,
    tx: TransactionContext,
  ): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    if (clearOthers) {
      await executor
        .delete(numberingCounters)
        .where(
          and(eq(numberingCounters.officeId, office.officeId), eq(numberingCounters.scope, scope)),
        );
    }
    await executor
      .insert(numberingCounters)
      .values({
        tenantId: office.tenantId,
        officeId: office.officeId,
        scope,
        periodKey,
        lastNumber,
      })
      .onConflictDoUpdate({
        target: [numberingCounters.officeId, numberingCounters.scope, numberingCounters.periodKey],
        set: { lastNumber },
      });
  }

  async peekLast(
    office: NumberingOfficeRef,
    scope: string,
    periodKey: string,
    seedFromScope: boolean,
    tx?: TransactionContext,
  ): Promise<number> {
    const executor = resolveDbExecutor(this.db, tx);
    const [own] = await executor
      .select({ last: numberingCounters.lastNumber })
      .from(numberingCounters)
      .where(
        and(
          eq(numberingCounters.officeId, office.officeId),
          eq(numberingCounters.scope, scope),
          eq(numberingCounters.periodKey, periodKey),
        ),
      );
    if (!seedFromScope) {
      return own?.last ?? 0;
    }
    const [max] = await executor
      .select({ last: sql<string | null>`max(${numberingCounters.lastNumber})` })
      .from(numberingCounters)
      .where(
        and(eq(numberingCounters.officeId, office.officeId), eq(numberingCounters.scope, scope)),
      );
    return Math.max(own?.last ?? 0, Number(max?.last ?? 0));
  }
}
