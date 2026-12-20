import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { generateId } from '../../../shared/id.js';
import { customers } from '../../commerce/infrastructure/schema.js';

/**
 * A payment received from a client. Never deleted: a void keeps the row and says why. Rows
 * cascade only with their client (and so their office), never on their own.
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    clientId: uuid('client_id').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    paidOn: date('paid_on', { mode: 'string' }).notNull(),
    method: text('method', {
      enum: ['cash', 'bank_transfer', 'card', 'mobile_wallet', 'cheque', 'other'],
    }).notNull(),
    reference: text('reference'),
    note: text('note'),
    status: text('status', { enum: ['recorded', 'voided'] })
      .notNull()
      .default('recorded'),
    /** Tenant membership ids. No FK, so the history outlives a removed member. */
    recordedBy: uuid('recorded_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: uuid('voided_by'),
    voidReason: text('void_reason'),
  },
  (t) => [
    foreignKey({
      name: 'payments_client_fk',
      columns: [t.tenantId, t.officeId, t.clientId],
      foreignColumns: [customers.tenantId, customers.officeId, customers.id],
    }).onDelete('cascade'),
    unique('payments_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    index('payments_client_idx').on(t.officeId, t.clientId, t.id),
    check('payments_amount_check', sql`${t.amountMinor} > 0`),
    check(
      'payments_void_check',
      sql`(${t.status} = 'voided') = (${t.voidedAt} IS NOT NULL AND ${t.voidReason} IS NOT NULL)`,
    ),
  ],
);

/**
 * Append-only client ledger. `amount_minor` is signed from the client's side (positive: owes
 * more). Nothing updates or deletes a row; corrections are new entries.
 */
export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    clientId: uuid('client_id').notNull(),
    kind: text('kind', {
      enum: [
        'charge',
        'charge_reversal',
        'payment',
        'payment_reversal',
        'credit_applied',
        'adjustment',
      ],
    }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    /** Credit set aside by a `credit_applied` entry; null for every other kind. */
    appliedMinor: bigint('applied_minor', { mode: 'number' }),
    occurredOn: date('occurred_on', { mode: 'string' }).notNull(),
    reason: text('reason'),
    paymentId: uuid('payment_id'),
    /** What posted a charge (for example `invoice`), for the invoice engine. */
    sourceType: text('source_type'),
    sourceId: uuid('source_id'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'ledger_entries_client_fk',
      columns: [t.tenantId, t.officeId, t.clientId],
      foreignColumns: [customers.tenantId, customers.officeId, customers.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'ledger_entries_payment_fk',
      columns: [t.tenantId, t.officeId, t.paymentId],
      foreignColumns: [payments.tenantId, payments.officeId, payments.id],
    }).onDelete('cascade'),
    index('ledger_entries_client_idx').on(t.officeId, t.clientId, t.occurredOn, t.id),
    check(
      'ledger_entries_sign_check',
      sql`(${t.kind} IN ('charge', 'payment_reversal') AND ${t.amountMinor} > 0)
        OR (${t.kind} IN ('charge_reversal', 'payment') AND ${t.amountMinor} < 0)
        OR (${t.kind} = 'credit_applied' AND ${t.amountMinor} = 0)
        OR (${t.kind} = 'adjustment' AND ${t.amountMinor} <> 0)`,
    ),
    check(
      'ledger_entries_applied_check',
      sql`(${t.kind} = 'credit_applied') = (${t.appliedMinor} IS NOT NULL AND ${t.appliedMinor} > 0)`,
    ),
    check(
      'ledger_entries_payment_check',
      sql`(${t.kind} IN ('payment', 'payment_reversal')) = (${t.paymentId} IS NOT NULL)`,
    ),
    check(
      'ledger_entries_reason_check',
      sql`${t.kind} NOT IN ('adjustment', 'payment_reversal') OR ${t.reason} IS NOT NULL`,
    ),
  ],
);
