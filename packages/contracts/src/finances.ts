import { z } from 'zod';
import { createPaginatedResponseSchema, PaginationQuerySchema, UuidV7Schema } from './common.js';
import { Iso4217CurrencyCodeSchema } from './currency.js';
import { checkFilterRanges, MoneyListFilterShape, SortOrderSchema } from './money-lists.js';

/*
 * Balances are per client and currency, and a payment never settles another currency. The fields
 * named without a currency (`balanceMinor`, `totalMinor`, ...) are in the office currency, or in
 * the `currency` a query asks for; the arrays beside them hold one entry per currency.
 */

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
  'adjustment',
]);
export type LedgerEntryKind = z.infer<typeof LedgerEntryKindSchema>;

/** The methods every office starts with, seeded on first use. */
export const DEFAULT_PAYMENT_METHOD_NAMES = [
  'Cash',
  'Bank transfer',
  'Card',
  'Mobile wallet',
  'Cheque',
] as const;

export const PaymentMethodStatusSchema = z.enum(['active', 'archived']);
export type PaymentMethodStatus = z.infer<typeof PaymentMethodStatusSchema>;

const PaymentMethodNameSchema = z.string().trim().min(1).max(60);

export const CreatePaymentMethodRequestSchema = z.strictObject({ name: PaymentMethodNameSchema });
export type CreatePaymentMethodRequest = z.infer<typeof CreatePaymentMethodRequestSchema>;

export const RenamePaymentMethodRequestSchema = z.strictObject({ name: PaymentMethodNameSchema });
export type RenamePaymentMethodRequest = z.infer<typeof RenamePaymentMethodRequestSchema>;

/** Every method of the office, once each, in the new order. */
export const ReorderPaymentMethodsRequestSchema = z.strictObject({
  ids: z
    .array(UuidV7Schema)
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, 'Ids must be unique'),
});
export type ReorderPaymentMethodsRequest = z.infer<typeof ReorderPaymentMethodsRequestSchema>;

export const PaymentMethodDtoSchema = z.object({
  id: UuidV7Schema,
  name: z.string(),
  status: PaymentMethodStatusSchema,
  sortOrder: z.number().int(),
});
export type PaymentMethodDto = z.infer<typeof PaymentMethodDtoSchema>;

export const PaymentMethodListDtoSchema = z.object({ items: z.array(PaymentMethodDtoSchema) });
export type PaymentMethodListDto = z.infer<typeof PaymentMethodListDtoSchema>;

export const PaymentStatusSchema = z.enum(['recorded', 'voided']);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

const PositiveAmountSchema = z.number().int().min(1).max(MAX_LEDGER_AMOUNT_MINOR);
const ReasonSchema = z.string().trim().min(1).max(500);

export const RecordPaymentRequestSchema = z.strictObject({
  amountMinor: PositiveAmountSchema,
  /**
   * Calendar date the money was received (`YYYY-MM-DD`). Not after today in office time
   * (`Asia/Dhaka`): that answers `422` with `date_in_future`.
   */
  paidOn: z.iso.date(),
  /** An active payment method of the office. */
  methodId: UuidV7Schema,
  /** The file the payment is for. Stored as given until Files can check it. */
  fileId: UuidV7Schema.optional(),
  /** Defaults to the office currency. */
  currency: Iso4217CurrencyCodeSchema.optional(),
  reference: z.string().trim().min(1).max(120).optional(),
  note: z.string().trim().min(1).max(500).optional(),
});
export type RecordPaymentRequest = z.infer<typeof RecordPaymentRequestSchema>;

export const VoidPaymentRequestSchema = z.strictObject({ reason: ReasonSchema });
export type VoidPaymentRequest = z.infer<typeof VoidPaymentRequestSchema>;

export const AdjustLedgerRequestSchema = z.strictObject({
  /** Positive: the client owes more. Negative: the client owes less. */
  amountMinor: z
    .number()
    .int()
    .min(-MAX_LEDGER_AMOUNT_MINOR)
    .max(MAX_LEDGER_AMOUNT_MINOR)
    .refine((amount) => amount !== 0, 'Amount cannot be 0'),
  reason: ReasonSchema,
  /** Defaults to the office currency. */
  currency: Iso4217CurrencyCodeSchema.optional(),
  /** Statement date, not in the future (office time). Defaults to today. */
  occurredOn: z.iso.date().optional(),
});
export type AdjustLedgerRequest = z.infer<typeof AdjustLedgerRequestSchema>;

export const LedgerStatementQuerySchema = PaginationQuerySchema.extend({
  /** Inclusive first date of the statement; earlier entries fold into the opening balance. */
  from: z.iso.date().optional(),
  /** Inclusive last date of the statement. */
  to: z.iso.date().optional(),
  /** Which currency's statement; the office currency by default. */
  currency: Iso4217CurrencyCodeSchema.optional(),
}).refine((query) => !(query.from && query.to) || query.from <= query.to, {
  message: '`from` cannot be after `to`',
  path: ['from'],
});
export type LedgerStatementQuery = z.infer<typeof LedgerStatementQuerySchema>;

export const LedgerEntryDtoSchema = z.object({
  id: UuidV7Schema,
  clientId: UuidV7Schema,
  kind: LedgerEntryKindSchema,
  /** Signed effect on the balance, in minor units. */
  amountMinor: z.number().int(),
  /** The statement date. */
  occurredOn: z.iso.date(),
  reason: z.string().nullable(),
  paymentId: UuidV7Schema.nullable(),
  currency: z.string().length(3),
  /** What posted a charge, for example `invoice`; `null` for entries made here. */
  sourceType: z.string().nullable(),
  sourceId: UuidV7Schema.nullable(),
  /** Tenant membership id of whoever made the entry. */
  createdBy: UuidV7Schema.nullable(),
  createdAt: z.string(),
  /** The balance of this entry's currency once it is counted, in statement order. */
  balanceAfterMinor: z.number().int(),
});
export type LedgerEntryDto = z.infer<typeof LedgerEntryDtoSchema>;

export const CurrencyBalanceDtoSchema = z.object({
  currency: z.string().length(3),
  balanceMinor: z.number().int(),
  availableCreditMinor: z.number().int().nonnegative(),
});
export type CurrencyBalanceDto = z.infer<typeof CurrencyBalanceDtoSchema>;

export const LedgerStatementDtoSchema = createPaginatedResponseSchema(LedgerEntryDtoSchema).extend({
  clientId: UuidV7Schema,
  /** The currency of the statement and of every amount below but `balances`. */
  currency: z.string().length(3),
  /** Every currency the client has entries in, the office currency always among them. */
  balances: z.array(CurrencyBalanceDtoSchema),
  /** The balance brought forward: every entry dated before `from` (all of them without `from`). */
  openingBalanceMinor: z.number().int(),
  /** The balance after every entry dated up to `to`. */
  closingBalanceMinor: z.number().int(),
  /** The balance today, whatever the range. Positive: owed. Negative: client credit. */
  balanceMinor: z.number().int(),
  /** Client credit: the balance below zero, as a positive number. */
  availableCreditMinor: z.number().int().nonnegative(),
});
export type LedgerStatementDto = z.infer<typeof LedgerStatementDtoSchema>;

export const PaymentDtoSchema = z.object({
  id: UuidV7Schema,
  clientId: UuidV7Schema,
  /** Money-receipt number, kept when the payment is voided. */
  number: z.string(),
  fileId: UuidV7Schema.nullable(),
  amountMinor: z.number().int().positive(),
  currency: z.string().length(3),
  paidOn: z.iso.date(),
  methodId: UuidV7Schema,
  /** The method's name when the payment was recorded. */
  methodName: z.string(),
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

export const BalanceFilterSchema = z.enum(['owed', 'credit']);
export type BalanceFilter = z.infer<typeof BalanceFilterSchema>;

export const ListBalancesQuerySchema = PaginationQuerySchema.extend({
  /** Matches the client name. */
  search: z.string().trim().min(1).max(100).optional(),
  /** Without `currency`, `filter` matches a client with such a balance in any currency. */
  filter: BalanceFilterSchema.optional(),
  /** Filter, sort and report `balanceMinor` in this currency. */
  currency: Iso4217CurrencyCodeSchema.optional(),
  sort: z.enum(['balance', 'name']).default('balance'),
  order: z.enum(['asc', 'desc']).optional(),
});
export type ListBalancesQuery = z.infer<typeof ListBalancesQuerySchema>;

export const ClientBalanceDtoSchema = z.object({
  clientId: UuidV7Schema,
  clientName: z.string(),
  balanceMinor: z.number().int(),
  availableCreditMinor: z.number().int().nonnegative(),
  /** The currencies with a balance that is not zero. */
  balances: z.array(CurrencyBalanceDtoSchema),
  lastPaymentOn: z.iso.date().nullable(),
});
export type ClientBalanceDto = z.infer<typeof ClientBalanceDtoSchema>;

export const ClientBalanceListDtoSchema = createPaginatedResponseSchema(ClientBalanceDtoSchema);
export type ClientBalanceListDto = z.infer<typeof ClientBalanceListDtoSchema>;

/** `search` matches the number, the reference, the note and the client name. */
const PaymentFilterShape = {
  /** Inclusive, on `paidOn`. */
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  methodId: UuidV7Schema.optional(),
  clientId: UuidV7Schema.optional(),
  fileId: UuidV7Schema.optional(),
  status: PaymentStatusSchema.optional(),
  /** Ask for one when sorting or filtering by amount: amounts compare as plain numbers. */
  currency: Iso4217CurrencyCodeSchema.optional(),
  ...MoneyListFilterShape,
};
const paidInOrder = (query: { from?: string | undefined; to?: string | undefined }) =>
  !(query.from && query.to) || query.from <= query.to;
const PAID_IN_ORDER = { message: '`from` cannot be after `to`', path: ['from'] };

export const ListPaymentsQuerySchema = PaginationQuerySchema.extend({
  ...PaymentFilterShape,
  /** `client` sorts by the client's name. */
  sort: z.enum(['paidOn', 'amount', 'client', 'created']).default('paidOn'),
  order: SortOrderSchema.default('desc'),
})
  .refine(paidInOrder, PAID_IN_ORDER)
  .superRefine(checkFilterRanges);
export type ListPaymentsQuery = z.infer<typeof ListPaymentsQuerySchema>;

/** `month` is the month of `paidOn`. */
export const PaymentGroupBySchema = z.enum(['month', 'status', 'client', 'file']);
export type PaymentGroupBy = z.infer<typeof PaymentGroupBySchema>;

export const PaymentGroupTotalsQuerySchema = PaginationQuerySchema.extend({
  ...PaymentFilterShape,
  groupBy: PaymentGroupBySchema,
})
  .refine(paidInOrder, PAID_IN_ORDER)
  .superRefine(checkFilterRanges);
export type PaymentGroupTotalsQuery = z.infer<typeof PaymentGroupTotalsQuerySchema>;

export const PaymentListDtoSchema = createPaginatedResponseSchema(PaymentDtoSchema).extend({
  /** Sum of the recorded (not voided) payments in the filtered set. */
  totalMinor: z.number().int().nonnegative(),
  totals: z.array(
    z.object({ currency: z.string().length(3), totalMinor: z.number().int().nonnegative() }),
  ),
});
export type PaymentListDto = z.infer<typeof PaymentListDtoSchema>;

export const FinanceSummaryDtoSchema = z.object({
  totalOwedMinor: z.number().int().nonnegative(),
  totalCreditMinor: z.number().int().nonnegative(),
  /** Recorded payments with `paidOn` in the current month, office time. */
  collectedThisMonthMinor: z.number().int().nonnegative(),
  /** The same three totals for every currency in use, the office currency first. */
  byCurrency: z.array(
    z.object({
      currency: z.string().length(3),
      totalOwedMinor: z.number().int().nonnegative(),
      totalCreditMinor: z.number().int().nonnegative(),
      collectedThisMonthMinor: z.number().int().nonnegative(),
    }),
  ),
});
export type FinanceSummaryDto = z.infer<typeof FinanceSummaryDtoSchema>;
