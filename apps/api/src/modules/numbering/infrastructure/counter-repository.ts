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
    const first = seedFromScope
      ? sql`coalesce((select max(${c.lastNumber}) from ${c} where ${c.officeId} = ${office.officeId} and ${c.scope} = ${scope}), 0) + 1`
      : sql`1`;
    const result = await resolveDbExecutor(this.db, tx).execute<{ last_number: string | number }>(
      sql`insert into ${c} (tenant_id, office_id, scope, period_key, last_number)
        values (${office.tenantId}, ${office.officeId}, ${scope}, ${periodKey}, ${first})
        on conflict (office_id, scope, period_key)
        do update set last_number = ${c.lastNumber} + 1
        returning last_number`,
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Failed to take a number');
    }
    return Number(row.last_number);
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
    if (own) {
      return own.last;
    }
    if (!seedFromScope) {
      return 0;
    }
    const [max] = await executor
      .select({ last: sql<string | null>`max(${numberingCounters.lastNumber})` })
      .from(numberingCounters)
      .where(
        and(eq(numberingCounters.officeId, office.officeId), eq(numberingCounters.scope, scope)),
      );
    return Number(max?.last ?? 0);
  }
}
