import { z } from 'zod';
import { createPaginatedResponseSchema, PaginationQuerySchema, UuidV7Schema } from './common.js';
import {
  checkFilterRanges,
  MoneyListFilterShape,
  SortOrderSchema,
  WalletListFilterShape,
} from './money-lists.js';

/** Largest single amount, in minor units: keeps every balance far inside the safe integer range. */
export const MAX_MONEY_MINOR = 1_000_000_000_000;

const PositiveMoneySchema = z.number().int().min(1).max(MAX_MONEY_MINOR);
const SignedMoneySchema = z
  .number()
  .int()
  .min(-MAX_MONEY_MINOR)
  .max(MAX_MONEY_MINOR)
  .refine((amount) => amount !== 0, 'Amount cannot be 0');
const TextSchema = z.string().trim().min(1).max(500);
const IsoTimestampSchema = z.string();
/** A calendar date, `YYYY-MM-DD`. */
export const CalendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, 'Not a calendar date');
const dateRangeOk = (range: { from?: string | undefined; to?: string | undefined }) =>
  !range.from || !range.to || range.from <= range.to;
const DATE_RANGE_MESSAGE = '`from` must not be after `to`';

// ---------- wallets ----------

export const WalletTransactionKindSchema = z.enum([
  'disbursement',
  'expense',
  'expense_void',
  'return',
  'reimbursement',
  'adjustment',
]);
export type WalletTransactionKind = z.infer<typeof WalletTransactionKindSchema>;

export const CreateWalletRequestSchema = z.strictObject({
  ownerMembershipId: UuidV7Schema,
  name: z.string().trim().min(1).max(120).optional(),
});
export type CreateWalletRequest = z.infer<typeof CreateWalletRequestSchema>;

export const WalletDtoSchema = z.object({
  id: UuidV7Schema,
  ownerMembershipId: UuidV7Schema,
  name: z.string(),
  /** Sum of the ledger, in minor units. Can be negative. */
  balanceMinor: z.number().int(),
  createdAt: IsoTimestampSchema,
});
export type WalletDto = z.infer<typeof WalletDtoSchema>;

export const ListWalletsQuerySchema = PaginationQuerySchema.extend({
  ...WalletListFilterShape,
  sort: z.enum(['created', 'name', 'balance']).default('created'),
  order: SortOrderSchema.default('asc'),
}).superRefine(checkFilterRanges);
export type ListWalletsQuery = z.infer<typeof ListWalletsQuerySchema>;

export const WalletListDtoSchema = createPaginatedResponseSchema(WalletDtoSchema);
export type WalletListDto = z.infer<typeof WalletListDtoSchema>;

export const WalletTransactionDtoSchema = z.object({
  id: UuidV7Schema,
  walletId: UuidV7Schema,
  kind: WalletTransactionKindSchema,
  /** Signed: positive credits the wallet, negative debits it. */
  amountMinor: z.number().int(),
  balanceAfterMinor: z.number().int(),
  requisitionId: UuidV7Schema.nullable(),
  expenseId: UuidV7Schema.nullable(),
  reason: z.string().nullable(),
  note: z.string().nullable(),
  /** Tenant membership id of whoever made the entry. */
  performedBy: UuidV7Schema.nullable(),
  createdAt: IsoTimestampSchema,
});
export type WalletTransactionDto = z.infer<typeof WalletTransactionDtoSchema>;

export const WalletStatementDtoSchema = createPaginatedResponseSchema(
  WalletTransactionDtoSchema,
).extend({ balanceMinor: z.number().int() });
export type WalletStatementDto = z.infer<typeof WalletStatementDtoSchema>;

export const SettlementKindSchema = z.enum(['return', 'reimbursement']);
export type SettlementKind = z.infer<typeof SettlementKindSchema>;

/** `return`: staff hands cash back (debits the wallet). `reimbursement`: the office pays staff (credits). */
export const SettleWalletRequestSchema = z.strictObject({
  kind: SettlementKindSchema,
  amountMinor: PositiveMoneySchema,
  note: TextSchema.optional(),
});
export type SettleWalletRequest = z.infer<typeof SettleWalletRequestSchema>;

/** A correction only: the reason is required. */
export const AdjustWalletRequestSchema = z.strictObject({
  amountMinor: SignedMoneySchema,
  reason: TextSchema,
});
export type AdjustWalletRequest = z.infer<typeof AdjustWalletRequestSchema>;

// ---------- requisitions ----------

export const RequisitionStatusSchema = z.enum(['pending', 'approved', 'rejected', 'disbursed']);
export type RequisitionStatus = z.infer<typeof RequisitionStatusSchema>;

export const CreateRequisitionRequestSchema = z.strictObject({
  /** Defaults to your own wallet, opened on first use. */
  walletId: UuidV7Schema.optional(),
  amountMinor: PositiveMoneySchema,
  purpose: TextSchema,
  /** The file this money is for. Its client comes from the file. */
  fileId: UuidV7Schema.optional(),
});
export type CreateRequisitionRequest = z.infer<typeof CreateRequisitionRequestSchema>;

export const RejectRequisitionRequestSchema = z.strictObject({ reason: TextSchema });
export type RejectRequisitionRequest = z.infer<typeof RejectRequisitionRequestSchema>;

export const ApproveRequisitionRequestSchema = z.strictObject({
  /** Approve a different amount than requested; disbursing pays this amount. */
  approvedAmountMinor: PositiveMoneySchema.optional(),
  note: TextSchema.optional(),
});
export type ApproveRequisitionRequest = z.infer<typeof ApproveRequisitionRequestSchema>;

/** `search` matches the number, the purpose and the wallet name; amounts are the requested ones. */
const RequisitionFilterShape = {
  walletId: UuidV7Schema.optional(),
  fileId: UuidV7Schema.optional(),
  status: RequisitionStatusSchema.optional(),
  ...MoneyListFilterShape,
};

export const ListRequisitionsQuerySchema = PaginationQuerySchema.extend({
  ...RequisitionFilterShape,
  sort: z.enum(['created', 'number', 'amount', 'status']).default('created'),
  order: SortOrderSchema.default('desc'),
}).superRefine(checkFilterRanges);
export type ListRequisitionsQuery = z.infer<typeof ListRequisitionsQuerySchema>;

/** `month` is the month it was created, office time. */
export const RequisitionGroupBySchema = z.enum(['month', 'status', 'file', 'wallet']);
export type RequisitionGroupBy = z.infer<typeof RequisitionGroupBySchema>;

export const RequisitionGroupTotalsQuerySchema = PaginationQuerySchema.extend({
  ...RequisitionFilterShape,
  groupBy: RequisitionGroupBySchema,
}).superRefine(checkFilterRanges);
export type RequisitionGroupTotalsQuery = z.infer<typeof RequisitionGroupTotalsQuerySchema>;

export const RequisitionDecisionDtoSchema = z.object({
  step: z.number().int(),
  decision: z.enum(['approve', 'reject']),
  decidedBy: UuidV7Schema.nullable(),
  reason: z.string().nullable(),
  createdAt: IsoTimestampSchema,
});
export type RequisitionDecisionDto = z.infer<typeof RequisitionDecisionDtoSchema>;

export const RequisitionDtoSchema = z.object({
  id: UuidV7Schema,
  /** Human-readable, from the numbering service. */
  number: z.string(),
  walletId: UuidV7Schema,
  fileId: UuidV7Schema.nullable(),
  requestedBy: UuidV7Schema.nullable(),
  requestedAmountMinor: z.number().int(),
  /** Null until approved; disbursing pays this, or the requested amount when null. */
  approvedAmountMinor: z.number().int().nullable(),
  purpose: z.string(),
  status: RequisitionStatusSchema,
  decisions: z.array(RequisitionDecisionDtoSchema),
  disbursedBy: UuidV7Schema.nullable(),
  disbursedAt: IsoTimestampSchema.nullable(),
  createdAt: IsoTimestampSchema,
  /** The requester approved or paid out this themselves. Only with `controls.flagSelfApproval` on. */
  decidedByRequester: z.boolean().optional(),
  /** More was approved than asked. Only with `controls.flagApprovalAboveRequest` on. */
  approvedAboveRequest: z.boolean().optional(),
});
export type RequisitionDto = z.infer<typeof RequisitionDtoSchema>;

export const RequisitionListDtoSchema = createPaginatedResponseSchema(RequisitionDtoSchema);
export type RequisitionListDto = z.infer<typeof RequisitionListDtoSchema>;

// ---------- expense categories ----------

/** The token a formula uses as `EXP_<TOKEN>`: upper case letters, digits and `_`. */
export const ExpenseCategoryTokenSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9_]{0,31}$/, 'Use A-Z, 0-9 and _, starting with a letter (max 32)');

export const CreateExpenseCategoryRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  token: ExpenseCategoryTokenSchema,
});
export type CreateExpenseCategoryRequest = z.infer<typeof CreateExpenseCategoryRequestSchema>;

export const UpdateExpenseCategoryRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    token: ExpenseCategoryTokenSchema.optional(),
  })
  .refine((body) => body.name !== undefined || body.token !== undefined, 'Nothing to update');
export type UpdateExpenseCategoryRequest = z.infer<typeof UpdateExpenseCategoryRequestSchema>;

export const ExpenseCategoryDtoSchema = z.object({
  id: UuidV7Schema,
  name: z.string(),
  token: z.string(),
  status: z.enum(['active', 'archived']),
  createdAt: IsoTimestampSchema,
});
export type ExpenseCategoryDto = z.infer<typeof ExpenseCategoryDtoSchema>;

export const ExpenseCategoryListDtoSchema = z.object({ items: z.array(ExpenseCategoryDtoSchema) });
export type ExpenseCategoryListDto = z.infer<typeof ExpenseCategoryListDtoSchema>;

// ---------- expenses ----------

export const CreateExpenseRequestSchema = z.strictObject({
  /** Defaults to your own wallet, opened on first use. */
  walletId: UuidV7Schema.optional(),
  categoryId: UuidV7Schema,
  amountMinor: PositiveMoneySchema,
  description: TextSchema,
  /** The file this cost belongs to. Files have no table yet, so the id is stored as given. */
  fileId: UuidV7Schema.optional(),
  clientId: UuidV7Schema.optional(),
  /** When the money was spent; today (office time) when omitted, never in the future. */
  spentOn: CalendarDateSchema.optional(),
});
export type CreateExpenseRequest = z.infer<typeof CreateExpenseRequestSchema>;

export const VoidExpenseRequestSchema = z.strictObject({ reason: TextSchema });
export type VoidExpenseRequest = z.infer<typeof VoidExpenseRequestSchema>;

/** `search` matches the number, the description, the client name and the wallet name. */
const ExpenseFilterShape = {
  walletId: UuidV7Schema.optional(),
  fileId: UuidV7Schema.optional(),
  clientId: UuidV7Schema.optional(),
  categoryId: UuidV7Schema.optional(),
  status: z.enum(['recorded', 'voided']).optional(),
  /** Inclusive range on `spentOn`. */
  from: CalendarDateSchema.optional(),
  to: CalendarDateSchema.optional(),
  ...MoneyListFilterShape,
};

export const ListExpensesQuerySchema = PaginationQuerySchema.extend({
  ...ExpenseFilterShape,
  /** `category` sorts by the category's name. */
  sort: z.enum(['created', 'number', 'spentOn', 'amount', 'category', 'status']).default('created'),
  order: SortOrderSchema.default('desc'),
})
  .refine(dateRangeOk, DATE_RANGE_MESSAGE)
  .superRefine(checkFilterRanges);
export type ListExpensesQuery = z.infer<typeof ListExpensesQuerySchema>;

/** `month` is the month of `spentOn`. */
export const ExpenseGroupBySchema = z.enum([
  'month',
  'status',
  'client',
  'file',
  'category',
  'wallet',
]);
export type ExpenseGroupBy = z.infer<typeof ExpenseGroupBySchema>;

export const ExpenseGroupTotalsQuerySchema = PaginationQuerySchema.extend({
  ...ExpenseFilterShape,
  groupBy: ExpenseGroupBySchema,
})
  .refine(dateRangeOk, DATE_RANGE_MESSAGE)
  .superRefine(checkFilterRanges);
export type ExpenseGroupTotalsQuery = z.infer<typeof ExpenseGroupTotalsQuerySchema>;

export const ExpenseDtoSchema = z.object({
  id: UuidV7Schema,
  /** Human-readable, from the numbering service. */
  number: z.string(),
  walletId: UuidV7Schema,
  categoryId: UuidV7Schema,
  categoryToken: z.string(),
  categoryName: z.string(),
  amountMinor: z.number().int(),
  description: z.string(),
  spentOn: CalendarDateSchema,
  fileId: UuidV7Schema.nullable(),
  clientId: UuidV7Schema.nullable(),
  status: z.enum(['recorded', 'voided']),
  voidReason: z.string().nullable(),
  voidedAt: IsoTimestampSchema.nullable(),
  createdBy: UuidV7Schema.nullable(),
  createdAt: IsoTimestampSchema,
});
export type ExpenseDto = z.infer<typeof ExpenseDtoSchema>;

export const ExpenseListDtoSchema = createPaginatedResponseSchema(ExpenseDtoSchema);
export type ExpenseListDto = z.infer<typeof ExpenseListDtoSchema>;

export const ExpenseTotalsQuerySchema = z
  .object({
    fileId: UuidV7Schema,
    /** Inclusive range on `spentOn`. */
    from: CalendarDateSchema.optional(),
    to: CalendarDateSchema.optional(),
  })
  .refine(dateRangeOk, DATE_RANGE_MESSAGE);
export type ExpenseTotalsQuery = z.infer<typeof ExpenseTotalsQuerySchema>;

/** Totals of non-voided expenses per category for one file: what `EXP_<TOKEN>` resolves to. */
export const ExpenseTotalsDtoSchema = z.object({
  fileId: UuidV7Schema,
  from: CalendarDateSchema.nullable(),
  to: CalendarDateSchema.nullable(),
  categories: z.array(
    z.object({
      categoryId: UuidV7Schema,
      token: z.string(),
      name: z.string(),
      totalMinor: z.number().int(),
    }),
  ),
});
export type ExpenseTotalsDto = z.infer<typeof ExpenseTotalsDtoSchema>;

/** What a receipt may be. The bytes are checked against it. */
export const ReceiptContentTypeSchema = z.enum([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);
export type ReceiptContentType = z.infer<typeof ReceiptContentTypeSchema>;

export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;
export const MAX_EXPENSE_RECEIPTS = 10;

export const CreateReceiptUploadRequestSchema = z.object({
  /** One of `ReceiptContentType`; anything else is `415`. */
  contentType: z.string().min(1).max(100),
  /** At most `MAX_RECEIPT_BYTES`; more is `413`. */
  bytes: z.number().int().positive(),
});
export type CreateReceiptUploadRequest = z.infer<typeof CreateReceiptUploadRequestSchema>;

export const ReceiptUploadDtoSchema = z.object({
  /** Accepts one `PUT` with the same `Content-Type` and length. */
  uploadUrl: z.string(),
  storageKey: z.string(),
  expiresAt: IsoTimestampSchema,
});
export type ReceiptUploadDto = z.infer<typeof ReceiptUploadDtoSchema>;

export const ConfirmReceiptRequestSchema = z.object({ storageKey: z.string().min(1).max(300) });
export type ConfirmReceiptRequest = z.infer<typeof ConfirmReceiptRequestSchema>;

export const ReceiptDtoSchema = z.object({
  id: UuidV7Schema,
  expenseId: UuidV7Schema,
  contentType: ReceiptContentTypeSchema,
  bytes: z.number().int(),
  uploadedBy: UuidV7Schema.nullable(),
  createdAt: IsoTimestampSchema,
});
export type ReceiptDto = z.infer<typeof ReceiptDtoSchema>;

export const ReceiptListDtoSchema = z.object({ items: z.array(ReceiptDtoSchema) });
export type ReceiptListDto = z.infer<typeof ReceiptListDtoSchema>;

export const ReceiptLinkDtoSchema = z.object({ url: z.string(), expiresAt: IsoTimestampSchema });
export type ReceiptLinkDto = z.infer<typeof ReceiptLinkDtoSchema>;
