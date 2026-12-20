import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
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
import { offices } from '../../tenancy/infrastructure/schema.js';

/** One wallet per office member. The balance is never stored: it is the sum of the ledger. */
export const wallets = pgTable(
  'wallets',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    /** Tenant membership id. No FK, so the wallet and its history outlive a removed member. */
    ownerMembershipId: uuid('owner_membership_id').notNull(),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'wallets_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    unique('wallets_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    uniqueIndex('wallets_office_owner_uq').on(t.officeId, t.ownerMembershipId),
  ],
);

export const requisitions = pgTable(
  'requisitions',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    walletId: uuid('wallet_id').notNull(),
    requestedBy: uuid('requested_by'),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    purpose: text('purpose').notNull(),
    status: text('status', { enum: ['pending', 'approved', 'rejected', 'disbursed'] })
      .notNull()
      .default('pending'),
    disbursedBy: uuid('disbursed_by'),
    disbursedAt: timestamp('disbursed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'requisitions_wallet_fk',
      columns: [t.tenantId, t.officeId, t.walletId],
      foreignColumns: [wallets.tenantId, wallets.officeId, wallets.id],
    }).onDelete('cascade'),
    unique('requisitions_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    index('requisitions_office_status_idx').on(t.officeId, t.status, t.id),
    index('requisitions_wallet_idx').on(t.walletId, t.id),
    check('requisitions_amount_check', sql`${t.amountMinor} > 0`),
  ],
);

/**
 * One row per approval step. Today every requisition has one step; a configurable chain
 * (several steps, amount thresholds) adds rows and step numbers, not columns.
 */
export const requisitionDecisions = pgTable(
  'requisition_decisions',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    requisitionId: uuid('requisition_id').notNull(),
    step: integer('step').notNull().default(1),
    decision: text('decision', { enum: ['approve', 'reject'] }).notNull(),
    decidedBy: uuid('decided_by'),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'requisition_decisions_requisition_fk',
      columns: [t.tenantId, t.officeId, t.requisitionId],
      foreignColumns: [requisitions.tenantId, requisitions.officeId, requisitions.id],
    }).onDelete('cascade'),
    unique('requisition_decisions_step_uq').on(t.requisitionId, t.step),
  ],
);

export const expenseCategories = pgTable(
  'expense_categories',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    name: text('name').notNull(),
    /** Upper case; formulas read it as `EXP_<TOKEN>`. Expenses point at the id, so a rename keeps history. */
    token: text('token').notNull(),
    status: text('status', { enum: ['active', 'archived'] })
      .notNull()
      .default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'expense_categories_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    unique('expense_categories_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    unique('expense_categories_office_token_uq').on(t.officeId, t.token),
  ],
);

export const expenses = pgTable(
  'expenses',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    walletId: uuid('wallet_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    description: text('description').notNull(),
    /** The ops file this cost belongs to. Files have no table yet, so there is no FK. */
    fileId: uuid('file_id'),
    clientId: uuid('client_id'),
    status: text('status', { enum: ['recorded', 'voided'] })
      .notNull()
      .default('recorded'),
    voidReason: text('void_reason'),
    voidedBy: uuid('voided_by'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'expenses_wallet_fk',
      columns: [t.tenantId, t.officeId, t.walletId],
      foreignColumns: [wallets.tenantId, wallets.officeId, wallets.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'expenses_category_fk',
      columns: [t.tenantId, t.officeId, t.categoryId],
      foreignColumns: [
        expenseCategories.tenantId,
        expenseCategories.officeId,
        expenseCategories.id,
      ],
    }).onDelete('cascade'),
    foreignKey({
      name: 'expenses_client_fk',
      columns: [t.tenantId, t.officeId, t.clientId],
      foreignColumns: [customers.tenantId, customers.officeId, customers.id],
    }).onDelete('cascade'),
    unique('expenses_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    index('expenses_wallet_idx').on(t.officeId, t.walletId, t.id),
    index('expenses_file_idx').on(t.officeId, t.fileId),
    index('expenses_client_idx').on(t.officeId, t.clientId),
    index('expenses_category_idx').on(t.officeId, t.categoryId),
    check('expenses_amount_check', sql`${t.amountMinor} > 0`),
  ],
);

/** Append-only ledger: every change of a wallet's balance has a row here, none is ever updated. */
export const walletTransactions = pgTable(
  'wallet_transactions',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    walletId: uuid('wallet_id').notNull(),
    kind: text('kind', {
      enum: ['disbursement', 'expense', 'expense_void', 'return', 'reimbursement', 'adjustment'],
    }).notNull(),
    /** Signed: positive credits the wallet, negative debits it. */
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    balanceAfterMinor: bigint('balance_after_minor', { mode: 'number' }).notNull(),
    requisitionId: uuid('requisition_id'),
    expenseId: uuid('expense_id'),
    reason: text('reason'),
    note: text('note'),
    /** Tenant membership id. No FK, so the history outlives a removed member. */
    performedBy: uuid('performed_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'wallet_transactions_wallet_fk',
      columns: [t.tenantId, t.officeId, t.walletId],
      foreignColumns: [wallets.tenantId, wallets.officeId, wallets.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'wallet_transactions_requisition_fk',
      columns: [t.tenantId, t.officeId, t.requisitionId],
      foreignColumns: [requisitions.tenantId, requisitions.officeId, requisitions.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'wallet_transactions_expense_fk',
      columns: [t.tenantId, t.officeId, t.expenseId],
      foreignColumns: [expenses.tenantId, expenses.officeId, expenses.id],
    }).onDelete('cascade'),
    index('wallet_transactions_wallet_idx').on(t.officeId, t.walletId, t.id),
    // A requisition is disbursed once; an expense is charged once and reversed at most once.
    uniqueIndex('wallet_transactions_disbursement_uq')
      .on(t.requisitionId)
      .where(sql`${t.kind} = 'disbursement'`),
    uniqueIndex('wallet_transactions_expense_kind_uq')
      .on(t.expenseId, t.kind)
      .where(sql`${t.kind} IN ('expense', 'expense_void')`),
    check('wallet_transactions_amount_check', sql`${t.amountMinor} <> 0`),
  ],
);
