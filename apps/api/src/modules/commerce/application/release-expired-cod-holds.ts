import { MAX_STOCK } from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { OrderRepositoryPort } from '../domain/orders.js';
import type { StockService } from './stock-service.js';

const DEFAULT_BATCH_SIZE = 100;
const AUTO_CANCEL_REASON = 'Unconfirmed storefront order expired';
const STOCK_RELEASE_NOTE = 'Auto-cancelled: unconfirmed storefront COD hold expired';

export interface ReleaseExpiredCodHoldsLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

export interface ReleaseExpiredCodHoldsDeps {
  readonly orders: Pick<
    OrderRepositoryPort,
    | 'findExpiredStorefrontOrderRefs'
    | 'lockPendingStorefrontOrder'
    | 'listItems'
    | 'lockVariants'
    | 'updateOrder'
  >;
  readonly stock: StockService;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
  readonly expiryHours: number;
  readonly logger?: ReleaseExpiredCodHoldsLogger;
}

export interface ReleaseExpiredCodHoldsResult {
  readonly releasedCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
}

/**
 * Releases reserved stock for unconfirmed (`pending`) storefront (`source = 'web'`) COD orders
 * older than the configured expiry window.
 *
 * Each order is processed in its own transaction with `FOR UPDATE SKIP LOCKED`, so overlapping
 * runs (or a concurrent staff confirmation) never double-release stock or double-write audit rows.
 */
export class ReleaseExpiredCodHoldsUseCase {
  constructor(private readonly deps: ReleaseExpiredCodHoldsDeps) {}

  async execute(input?: {
    readonly now?: Date;
    readonly expiryHours?: number;
    readonly batchSize?: number;
  }): Promise<ReleaseExpiredCodHoldsResult> {
    const now = input?.now ?? new Date();
    const expiryHours = input?.expiryHours ?? this.deps.expiryHours;
    const batchSize = input?.batchSize ?? DEFAULT_BATCH_SIZE;
    const cutoff = new Date(now.getTime() - expiryHours * 60 * 60 * 1000);

    const candidates = await this.deps.orders.findExpiredStorefrontOrderRefs(cutoff, batchSize);
    let releasedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;

    for (const candidate of candidates) {
      const office = { tenantId: candidate.tenantId, officeId: candidate.officeId };
      try {
        const released = await this.deps.unitOfWork.execute(async (tx) => {
          const order = await this.deps.orders.lockPendingStorefrontOrder(
            office,
            candidate.id,
            cutoff,
            tx,
          );
          if (!order) {
            return false;
          }

          const items = await this.deps.orders.listItems(office, order.id, tx);
          const variants = await this.deps.orders.lockVariants(
            office,
            items.map((item) => item.variantId),
            tx,
          );
          const onHand = new Map(variants.map((variant) => [variant.id, variant.stockOnHand]));

          for (const { variantId, quantity, sku } of items) {
            if ((onHand.get(variantId) ?? 0) + quantity > MAX_STOCK) {
              throw new ConflictError(
                'STOCK_LIMIT_EXCEEDED',
                `Returning ${sku} would take its stock above ${MAX_STOCK}`,
              );
            }
            await this.deps.stock.apply(tx, office, {
              variantId,
              delta: quantity,
              reason: 'order_cancel',
              note: STOCK_RELEASE_NOTE,
              orderId: order.id,
              performedBy: null,
            });
          }

          const cancelled = await this.deps.orders.updateOrder(
            office,
            order.id,
            { status: 'cancelled', cancelledAt: now, cancelReason: AUTO_CANCEL_REASON },
            tx,
          );

          await this.deps.auditLog.record(
            {
              actorUserId: null,
              tenantId: cancelled.tenantId,
              officeId: cancelled.officeId,
              scopeType: 'office',
              action: 'office.commerce.order.cancelled',
              targetType: 'order',
              targetId: cancelled.id,
              metadata: {
                actorKind: 'system',
                reason: 'cod_hold_expired',
                number: cancelled.number,
                from: order.status,
              },
            },
            tx,
          );

          return true;
        });

        if (released) {
          releasedCount += 1;
        } else {
          skippedCount += 1;
        }
      } catch (err) {
        failedCount += 1;
        this.deps.logger?.error(
          { err, tenantId: office.tenantId, officeId: office.officeId, orderId: candidate.id },
          'Failed to release expired storefront COD stock hold',
        );
      }
    }

    if (releasedCount > 0 || failedCount > 0) {
      this.deps.logger?.info(
        { releasedCount, skippedCount, failedCount, expiryHours },
        'Completed expired storefront COD stock hold sweep',
      );
    }

    return { releasedCount, skippedCount, failedCount };
  }
}
