import { ConflictError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeRef } from '../domain/commerce.js';
import type { NewStockMovement, StockLedgerPort, StockMovementRecord } from '../domain/stock.js';

/** The only writer of `product_variants.stock_on_hand`. */
export class StockService {
  constructor(private readonly ledger: StockLedgerPort) {}

  /** Changes stock and records the movement in the caller's transaction. */
  async apply(
    tx: TransactionContext,
    office: OfficeRef,
    movement: NewStockMovement,
  ): Promise<StockMovementRecord> {
    const stockAfter = await this.ledger.addToStock(office, movement.variantId, movement.delta, tx);
    if (stockAfter === null) {
      throw new ConflictError('INSUFFICIENT_STOCK', 'Not enough stock for this change');
    }
    return this.ledger.insertMovement(office, { ...movement, stockAfter }, tx);
  }
}
