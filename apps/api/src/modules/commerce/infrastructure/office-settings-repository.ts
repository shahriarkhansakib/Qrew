import { and, eq } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeRef, OfficeSettingsRepositoryPort } from '../domain/commerce.js';
import { officeSettings } from './schema.js';

export class DrizzleOfficeSettingsRepository implements OfficeSettingsRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async findCurrency(
    { tenantId, officeId }: OfficeRef,
    tx?: TransactionContext,
  ): Promise<string | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ currency: officeSettings.currency })
      .from(officeSettings)
      .where(and(eq(officeSettings.tenantId, tenantId), eq(officeSettings.officeId, officeId)));
    return row?.currency ?? null;
  }

  async insert(input: OfficeRef & { readonly currency: string }, tx?: TransactionContext) {
    await resolveDbExecutor(this.db, tx).insert(officeSettings).values(input);
  }
}
