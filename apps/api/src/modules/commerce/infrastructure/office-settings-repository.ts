import { and, eq } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeCurrencyPort } from '../../tenancy/index.js';
import type { OfficeRef, OfficeSettingsRepositoryPort } from '../domain/commerce.js';
import { DEFAULT_CURRENCY } from '../domain/orders.js';
import { officeSettings } from './schema.js';

export class DrizzleOfficeSettingsRepository
  implements OfficeSettingsRepositoryPort, OfficeCurrencyPort
{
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

  async lockCurrencyForRead(
    { tenantId, officeId }: OfficeRef,
    tx: TransactionContext,
  ): Promise<string | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ currency: officeSettings.currency })
      .from(officeSettings)
      .where(and(eq(officeSettings.tenantId, tenantId), eq(officeSettings.officeId, officeId)))
      .for('share');
    return row?.currency ?? null;
  }

  async lockCurrencyForUpdate(
    { tenantId, officeId }: OfficeRef,
    tx: TransactionContext,
  ): Promise<string | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ currency: officeSettings.currency })
      .from(officeSettings)
      .where(and(eq(officeSettings.tenantId, tenantId), eq(officeSettings.officeId, officeId)))
      .for('update');
    return row?.currency ?? null;
  }

  async updateCurrency(
    { tenantId, officeId }: OfficeRef,
    currency: string,
    tx: TransactionContext,
  ): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .update(officeSettings)
      .set({ currency, updatedAt: new Date() })
      .where(and(eq(officeSettings.tenantId, tenantId), eq(officeSettings.officeId, officeId)));
  }

  async insert(input: OfficeRef & { readonly currency: string }, tx?: TransactionContext) {
    await resolveDbExecutor(this.db, tx).insert(officeSettings).values(input);
  }

  async setInitialCurrency(input: OfficeRef, tx?: TransactionContext): Promise<string> {
    await this.insert(
      { tenantId: input.tenantId, officeId: input.officeId, currency: DEFAULT_CURRENCY },
      tx,
    );
    return DEFAULT_CURRENCY;
  }
}
