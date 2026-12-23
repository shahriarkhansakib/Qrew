import { and, eq, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../db/client.js';
import type { OfficeCurrencyRelabelPort, OfficeRef } from '../modules/commerce/index.js';
import { orders, productVariants } from '../modules/commerce/infrastructure/schema.js';
import { ledgerEntries, payments } from '../modules/finances/infrastructure/schema.js';
import { invoices, invoiceTemplates } from '../modules/invoices/infrastructure/schema.js';
import {
  expenses,
  requisitions,
  walletTransactions,
} from '../modules/wallets/infrastructure/schema.js';
import type { TransactionContext } from '../shared/unit-of-work.js';

/**
 * Cross-module Drizzle adapter for relabeling an office's currency and checking whether any
 * monetary amount already exists in the office (products, orders, invoices, ledger, payments,
 * wallet requisitions/transactions, and expenses).
 */
export class DrizzleOfficeCurrencyRelabelAdapter implements OfficeCurrencyRelabelPort {
  constructor(private readonly db: AppDatabase) {}

  async hasAnyAmount({ tenantId, officeId }: OfficeRef, tx: TransactionContext): Promise<boolean> {
    const executor = resolveDbExecutor(this.db, tx);
    const result = await executor.execute<{ has_amounts: boolean }>(sql`
      SELECT (
        EXISTS (SELECT 1 FROM ${productVariants} WHERE ${productVariants.tenantId} = ${tenantId} AND ${productVariants.officeId} = ${officeId})
        OR EXISTS (SELECT 1 FROM ${orders} WHERE ${orders.tenantId} = ${tenantId} AND ${orders.officeId} = ${officeId})
        OR EXISTS (SELECT 1 FROM ${invoices} WHERE ${invoices.tenantId} = ${tenantId} AND ${invoices.officeId} = ${officeId} AND ${invoices.inOfficeCurrency})
        OR EXISTS (SELECT 1 FROM ${ledgerEntries} WHERE ${ledgerEntries.tenantId} = ${tenantId} AND ${ledgerEntries.officeId} = ${officeId} AND ${ledgerEntries.currency} IS NULL)
        OR EXISTS (SELECT 1 FROM ${payments} WHERE ${payments.tenantId} = ${tenantId} AND ${payments.officeId} = ${officeId} AND ${payments.currency} IS NULL)
        OR EXISTS (SELECT 1 FROM ${requisitions} WHERE ${requisitions.tenantId} = ${tenantId} AND ${requisitions.officeId} = ${officeId})
        OR EXISTS (SELECT 1 FROM ${walletTransactions} WHERE ${walletTransactions.tenantId} = ${tenantId} AND ${walletTransactions.officeId} = ${officeId})
        OR EXISTS (SELECT 1 FROM ${expenses} WHERE ${expenses.tenantId} = ${tenantId} AND ${expenses.officeId} = ${officeId})
      ) AS has_amounts
    `);
    return Boolean(result.rows[0]?.has_amounts);
  }

  async hasRecordedMoneyIn(
    { tenantId, officeId }: OfficeRef,
    currency: string,
    tx: TransactionContext,
  ): Promise<boolean> {
    const executor = resolveDbExecutor(this.db, tx);
    const result = await executor.execute<{ found: boolean }>(sql`
      SELECT (
        EXISTS (SELECT 1 FROM ${ledgerEntries} WHERE ${ledgerEntries.tenantId} = ${tenantId} AND ${ledgerEntries.officeId} = ${officeId} AND ${ledgerEntries.currency} = ${currency})
        OR EXISTS (SELECT 1 FROM ${payments} WHERE ${payments.tenantId} = ${tenantId} AND ${payments.officeId} = ${officeId} AND ${payments.currency} = ${currency})
        OR EXISTS (SELECT 1 FROM ${invoices} WHERE ${invoices.tenantId} = ${tenantId} AND ${invoices.officeId} = ${officeId} AND ${invoices.status} = 'issued' AND NOT ${invoices.inOfficeCurrency} AND ${invoices.currency} = ${currency})
      ) AS found
    `);
    return Boolean(result.rows[0]?.found);
  }

  async relabelStoredCurrencies(
    { tenantId, officeId }: OfficeRef,
    currency: string,
    tx: TransactionContext,
  ): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    await executor
      .update(orders)
      .set({ currency })
      .where(and(eq(orders.tenantId, tenantId), eq(orders.officeId, officeId)));
    /*
     * Ledger entries, payments and templates in the office currency name no currency, so they
     * follow by themselves. Issued and void invoices keep what they printed.
     */
    await executor
      .update(invoices)
      .set({ currency })
      .where(
        and(
          eq(invoices.tenantId, tenantId),
          eq(invoices.officeId, officeId),
          eq(invoices.status, 'draft'),
          eq(invoices.inOfficeCurrency, true),
        ),
      );
    /* Drafts and templates in the new currency are in the office currency from now on. */
    await executor
      .update(invoices)
      .set({ inOfficeCurrency: true })
      .where(
        and(
          eq(invoices.tenantId, tenantId),
          eq(invoices.officeId, officeId),
          eq(invoices.status, 'draft'),
          eq(invoices.currency, currency),
        ),
      );
    await executor
      .update(invoiceTemplates)
      .set({ currency: null })
      .where(
        and(
          eq(invoiceTemplates.tenantId, tenantId),
          eq(invoiceTemplates.officeId, officeId),
          eq(invoiceTemplates.currency, currency),
        ),
      );
  }
}
