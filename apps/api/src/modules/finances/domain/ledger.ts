import type { LedgerEntryKind, PaymentMethod, PaymentStatus } from '@qrew/contracts';
import { NotFoundError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';

/** The office a record belongs to. Structural, so callers pass their own branded ids. */
export interface FinanceOfficeRef {
  readonly tenantId: string;
  readonly officeId: string;
}

export interface NewLedgerEntry {
  readonly clientId: string;
  readonly kind: LedgerEntryKind;
  /** Signed from the client's side: positive, the client owes more. */
  readonly amountMinor: number;
  /** Only for `credit_applied`. */
  readonly appliedMinor?: number | null;
  /** Statement date (`YYYY-MM-DD`). */
  readonly occurredOn: string;
  readonly reason?: string | null;
  readonly paymentId?: string | null;
  readonly sourceType?: string | null;
  readonly sourceId?: string | null;
  /** Tenant membership id of the actor. */
  readonly createdBy: string | null;
}

export interface LedgerEntryRecord {
  readonly id: string;
  readonly clientId: string;
  readonly kind: LedgerEntryKind;
  readonly amountMinor: number;
  readonly appliedMinor: number | null;
  readonly occurredOn: string;
  readonly reason: string | null;
  readonly paymentId: string | null;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly createdBy: string | null;
  readonly createdAt: Date;
}

/** An entry with the balance once it is counted, in statement order. */
export interface LedgerEntryView extends LedgerEntryRecord {
  readonly balanceAfterMinor: number;
}

export interface NewPayment {
  readonly clientId: string;
  readonly amountMinor: number;
  readonly paidOn: string;
  readonly method: PaymentMethod;
  readonly reference: string | null;
  readonly note: string | null;
  readonly recordedBy: string | null;
}

export interface PaymentRecord {
  readonly id: string;
  readonly clientId: string;
  readonly amountMinor: number;
  readonly paidOn: string;
  readonly method: PaymentMethod;
  readonly reference: string | null;
  readonly note: string | null;
  readonly status: PaymentStatus;
  readonly recordedBy: string | null;
  readonly createdAt: Date;
  readonly voidedAt: Date | null;
  readonly voidedBy: string | null;
  readonly voidReason: string | null;
}

export interface StatementQuery {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly page: number;
  readonly pageSize: number;
}

export interface Statement {
  readonly openingBalanceMinor: number;
  readonly closingBalanceMinor: number;
  readonly entries: readonly LedgerEntryView[];
  readonly totalItems: number;
}

/** Append-only: there is deliberately no way to change or delete an entry. */
export interface LedgerRepositoryPort {
  insertEntry(
    office: FinanceOfficeRef,
    entry: NewLedgerEntry,
    tx: TransactionContext,
  ): Promise<LedgerEntryRecord>;
  /** The balance counting entries up to and including `entry` in statement order. */
  balanceThrough(
    office: FinanceOfficeRef,
    entry: LedgerEntryRecord,
    tx: TransactionContext,
  ): Promise<number>;
  /** The balance and the credit already set aside, over every entry of the client. */
  totals(
    office: FinanceOfficeRef,
    clientId: string,
    tx?: TransactionContext,
  ): Promise<{ readonly balanceMinor: number; readonly appliedMinor: number }>;
  statement(office: FinanceOfficeRef, clientId: string, query: StatementQuery): Promise<Statement>;
  insertPayment(
    office: FinanceOfficeRef,
    payment: NewPayment,
    tx: TransactionContext,
  ): Promise<PaymentRecord>;
  /** Locks the row until the transaction ends. */
  findPayment(
    office: FinanceOfficeRef,
    paymentId: string,
    tx: TransactionContext,
  ): Promise<PaymentRecord | null>;
  markPaymentVoided(
    office: FinanceOfficeRef,
    paymentId: string,
    change: { readonly voidedBy: string | null; readonly reason: string },
    tx: TransactionContext,
  ): Promise<PaymentRecord>;
}

/** Looks up the clients of an office; the composition root backs it with the customer table. */
export interface ClientDirectoryPort {
  /** Locks the client row until the transaction ends, so balance checks cannot race. */
  lockClient(
    office: FinanceOfficeRef,
    clientId: string,
    tx: TransactionContext,
  ): Promise<{ readonly id: string } | null>;
  clientExists(office: FinanceOfficeRef, clientId: string): Promise<boolean>;
}

export const clientNotFound = () => new NotFoundError('CLIENT_NOT_FOUND', 'Client was not found');
export const paymentNotFound = () =>
  new NotFoundError('PAYMENT_NOT_FOUND', 'Payment was not found');

/** Client credit that no `credit_applied` entry has set aside yet. */
export function availableCredit(totals: {
  readonly balanceMinor: number;
  readonly appliedMinor: number;
}): number {
  return Math.max(0, -totals.balanceMinor - totals.appliedMinor);
}
