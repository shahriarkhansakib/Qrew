import { z } from 'zod';
import { createPaginatedResponseSchema, PaginationQuerySchema, UuidV7Schema } from './common.js';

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
  walletId: UuidV7Schema,
  amountMinor: PositiveMoneySchema,
  purpose: TextSchema,
});
export type CreateRequisitionRequest = z.infer<typeof CreateRequisitionRequestSchema>;

export const RejectRequisitionRequestSchema = z.strictObject({ reason: TextSchema });
export type RejectRequisitionRequest = z.infer<typeof RejectRequisitionRequestSchema>;

export const ApproveRequisitionRequestSchema = z.strictObject({ note: TextSchema.optional() });
export type ApproveRequisitionRequest = z.infer<typeof ApproveRequisitionRequestSchema>;

export const ListRequisitionsQuerySchema = PaginationQuerySchema.extend({
  walletId: UuidV7Schema.optional(),
  status: RequisitionStatusSchema.optional(),
});
export type ListRequisitionsQuery = z.infer<typeof ListRequisitionsQuerySchema>;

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
  walletId: UuidV7Schema,
  requestedBy: UuidV7Schema.nullable(),
  amountMinor: z.number().int(),
  purpose: z.string(),
  status: RequisitionStatusSchema,
  decisions: z.array(RequisitionDecisionDtoSchema),
  disbursedBy: UuidV7Schema.nullable(),
  disbursedAt: IsoTimestampSchema.nullable(),
  createdAt: IsoTimestampSchema,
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
  walletId: UuidV7Schema,
  categoryId: UuidV7Schema,
  amountMinor: PositiveMoneySchema,
  description: TextSchema,
  /** The file this cost belongs to. Files have no table yet, so the id is stored as given. */
  fileId: UuidV7Schema.optional(),
  clientId: UuidV7Schema.optional(),
});
export type CreateExpenseRequest = z.infer<typeof CreateExpenseRequestSchema>;

export const VoidExpenseRequestSchema = z.strictObject({ reason: TextSchema });
export type VoidExpenseRequest = z.infer<typeof VoidExpenseRequestSchema>;

export const ListExpensesQuerySchema = PaginationQuerySchema.extend({
  walletId: UuidV7Schema.optional(),
  fileId: UuidV7Schema.optional(),
  clientId: UuidV7Schema.optional(),
  categoryId: UuidV7Schema.optional(),
  status: z.enum(['recorded', 'voided']).optional(),
});
export type ListExpensesQuery = z.infer<typeof ListExpensesQuerySchema>;

export const ExpenseDtoSchema = z.object({
  id: UuidV7Schema,
  walletId: UuidV7Schema,
  categoryId: UuidV7Schema,
  categoryToken: z.string(),
  categoryName: z.string(),
  amountMinor: z.number().int(),
  description: z.string(),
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

export const ExpenseTotalsQuerySchema = z.object({ fileId: UuidV7Schema });
export type ExpenseTotalsQuery = z.infer<typeof ExpenseTotalsQuerySchema>;

/** Totals of non-voided expenses per category for one file: what `EXP_<TOKEN>` resolves to. */
export const ExpenseTotalsDtoSchema = z.object({
  fileId: UuidV7Schema,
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
