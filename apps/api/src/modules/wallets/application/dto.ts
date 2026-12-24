import type { ExpenseRecord } from '../domain/expenses.js';
import type { WalletRecord, WalletTransactionRecord } from '../domain/wallets.js';
import type { FlaggedRequisition } from './requisition-flags.js';

const iso = (date: Date) => date.toISOString();

export function toWalletDto(wallet: WalletRecord & { readonly balanceMinor: number }) {
  return { ...wallet, createdAt: iso(wallet.createdAt) };
}

export function toTransactionDto(entry: WalletTransactionRecord) {
  return { ...entry, createdAt: iso(entry.createdAt) };
}

export function toRequisitionDto(requisition: FlaggedRequisition) {
  return {
    ...requisition,
    disbursedAt: requisition.disbursedAt ? iso(requisition.disbursedAt) : null,
    createdAt: iso(requisition.createdAt),
    decisions: requisition.decisions.map((d) => ({ ...d, createdAt: iso(d.createdAt) })),
  };
}

export function toExpenseDto(expense: ExpenseRecord) {
  return {
    ...expense,
    voidedAt: expense.voidedAt ? iso(expense.voidedAt) : null,
    createdAt: iso(expense.createdAt),
  };
}
