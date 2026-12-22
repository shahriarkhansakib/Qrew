import type {
  BalanceFilter,
  LedgerEntryKind,
  PaymentMethodStatus,
  PaymentStatus,
} from '@qrew/contracts';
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
  readonly number: string;
  readonly fileId: string | null;
  readonly amountMinor: number;
  readonly paidOn: string;
  readonly methodId: string;
  readonly methodName: string;
  readonly reference: string | null;
  readonly note: string | null;
  readonly recordedBy: string | null;
  readonly receivedBy: string | null;
}

export interface PaymentRecord {
  readonly id: string;
  readonly clientId: string;
  readonly number: string;
  readonly fileId: string | null;
  readonly amountMinor: number;
  readonly paidOn: string;
  readonly methodId: string;
  readonly methodName: string;
  readonly reference: string | null;
  readonly note: string | null;
  readonly status: PaymentStatus;
  readonly recordedBy: string | null;
  readonly receivedBy: string | null;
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

export interface BalancesQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly search?: string | undefined;
  readonly filter?: BalanceFilter | undefined;
  readonly sort: 'balance' | 'name';
  readonly order?: 'asc' | 'desc' | undefined;
}

export interface ClientBalanceRow {
  readonly clientId: string;
  readonly clientName: string;
  readonly balanceMinor: number;
  readonly lastPaymentOn: string | null;
}

export interface PaymentsQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly methodId?: string | undefined;
  readonly clientId?: string | undefined;
  readonly fileId?: string | undefined;
  readonly status?: PaymentStatus | undefined;
}

export interface PaymentMethodRecord {
  readonly id: string;
  readonly name: string;
  readonly status: PaymentMethodStatus;
  readonly sortOrder: number;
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
  balance(office: FinanceOfficeRef, clientId: string): Promise<number>;
  statement(office: FinanceOfficeRef, clientId: string, query: StatementQuery): Promise<Statement>;
  /** Clients whose balance is not zero. */
  listBalances(
    office: FinanceOfficeRef,
    query: BalancesQuery,
  ): Promise<{ readonly items: readonly ClientBalanceRow[]; readonly totalItems: number }>;
  summary(
    office: FinanceOfficeRef,
    month: { readonly from: string; readonly before: string },
  ): Promise<{
    readonly totalOwedMinor: number;
    readonly totalCreditMinor: number;
    readonly collectedMinor: number;
  }>;
  /** Whether a payment of this office already has the number. */
  isPaymentNumberUsed(
    office: FinanceOfficeRef,
    number: string,
    tx: TransactionContext,
  ): Promise<boolean>;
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
  /** Newest first; `totalMinor` sums the recorded payments of the whole filtered set. */
  listPayments(
    office: FinanceOfficeRef,
    query: PaymentsQuery,
  ): Promise<{
    readonly items: readonly PaymentRecord[];
    readonly totalItems: number;
    readonly totalMinor: number;
  }>;
}

export interface PaymentMethodRepositoryPort {
  /** Every method, in order. Seeds the defaults when the office has none. */
  list(office: FinanceOfficeRef, tx?: TransactionContext): Promise<readonly PaymentMethodRecord[]>;
  find(
    office: FinanceOfficeRef,
    id: string,
    tx: TransactionContext,
  ): Promise<PaymentMethodRecord | null>;
  /** `null` when the name is taken (ignoring case). */
  insert(
    office: FinanceOfficeRef,
    name: string,
    tx: TransactionContext,
  ): Promise<PaymentMethodRecord | null>;
  /** `null` when the name is taken by another method; `undefined` when the id is unknown. */
  rename(
    office: FinanceOfficeRef,
    id: string,
    name: string,
    tx: TransactionContext,
  ): Promise<PaymentMethodRecord | null | undefined>;
  archive(
    office: FinanceOfficeRef,
    id: string,
    tx: TransactionContext,
  ): Promise<PaymentMethodRecord | undefined>;
  setOrder(office: FinanceOfficeRef, ids: readonly string[], tx: TransactionContext): Promise<void>;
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
export const methodNotFound = () =>
  new NotFoundError('PAYMENT_METHOD_NOT_FOUND', 'Payment method was not found');

/** Client credit: the balance below zero, as a positive number. */
export function availableCredit(balanceMinor: number): number {
  return Math.max(0, -balanceMinor);
}
