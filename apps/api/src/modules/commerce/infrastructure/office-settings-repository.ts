import { and, asc, eq } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeCurrencyPort } from '../../tenancy/index.js';
import type { OfficeRef, OfficeSettingsRepositoryPort } from '../domain/commerce.js';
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

  async insert(input: OfficeRef & { readonly currency: string }, tx?: TransactionContext) {
    await resolveDbExecutor(this.db, tx).insert(officeSettings).values(input);
  }

  async setInitialCurrency(
    input: OfficeRef & { readonly currency?: string },
    tx?: TransactionContext,
  ): Promise<string | null> {
    const currency = input.currency ?? (await this.findTenantCurrency(input.tenantId, tx));
    if (currency) {
      await this.insert({ tenantId: input.tenantId, officeId: input.officeId, currency }, tx);
    }
    return currency;
  }

  /** The tenant's oldest setting. */
  private async findTenantCurrency(
    tenantId: OfficeRef['tenantId'],
    tx?: TransactionContext,
  ): Promise<string | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ currency: officeSettings.currency })
      .from(officeSettings)
      .where(eq(officeSettings.tenantId, tenantId))
      .orderBy(asc(officeSettings.createdAt), asc(officeSettings.officeId))
      .limit(1);
    return row?.currency ?? null;
  }
}
