import type { LedgerEntryView, PaymentView } from '../domain/ledger.js';
import type { PaymentResult } from './ledger.js';

export function toPaymentDto(payment: PaymentView) {
  return {
    ...payment,
    createdAt: payment.createdAt.toISOString(),
    voidedAt: payment.voidedAt?.toISOString() ?? null,
  };
}

export function toEntryDto(entry: LedgerEntryView) {
  return { ...entry, createdAt: entry.createdAt.toISOString() };
}

export function toPaymentResultDto({ payment, entry }: PaymentResult) {
  return { payment: toPaymentDto(payment), entry: toEntryDto(entry) };
}
