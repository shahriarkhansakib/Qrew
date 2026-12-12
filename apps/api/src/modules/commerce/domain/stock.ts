import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeRef } from './commerce.js';

export type StockMovementReason = 'opening' | 'receive' | 'adjust' | 'order' | 'order_cancel';

export interface NewStockMovement {
  readonly variantId: string;
  readonly delta: number;
  readonly reason: StockMovementReason;
  readonly note?: string | null;
  readonly orderId?: string | null;
  /** Tenant membership id of the actor. */
  readonly performedBy: string | null;
}

/** Append-only: there is deliberately no way to change or delete a movement. */
export interface StockLedgerPort {
  /** Returns the new stock, or null when the variant is missing or stock would go below 0. */
  addToStock(
    office: OfficeRef,
    variantId: string,
    delta: number,
    tx: TransactionContext,
  ): Promise<number | null>;
  insertMovement(
    office: OfficeRef,
    movement: NewStockMovement & { readonly stockAfter: number },
    tx: TransactionContext,
  ): Promise<void>;
}
