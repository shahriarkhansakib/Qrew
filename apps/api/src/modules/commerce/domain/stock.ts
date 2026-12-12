import type { StockMovementReason } from '@qrew/contracts';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeRef } from './commerce.js';
import type { VariantRecord } from './products.js';

export type { StockMovementReason };

export interface NewStockMovement {
  readonly variantId: string;
  readonly delta: number;
  readonly reason: StockMovementReason;
  readonly note?: string | null;
  readonly orderId?: string | null;
  /** Tenant membership id of the actor. */
  readonly performedBy: string | null;
}

export interface StockMovementRecord {
  readonly id: string;
  readonly variantId: string;
  readonly delta: number;
  readonly reason: StockMovementReason;
  readonly note: string | null;
  readonly orderId: string | null;
  readonly performedBy: string | null;
  readonly stockAfter: number;
  readonly createdAt: Date;
}

/** A movement with what a history screen needs to name it. */
export interface StockMovementEntry extends StockMovementRecord {
  readonly productId: string;
  readonly sku: string;
}

export interface LowStockVariant extends VariantRecord {
  readonly productName: string;
}

export interface PageQuery {
  readonly page: number;
  readonly pageSize: number;
}

export interface StockMovementQuery extends PageQuery {
  readonly variantId?: string;
  readonly productId?: string;
  readonly reason?: StockMovementReason;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly totalItems: number;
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
  ): Promise<StockMovementRecord>;
  /** Newest first. */
  listMovements(office: OfficeRef, query: StockMovementQuery): Promise<Page<StockMovementEntry>>;
  /** Active variants at or below their threshold, furthest below first. */
  listLowStock(office: OfficeRef, query: PageQuery): Promise<Page<LowStockVariant>>;
}
