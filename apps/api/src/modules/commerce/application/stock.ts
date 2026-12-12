import { type AdjustStockRequest, MAX_STOCK, type ReceiveStockRequest } from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ValidationError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import { type ProductRepositoryPort, variantNotFound } from '../domain/products.js';
import type {
  PageQuery,
  StockLedgerPort,
  StockMovementEntry,
  StockMovementQuery,
} from '../domain/stock.js';
import type { OfficeDecision } from './office-modules.js';
import type { StockService } from './stock-service.js';

export interface StockUseCaseDeps {
  readonly products: ProductRepositoryPort;
  readonly ledger: StockLedgerPort;
  readonly stock: StockService;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
}

interface StockChange {
  readonly decision: OfficeDecision;
  readonly variantId: string;
  readonly delta: number;
  readonly reason: 'adjust' | 'receive';
  readonly note: string | null;
}

/** A hand-made stock change to an active variant, with its audit event, in one transaction. */
function changeStock(deps: StockUseCaseDeps, change: StockChange): Promise<StockMovementEntry> {
  const { decision, variantId, delta, reason, note } = change;
  const { tenantId, officeId } = decision.scope;

  return deps.unitOfWork.execute(async (tx) => {
    // Locks the variant, so it cannot be archived or restocked until this commits.
    const variant = await deps.products.findVariant(decision.scope, variantId, tx);
    if (!variant) {
      throw variantNotFound();
    }
    if (variant.status === 'archived') {
      throw new ConflictError('RECORD_ARCHIVED', 'An archived record cannot be changed');
    }
    if (variant.stockOnHand + delta > MAX_STOCK) {
      const field = reason === 'adjust' ? 'delta' : 'quantity';
      const message = `Stock cannot exceed ${MAX_STOCK}`;
      throw new ValidationError('Request validation failed', [{ field, message, code: 'too_big' }]);
    }

    const movement = await deps.stock.apply(tx, decision.scope, {
      variantId,
      delta,
      reason,
      note,
      performedBy: decision.actorMembershipId,
    });
    await deps.auditLog.record(
      {
        actorUserId: decision.actorUserId,
        tenantId,
        officeId,
        scopeType: 'office',
        action: `office.commerce.stock.${reason === 'adjust' ? 'adjusted' : 'received'}`,
        targetType: 'product_variant',
        targetId: variantId,
        metadata: {
          actorMembershipId: decision.actorMembershipId,
          movementId: movement.id,
          sku: variant.sku,
          delta,
          stockAfter: movement.stockAfter,
        },
      },
      tx,
    );
    return { ...movement, productId: variant.productId, sku: variant.sku };
  });
}

export class AdjustStockUseCase {
  constructor(private readonly deps: StockUseCaseDeps) {}

  execute(input: {
    readonly decision: OfficeDecision;
    readonly variantId: string;
    readonly adjustment: AdjustStockRequest;
  }): Promise<StockMovementEntry> {
    const { decision, variantId, adjustment } = input;
    const { delta, note } = adjustment;
    return changeStock(this.deps, { decision, variantId, delta, note, reason: 'adjust' });
  }
}

export class ReceiveStockUseCase {
  constructor(private readonly deps: StockUseCaseDeps) {}

  execute(input: {
    readonly decision: OfficeDecision;
    readonly variantId: string;
    readonly receipt: ReceiveStockRequest;
  }): Promise<StockMovementEntry> {
    const { decision, variantId, receipt } = input;
    return changeStock(this.deps, {
      decision,
      variantId,
      delta: receipt.quantity,
      note: receipt.note ?? null,
      reason: 'receive',
    });
  }
}

export class ListStockMovementsUseCase {
  constructor(private readonly deps: StockUseCaseDeps) {}

  execute(input: { readonly decision: OfficeDecision; readonly query: StockMovementQuery }) {
    return this.deps.ledger.listMovements(input.decision.scope, input.query);
  }
}

export class ListLowStockUseCase {
  constructor(private readonly deps: StockUseCaseDeps) {}

  execute(input: { readonly decision: OfficeDecision; readonly query: PageQuery }) {
    return this.deps.ledger.listLowStock(input.decision.scope, input.query);
  }
}
