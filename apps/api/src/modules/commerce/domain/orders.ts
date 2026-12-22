import type { OrderSource, OrderStatus } from '@qrew/contracts';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeRef } from './commerce.js';
import type { CustomFieldValues } from './custom-fields.js';
import type { VariantRecord } from './products.js';

export type { OrderStatus };

/** Used by an office without a currency setting. */
export const DEFAULT_CURRENCY = 'BDT';

export interface OrderRecord extends OfficeRef {
  readonly id: string;
  readonly number: number;
  readonly displayNumber: string | null;
  readonly customerId: string;
  readonly customerName: string;
  readonly customerPhone: string | null;
  readonly shippingAddress: string | null;
  readonly note: string | null;
  readonly status: OrderStatus;
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly deliveryFeeMinor: number;
  readonly totalMinor: number;
  readonly currency: string;
  /** Tenant membership id of the actor. */
  readonly createdBy: string | null;
  readonly source: OrderSource;
  readonly storefrontChannelId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly cancelledAt: Date | null;
  readonly cancelReason: string | null;
}

/** A snapshot taken at sale time, so later catalog edits do not change it. */
export interface OrderItemRecord {
  readonly id: string;
  readonly variantId: string;
  readonly productName: string;
  readonly sku: string;
  readonly options: Record<string, string>;
  readonly fieldsSnapshot: {
    readonly product: CustomFieldValues;
    readonly variant: CustomFieldValues;
  };
  readonly quantity: number;
  readonly unitPriceMinor: number;
  readonly lineTotalMinor: number;
}

export interface OrderDetail {
  readonly order: OrderRecord;
  readonly items: readonly OrderItemRecord[];
}

export type NewOrder = Omit<
  OrderRecord,
  'status' | 'createdAt' | 'updatedAt' | 'cancelledAt' | 'cancelReason'
>;
export type NewOrderItem = Omit<OrderItemRecord, 'id'>;

export interface OrderChanges {
  readonly status: OrderStatus;
  readonly cancelledAt?: Date;
  readonly cancelReason?: string;
}

export interface OrderPageQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly status?: OrderStatus;
  readonly customerId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly search?: string;
}

/** A variant as it is about to be sold. */
export interface SaleVariant extends VariantRecord {
  readonly productName: string;
  readonly productFields: CustomFieldValues;
}

/** Cancelled orders are not counted. */
export interface CustomerTotals {
  readonly orderCount: number;
  readonly totalSpentMinor: number;
}

export interface StoredResponse {
  readonly requestHash: string;
  readonly responseBody: unknown;
}

export interface OrderRepositoryPort {
  /**
   * Takes the key for this transaction and returns null, or returns what an earlier committed
   * request stored. Waits for a request that is still running with the same key.
   */
  claimIdempotencyKey(
    office: OfficeRef,
    key: string,
    requestHash: string,
    tx: TransactionContext,
  ): Promise<StoredResponse | null>;
  /** What a committed request stored under the key, without taking it. */
  findStoredResponse(office: OfficeRef, key: string): Promise<StoredResponse | null>;
  saveResponse(
    office: OfficeRef,
    key: string,
    status: number,
    body: unknown,
    tx: TransactionContext,
  ): Promise<void>;
  /** Locks the variants in id order, so two orders cannot deadlock. */
  lockVariants(
    office: OfficeRef,
    variantIds: readonly string[],
    tx: TransactionContext,
  ): Promise<readonly SaleVariant[]>;
  /** The office's next order number, from 1001. */
  takeOrderNumber(office: OfficeRef, tx: TransactionContext): Promise<number>;
  /** Whether an order of this office already has the number. */
  isDisplayNumberUsed(office: OfficeRef, number: string, tx: TransactionContext): Promise<boolean>;
  insertOrder(
    order: NewOrder,
    items: readonly NewOrderItem[],
    tx: TransactionContext,
  ): Promise<OrderDetail>;
  /** With `tx`, locks the row until the transaction ends. */
  findOrder(office: OfficeRef, id: string, tx?: TransactionContext): Promise<OrderRecord | null>;
  listItems(
    office: OfficeRef,
    orderId: string,
    tx?: TransactionContext,
  ): Promise<readonly OrderItemRecord[]>;
  updateOrder(
    office: OfficeRef,
    id: string,
    changes: OrderChanges,
    tx: TransactionContext,
  ): Promise<OrderRecord>;
  /** Newest first. */
  listOrders(
    office: OfficeRef,
    query: OrderPageQuery,
  ): Promise<{ readonly items: readonly OrderRecord[]; readonly totalItems: number }>;
  customerTotals(
    office: OfficeRef,
    customerId: string,
    tx?: TransactionContext,
  ): Promise<CustomerTotals>;
  /** Oldest unconfirmed storefront COD orders created on or before `cutoff`. */
  findExpiredStorefrontOrderRefs(
    cutoff: Date,
    limit: number,
  ): Promise<readonly (OfficeRef & { readonly id: string })[]>;
  /**
   * Locks one pending storefront order if it is still eligible for expiry, skipping locked rows
   * so overlapping sweeps never double-release stock.
   */
  lockPendingStorefrontOrder(
    office: OfficeRef,
    id: string,
    cutoff: Date,
    tx: TransactionContext,
  ): Promise<OrderRecord | null>;
}

export function orderNotFound(): NotFoundError {
  return new NotFoundError('ORDER_NOT_FOUND', 'Order not found in this office');
}

const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  pending: 'confirmed',
  confirmed: 'shipped',
  shipped: 'delivered',
};

function invalidTransition(from: OrderStatus, to: OrderStatus): ConflictError {
  return new ConflictError(
    'ORDER_INVALID_TRANSITION',
    `An order that is ${from} cannot become ${to}`,
  );
}

/** One step forward at a time. Cancelling is its own action. */
export function assertNextStatus(from: OrderStatus, to: OrderStatus): void {
  if (NEXT_STATUS[from] !== to) {
    throw invalidTransition(from, to);
  }
}

export function assertCancellable(from: OrderStatus): void {
  if (from !== 'pending' && from !== 'confirmed') {
    throw invalidTransition(from, 'cancelled');
  }
}

/** One line per variant, in the order first named. `index` is that first position. */
export function mergeLines(
  items: readonly { readonly variantId: string; readonly quantity: number }[],
): { readonly variantId: string; readonly quantity: number; readonly index: number }[] {
  const lines = new Map<string, { variantId: string; quantity: number; index: number }>();
  for (const [index, { variantId: given, quantity }] of items.entries()) {
    // UUIDs are accepted in either case; the database answers in lower case.
    const variantId = given.toLowerCase();
    const line = lines.get(variantId);
    if (line) {
      line.quantity += quantity;
    } else {
      lines.set(variantId, { variantId, quantity, index });
    }
  }
  return [...lines.values()];
}

export function orderTotals(
  lineTotals: readonly number[],
  discountMinor: number,
  deliveryFeeMinor: number,
): { readonly subtotalMinor: number; readonly totalMinor: number } {
  const subtotalMinor = lineTotals.reduce((sum, line) => sum + line, 0);
  const invalid = (field: string, message: string, code: string) =>
    new ValidationError('Request validation failed', [{ field, message, code }]);

  if (!Number.isSafeInteger(subtotalMinor)) {
    throw invalid('items', 'The order total is too large', 'too_big');
  }
  if (discountMinor > subtotalMinor) {
    throw invalid('discountMinor', 'The discount cannot exceed the subtotal', 'too_big');
  }
  const totalMinor = subtotalMinor - discountMinor + deliveryFeeMinor;
  if (!Number.isSafeInteger(totalMinor)) {
    throw invalid('deliveryFeeMinor', 'The order total is too large', 'too_big');
  }
  return { subtotalMinor, totalMinor };
}
