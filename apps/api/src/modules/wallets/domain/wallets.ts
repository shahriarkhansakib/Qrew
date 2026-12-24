import type { RequisitionStatus, SettlementKind, WalletTransactionKind } from '@qrew/contracts';
import { ConflictError, NotFoundError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';

export interface OfficeRef {
  readonly tenantId: string;
  readonly officeId: string;
}

export interface PageQuery {
  readonly page: number;
  readonly pageSize: number;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly totalItems: number;
}

export interface WalletRecord {
  readonly id: string;
  readonly ownerMembershipId: string;
  readonly name: string;
  readonly createdAt: Date;
}

export interface WalletWithBalance extends WalletRecord {
  readonly balanceMinor: number;
}

export interface NewWalletTransaction {
  readonly walletId: string;
  readonly kind: WalletTransactionKind;
  /** Signed: positive credits the wallet. */
  readonly amountMinor: number;
  readonly requisitionId?: string | null;
  readonly expenseId?: string | null;
  readonly paymentId?: string | null;
  readonly reason?: string | null;
  readonly note?: string | null;
  /** Tenant membership id of the actor. */
  readonly performedBy: string | null;
}

export interface WalletTransactionRecord {
  readonly id: string;
  readonly walletId: string;
  readonly kind: WalletTransactionKind;
  readonly amountMinor: number;
  readonly balanceAfterMinor: number;
  readonly requisitionId: string | null;
  readonly expenseId: string | null;
  readonly paymentId: string | null;
  readonly reason: string | null;
  readonly note: string | null;
  readonly performedBy: string | null;
  readonly createdAt: Date;
}

export interface RequisitionDecisionRecord {
  readonly step: number;
  readonly decision: 'approve' | 'reject';
  readonly decidedBy: string | null;
  readonly reason: string | null;
  readonly createdAt: Date;
}

export interface RequisitionRecord {
  readonly id: string;
  readonly number: string;
  readonly walletId: string;
  readonly fileId: string | null;
  readonly requestedBy: string | null;
  readonly requestedAmountMinor: number;
  readonly approvedAmountMinor: number | null;
  readonly purpose: string;
  readonly status: RequisitionStatus;
  readonly disbursedBy: string | null;
  readonly disbursedAt: Date | null;
  readonly createdAt: Date;
  readonly decisions: readonly RequisitionDecisionRecord[];
}

export interface RequisitionQuery extends PageQuery {
  readonly walletId?: string;
  readonly fileId?: string;
  readonly status?: RequisitionStatus;
}

export const walletNotFound = () => new NotFoundError('WALLET_NOT_FOUND', 'Wallet not found');
export const requisitionNotFound = () =>
  new NotFoundError('REQUISITION_NOT_FOUND', 'Requisition not found');

export function requisitionStateConflict(
  action: 'approve' | 'reject' | 'disburse',
  status: RequisitionStatus,
): ConflictError {
  const needs = { approve: 'pending', reject: 'pending or approved', disburse: 'approved' }[action];
  const done = { approve: 'approved', reject: 'rejected', disburse: 'disbursed' }[action];
  return new ConflictError(
    'REQUISITION_STATE_CONFLICT',
    `Only a ${needs} requisition can be ${done} (this one is ${status})`,
  );
}

/** Entries that move a wallet down; the rest move it up. Only `adjustment` may go either way. */
export function settlementAmount(kind: SettlementKind, amountMinor: number): number {
  return kind === 'return' ? -amountMinor : amountMinor;
}

export interface WalletCollectionPort {
  /** Must be called before opening a transaction so pool connections aren't nested. */
  assertCanCollect(office: OfficeRef, memberId: string): Promise<void>;
  recordCollection(
    tx: TransactionContext,
    office: OfficeRef,
    input: {
      readonly memberId: string;
      readonly paymentId: string;
      readonly amountMinor: number;
      readonly performedBy: string | null;
      readonly actorUserId: string | null;
      readonly note?: string | null;
    },
  ): Promise<void>;
  reverseCollection(
    tx: TransactionContext,
    office: OfficeRef,
    input: {
      readonly memberId: string;
      readonly paymentId: string;
      readonly amountMinor: number;
      readonly performedBy: string | null;
      readonly reason: string;
    },
  ): Promise<void>;
}

export interface WalletRepositoryPort {
  /** Whether the member is an active assignee of the office. */
  isOfficeMember(office: OfficeRef, membershipId: string): Promise<boolean>;
  /** Null when the member already has a wallet in the office. */
  insertWallet(
    office: OfficeRef,
    wallet: { readonly ownerMembershipId: string; readonly name: string },
    tx: TransactionContext,
  ): Promise<WalletRecord | null>;
  /** Without `tx` a plain read; with it, locks the row (every ledger write goes through here first). */
  findWallet(office: OfficeRef, id: string, tx?: TransactionContext): Promise<WalletRecord | null>;
  findWalletByOwner(
    office: OfficeRef,
    membershipId: string,
    tx?: TransactionContext,
  ): Promise<WalletRecord | null>;
  listWallets(office: OfficeRef, query: PageQuery): Promise<Page<WalletWithBalance>>;
  getBalance(office: OfficeRef, walletId: string, tx?: TransactionContext): Promise<number>;
  insertTransaction(
    office: OfficeRef,
    transaction: NewWalletTransaction & { readonly balanceAfterMinor: number },
    tx: TransactionContext,
  ): Promise<WalletTransactionRecord>;
  /** Newest first. */
  listTransactions(
    office: OfficeRef,
    walletId: string,
    query: PageQuery,
  ): Promise<Page<WalletTransactionRecord>>;

  /** Whether a requisition of this office already has the number. */
  isRequisitionNumberUsed(
    office: OfficeRef,
    number: string,
    tx: TransactionContext,
  ): Promise<boolean>;
  insertRequisition(
    office: OfficeRef,
    requisition: {
      readonly number: string;
      readonly walletId: string;
      readonly fileId: string | null;
      readonly requestedBy: string | null;
      readonly requestedAmountMinor: number;
      readonly purpose: string;
    },
    tx: TransactionContext,
  ): Promise<RequisitionRecord>;
  /** Locks the row when called with `tx`. */
  findRequisition(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<RequisitionRecord | null>;
  listRequisitions(office: OfficeRef, query: RequisitionQuery): Promise<Page<RequisitionRecord>>;
  recordDecision(
    office: OfficeRef,
    requisitionId: string,
    decision: {
      readonly step: number;
      readonly decision: 'approve' | 'reject';
      readonly decidedBy: string | null;
      readonly reason: string | null;
      /** An approval may change the amount; null keeps the requested one. */
      readonly approvedAmountMinor?: number | null;
    },
    status: 'approved' | 'rejected',
    tx: TransactionContext,
  ): Promise<void>;
  markDisbursed(
    office: OfficeRef,
    requisitionId: string,
    disbursedBy: string | null,
    tx: TransactionContext,
  ): Promise<void>;
}
