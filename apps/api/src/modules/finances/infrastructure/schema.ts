import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { generateId } from '../../../shared/id.js';
import { customers } from '../../commerce/infrastructure/schema.js';
import { opsFiles } from '../../files/infrastructure/schema.js';
import { offices } from '../../tenancy/infrastructure/schema.js';

/** The clients table, so repositories can join names without importing another module. */
export { customers as clientRows };

/** A way of paying, per office. Archived, never deleted: old payments keep pointing at it. */
export const paymentMethods = pgTable(
  'payment_methods',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    name: text('name').notNull(),
    status: text('status', { enum: ['active', 'archived'] })
      .notNull()
      .default('active'),
    sortOrder: integer('sort_order').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'payment_methods_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    unique('payment_methods_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    uniqueIndex('payment_methods_office_name_uq').on(t.officeId, sql`lower(${t.name})`),
  ],
);

/**
 * A payment received from a client. Never deleted: a void keeps the row and says why.
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    clientId: uuid('client_id').notNull(),
    /** Money-receipt number from the numbering service. */
    number: text('number').notNull(),
    /** The file the payment is for. */
    fileId: uuid('file_id'),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    /** `null`: the office currency, whatever it is at the time. */
    currency: text('currency'),
    paidOn: date('paid_on', { mode: 'string' }).notNull(),
    methodId: uuid('method_id').notNull(),
    /** The method's name when the payment was recorded. */
    methodName: text('method_name').notNull(),
    reference: text('reference'),
    note: text('note'),
    status: text('status', { enum: ['recorded', 'voided'] })
      .notNull()
      .default('recorded'),
    /** Tenant membership ids. No FK, so the history outlives a removed member. */
    recordedBy: uuid('recorded_by'),
    /** Staff member who collected cash for this payment; credits their wallet. */
    receivedBy: uuid('received_by'),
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
    }).onDelete('restrict'),
    foreignKey({
      name: 'payments_method_fk',
      columns: [t.tenantId, t.officeId, t.methodId],
      foreignColumns: [paymentMethods.tenantId, paymentMethods.officeId, paymentMethods.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'payments_file_fk',
      columns: [t.tenantId, t.officeId, t.fileId],
      foreignColumns: [opsFiles.tenantId, opsFiles.officeId, opsFiles.id],
    }).onDelete('restrict'),
    unique('payments_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    index('payments_client_idx').on(t.officeId, t.clientId, t.id),
    index('payments_office_paid_idx').on(t.officeId, t.paidOn, t.id),
    check('payments_amount_check', sql`${t.amountMinor} > 0`),
    check('payments_currency_check', sql`${t.currency} ~ '^[A-Z]{3}$'`),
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
      enum: ['charge', 'charge_reversal', 'payment', 'payment_reversal', 'adjustment'],
    }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    /** `null`: the office currency, whatever it is at the time. */
    currency: text('currency'),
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
    }).onDelete('restrict'),
    foreignKey({
      name: 'ledger_entries_payment_fk',
      columns: [t.tenantId, t.officeId, t.paymentId],
      foreignColumns: [payments.tenantId, payments.officeId, payments.id],
    }).onDelete('cascade'),
    index('ledger_entries_client_idx').on(t.officeId, t.clientId, t.occurredOn, t.id),
    check('ledger_entries_currency_check', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      'ledger_entries_sign_check',
      sql`(${t.kind} IN ('charge', 'payment_reversal') AND ${t.amountMinor} > 0)
        OR (${t.kind} IN ('charge_reversal', 'payment') AND ${t.amountMinor} < 0)
        OR (${t.kind} = 'adjustment' AND ${t.amountMinor} <> 0)`,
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
