import { z } from 'zod';
import { createPaginatedResponseSchema, PaginationQuerySchema, UuidV7Schema } from './common.js';

/** Largest amount one request may carry, in minor units (a trillion). */
export const MAX_LEDGER_AMOUNT_MINOR = 1_000_000_000_000;

/**
 * What an entry is. `amountMinor` is signed from the client's side: positive means the client owes
 * more, negative means less. `charge` and `charge_reversal` are posted by the invoice engine only.
 */
export const LedgerEntryKindSchema = z.enum([
  'charge',
  'charge_reversal',
  'payment',
  'payment_reversal',
  'credit_applied',
  'adjustment',
]);
export type LedgerEntryKind = z.infer<typeof LedgerEntryKindSchema>;

export const PaymentMethodSchema = z.enum([
  'cash',
  'bank_transfer',
  'card',
  'mobile_wallet',
  'cheque',
  'other',
]);
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;

export const PaymentStatusSchema = z.enum(['recorded', 'voided']);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

const PositiveAmountSchema = z.number().int().min(1).max(MAX_LEDGER_AMOUNT_MINOR);
const ReasonSchema = z.string().trim().min(1).max(500);

export const RecordPaymentRequestSchema = z.strictObject({
  amountMinor: PositiveAmountSchema,
  /** Calendar date the money was received (`YYYY-MM-DD`). */
  paidOn: z.iso.date(),
  method: PaymentMethodSchema,
  reference: z.string().trim().min(1).max(120).optional(),
  note: z.string().trim().min(1).max(500).optional(),
});
export type RecordPaymentRequest = z.infer<typeof RecordPaymentRequestSchema>;

export const VoidPaymentRequestSchema = z.strictObject({ reason: ReasonSchema });
export type VoidPaymentRequest = z.infer<typeof VoidPaymentRequestSchema>;

export const ApplyCreditRequestSchema = z.strictObject({
  amountMinor: PositiveAmountSchema,
  note: z.string().trim().min(1).max(500).optional(),
});
export type ApplyCreditRequest = z.infer<typeof ApplyCreditRequestSchema>;

export const AdjustLedgerRequestSchema = z.strictObject({
  /** Positive: the client owes more. Negative: the client owes less. */
  amountMinor: z
    .number()
    .int()
    .min(-MAX_LEDGER_AMOUNT_MINOR)
    .max(MAX_LEDGER_AMOUNT_MINOR)
    .refine((amount) => amount !== 0, 'Amount cannot be 0'),
  reason: ReasonSchema,
});
export type AdjustLedgerRequest = z.infer<typeof AdjustLedgerRequestSchema>;

export const LedgerStatementQuerySchema = PaginationQuerySchema.extend({
  /** Inclusive first date of the statement; earlier entries fold into the opening balance. */
  from: z.iso.date().optional(),
  /** Inclusive last date of the statement. */
  to: z.iso.date().optional(),
}).refine((query) => !(query.from && query.to) || query.from <= query.to, {
  message: '`from` cannot be after `to`',
  path: ['from'],
});
export type LedgerStatementQuery = z.infer<typeof LedgerStatementQuerySchema>;

export const LedgerEntryDtoSchema = z.object({
  id: UuidV7Schema,
  clientId: UuidV7Schema,
  kind: LedgerEntryKindSchema,
  /** Signed effect on the balance, in minor units. `0` for `credit_applied`. */
  amountMinor: z.number().int(),
  /** Credit set aside by a `credit_applied` entry; `null` for every other kind. */
  appliedMinor: z.number().int().nullable(),
  /** The statement date. */
  occurredOn: z.iso.date(),
  reason: z.string().nullable(),
  paymentId: UuidV7Schema.nullable(),
  /** What posted a charge, for example `invoice`; `null` for entries made here. */
  sourceType: z.string().nullable(),
  sourceId: UuidV7Schema.nullable(),
  /** Tenant membership id of whoever made the entry. */
  createdBy: UuidV7Schema.nullable(),
  createdAt: z.string(),
  /** The balance once this entry is counted, in statement order. */
  balanceAfterMinor: z.number().int(),
});
export type LedgerEntryDto = z.infer<typeof LedgerEntryDtoSchema>;

export const LedgerStatementDtoSchema = createPaginatedResponseSchema(LedgerEntryDtoSchema).extend({
  clientId: UuidV7Schema,
  /** The balance brought forward: every entry dated before `from` (all of them without `from`). */
  openingBalanceMinor: z.number().int(),
  /** The balance after every entry dated up to `to`. */
  closingBalanceMinor: z.number().int(),
  /** The balance today, whatever the range. Positive: owed. Negative: client credit. */
  balanceMinor: z.number().int(),
  /** Client credit not yet set aside by `credit_applied` entries. */
  availableCreditMinor: z.number().int().nonnegative(),
});
export type LedgerStatementDto = z.infer<typeof LedgerStatementDtoSchema>;

export const PaymentDtoSchema = z.object({
  id: UuidV7Schema,
  clientId: UuidV7Schema,
  amountMinor: z.number().int().positive(),
  paidOn: z.iso.date(),
  method: PaymentMethodSchema,
  reference: z.string().nullable(),
  note: z.string().nullable(),
  status: PaymentStatusSchema,
  recordedBy: UuidV7Schema.nullable(),
  createdAt: z.string(),
  voidedAt: z.string().nullable(),
  voidedBy: UuidV7Schema.nullable(),
  voidReason: z.string().nullable(),
});
export type PaymentDto = z.infer<typeof PaymentDtoSchema>;

/** A payment and the ledger entry it made (for a void, the reversing entry). */
export const PaymentResultDtoSchema = z.object({
  payment: PaymentDtoSchema,
  entry: LedgerEntryDtoSchema,
});
export type PaymentResultDto = z.infer<typeof PaymentResultDtoSchema>;
