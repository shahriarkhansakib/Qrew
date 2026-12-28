import { z } from 'zod';
import { PaginationMetaSchema } from './common.js';

/*
 * What the money lists (expenses, requisitions, wallets, payments) have in common: sorting,
 * filters that cover the whole list, and totals per group.
 */

/** `asc` or `desc`. The record's id is always the last key, so pages never repeat or skip a row. */
export const SortOrderSchema = z.enum(['asc', 'desc']);
export type SortOrder = z.infer<typeof SortOrderSchema>;

const SearchSchema = z.string().trim().min(1).max(100);

/** Filters on when a record was created: calendar dates in office time (`Asia/Dhaka`), inclusive. */
const CreatedFilterShape = {
  createdFrom: z.iso.date().optional(),
  createdTo: z.iso.date().optional(),
};

/** Filters every list of amounts takes. */
export const MoneyListFilterShape = {
  search: SearchSchema.optional(),
  /** Inclusive, in minor units, whatever the currency. */
  minAmountMinor: z.coerce.number().int().nonnegative().optional(),
  maxAmountMinor: z.coerce.number().int().nonnegative().optional(),
  ...CreatedFilterShape,
};

export const WalletListFilterShape = {
  /** Matches the wallet name. */
  search: SearchSchema.optional(),
  /** Inclusive, in minor units. A balance can be negative. */
  minBalanceMinor: z.coerce.number().int().optional(),
  maxBalanceMinor: z.coerce.number().int().optional(),
  ...CreatedFilterShape,
};

const FILTER_RANGES = [
  ['minAmountMinor', 'maxAmountMinor'],
  ['minBalanceMinor', 'maxBalanceMinor'],
  ['createdFrom', 'createdTo'],
] as const;

/** Refuses a filter range that is the wrong way round. */
export function checkFilterRanges(
  query: { readonly [key: string]: unknown },
  ctx: z.RefinementCtx,
): void {
  for (const [low, high] of FILTER_RANGES) {
    const [from, to] = [query[low], query[high]] as [number | string, number | string];
    if (from !== undefined && to !== undefined && from > to) {
      ctx.addIssue({
        code: 'custom',
        message: `\`${low}\` cannot be after \`${high}\``,
        path: [low],
      });
    }
  }
}

export const GroupTotalDtoSchema = z.object({
  /** The month (`YYYY-MM`), the status, or the id of what the rows share; `null` when they have none. */
  key: z.string().nullable(),
  /** What to show for it: a name, a file's number and title, or the key itself. */
  label: z.string().nullable(),
  /** Every row of the group, exactly as many as the list shows with the same filters. */
  count: z.number().int().positive(),
  /** One sum per currency, never added together. Voided rows are counted above but not summed. */
  totals: z.array(z.object({ currency: z.string().length(3), totalMinor: z.number().int() })),
});
export type GroupTotalDto = z.infer<typeof GroupTotalDtoSchema>;

/** Months newest first, everything else by label; the group without a value comes last. */
export const GroupTotalListDtoSchema = z.object({
  items: z.array(GroupTotalDtoSchema),
  meta: PaginationMetaSchema,
});
export type GroupTotalListDto = z.infer<typeof GroupTotalListDtoSchema>;
