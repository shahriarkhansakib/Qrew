import { createHash } from 'node:crypto';
import {
  type CreateOrderRequest,
  formatModuleNumber,
  MAX_STOCK,
  type OrderDetailDto,
  type OrderDto,
  parseModuleConfig,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError } from '../../../shared/errors.js';
import { generateId } from '../../../shared/id.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { NumberingService } from '../../numbering/index.js';
import type { OfficeModuleConfigReaderPort } from '../../tenancy/index.js';
import type { OfficeRef, OfficeSettingsRepositoryPort } from '../domain/commerce.js';
import { type CustomerRepositoryPort, customerNotFound } from '../domain/customers.js';
import {
  assertCancellable,
  assertNextStatus,
  mergeLines,
  type OrderDetail,
  type OrderPageQuery,
  type OrderRecord,
  type OrderRepositoryPort,
  type OrderStatus,
  orderNotFound,
  orderTotals,
  type SaleVariant,
  type StoredResponse,
} from '../domain/orders.js';
import { variantNotFound } from '../domain/products.js';
import type { OfficeDecision } from './office-modules.js';
import { officeSettingsNotFound } from './office-settings.js';
import type { StockService } from './stock-service.js';

export interface OrderUseCaseDeps {
  readonly orders: OrderRepositoryPort;
  readonly customers: CustomerRepositoryPort;
  readonly stock: StockService;
  readonly officeSettings: OfficeSettingsRepositoryPort;
  readonly moduleConfig: OfficeModuleConfigReaderPort;
  readonly numbering: NumberingService;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
}

/** A guest ordering on the shop's website, known only by the channel that website uses. */
export interface StorefrontActor {
  readonly actorKind: 'storefront_channel';
  readonly actorUserId: null;
  readonly actorMembershipId: null;
  readonly channelId: string;
  readonly channelName: string;
  readonly scope: OfficeDecision['scope'];
}

/** Who creates an order. Staff are authorized by `authz`, a website by its storefront key. */
export type OrderActor = OfficeDecision | StorefrontActor;

export function orderActorMetadata(actor: OrderActor): Record<string, unknown> {
  return actor.actorKind === 'storefront_channel'
    ? {
        actorKind: actor.actorKind,
        actorName: `Storefront: ${actor.channelName}`,
        storefrontChannelId: actor.channelId,
      }
    : { actorMembershipId: actor.actorMembershipId };
}

/** What to place, resolved inside the order's transaction. */
export interface PreparedOrder {
  readonly request: CreateOrderRequest;
  /** Who the order is for, when that differs from the customer record's name. */
  readonly recipientName?: string;
}

export function toOrderDto(order: OrderRecord): OrderDto {
  return {
    ...order,
    displayNumber: order.displayNumber ?? `#${order.number}`,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
  };
}

export function toOrderDetailDto({ order, items }: OrderDetail): OrderDetailDto {
  return { ...toOrderDto(order), items: [...items] };
}

/** The audit log names the order, never the customer's personal data. */
function recordAudit(
  auditLog: AuditLogPort,
  decision: OrderActor,
  action: 'created' | 'status_changed' | 'cancelled',
  order: OrderRecord,
  metadata: Record<string, unknown>,
  tx: TransactionContext,
): Promise<void> {
  return auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId: decision.scope.tenantId,
      officeId: decision.scope.officeId,
      scopeType: 'office',
      action: `office.commerce.order.${action}`,
      targetType: 'order',
      targetId: order.id,
      metadata: {
        ...orderActorMetadata(decision),
        number: order.number,
        ...metadata,
      },
    },
    tx,
  );
}

async function lockOrder(
  deps: OrderUseCaseDeps,
  decision: OfficeDecision,
  orderId: string,
  tx: TransactionContext,
): Promise<OrderRecord> {
  const order = await deps.orders.findOrder(decision.scope, orderId, tx);
  if (!order) {
    throw orderNotFound();
  }
  return order;
}

type OrderLine = ReturnType<typeof mergeLines>[number] & { readonly variant: SaleVariant };

/** Locks the variants and refuses unknown, archived or short ones. */
async function lockLines(
  deps: OrderUseCaseDeps,
  decision: OrderActor,
  request: CreateOrderRequest,
  tx: TransactionContext,
): Promise<OrderLine[]> {
  const merged = mergeLines(request.items);
  const variants = await deps.orders.lockVariants(
    decision.scope,
    merged.map((line) => line.variantId),
    tx,
  );
  const byId = new Map(variants.map((variant) => [variant.id, variant]));
  const lines = merged.map((line) => {
    const variant = byId.get(line.variantId);
    if (!variant) {
      throw variantNotFound();
    }
    if (variant.status === 'archived') {
      throw new ConflictError('RECORD_ARCHIVED', 'An archived variant cannot be sold');
    }
    return { ...line, variant };
  });

  const short = lines.filter((line) => line.quantity > line.variant.stockOnHand);
  if (short.length > 0) {
    throw new ConflictError(
      'INSUFFICIENT_STOCK',
      'Not enough stock for this order',
      short.map((line) => ({
        field: `items.${line.index}.quantity`,
        message: `Only ${line.variant.stockOnHand} of ${line.variant.sku} left`,
        code: 'insufficient_stock',
      })),
    );
  }
  return lines;
}

function hashRequest(request: unknown): string {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex');
}

function replayed(earlier: StoredResponse, requestHash: string): OrderDetailDto {
  if (earlier.requestHash !== requestHash) {
    throw new ConflictError(
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used for a different request',
    );
  }
  // A response stored before orders had a source or displayNumber was a staff order.
  const stored = earlier.responseBody as Omit<
    OrderDetailDto,
    'source' | 'storefrontChannelId' | 'displayNumber'
  > &
    Partial<Pick<OrderDetailDto, 'source' | 'storefrontChannelId' | 'displayNumber'>>;
  return {
    ...stored,
    displayNumber: stored.displayNumber ?? `#${stored.number}`,
    source: stored.source ?? 'admin',
    storefrontChannelId: stored.storefrontChannelId ?? null,
  };
}

export class CreateOrderUseCase {
  constructor(private readonly deps: OrderUseCaseDeps) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly idempotencyKey: string;
    readonly request: CreateOrderRequest;
  }): Promise<OrderDetailDto> {
    const { decision, idempotencyKey, request } = input;
    // The parsed body has its keys in schema order, so equal bodies hash equally.
    return this.createOnce(decision, idempotencyKey, hashRequest(request), async () => ({
      request,
    }));
  }

  /**
   * The same create for a website order. The caller hashes its own request and resolves the
   * customer in `prepare`, which runs in the order's transaction and not on a replay.
   */
  executeForStorefront(input: {
    readonly actor: StorefrontActor;
    readonly idempotencyKey: string;
    readonly requestHash: string;
    readonly prepare: (tx: TransactionContext) => Promise<PreparedOrder>;
  }): Promise<OrderDetailDto> {
    return this.createOnce(input.actor, input.idempotencyKey, input.requestHash, input.prepare);
  }

  /** The stored response of an earlier request with this key, or null. */
  async findReplay(
    office: OfficeRef,
    idempotencyKey: string,
    requestHash: string,
  ): Promise<OrderDetailDto | null> {
    const earlier = await this.deps.orders.findStoredResponse(office, idempotencyKey);
    return earlier ? replayed(earlier, requestHash) : null;
  }

  /**
   * The key is taken first, inside the same transaction as the order. A retry gets the stored
   * response; a create that fails rolls the key back, so it can be tried again.
   */
  private createOnce(
    actor: OrderActor,
    idempotencyKey: string,
    requestHash: string,
    prepare: (tx: TransactionContext) => Promise<PreparedOrder>,
  ): Promise<OrderDetailDto> {
    const { orders } = this.deps;

    return this.deps.unitOfWork.execute(async (tx) => {
      const earlier = await orders.claimIdempotencyKey(
        actor.scope,
        idempotencyKey,
        requestHash,
        tx,
      );
      if (earlier) {
        return replayed(earlier, requestHash);
      }

      const response = toOrderDetailDto(await this.place(actor, await prepare(tx), tx));
      await orders.saveResponse(actor.scope, idempotencyKey, 201, response, tx);
      return response;
    });
  }

  private async place(
    decision: OrderActor,
    { request, recipientName }: PreparedOrder,
    tx: TransactionContext,
  ): Promise<OrderDetail> {
    const { orders, customers, stock, auditLog } = this.deps;
    const { tenantId, officeId } = decision.scope;

    const customer = await customers.findCustomer(decision.scope, request.customerId, tx);
    if (!customer) {
      throw customerNotFound();
    }
    if (customer.status === 'archived') {
      throw new ConflictError('RECORD_ARCHIVED', 'An archived customer cannot place orders');
    }

    const lines = await lockLines(this.deps, decision, request, tx);
    const items = lines.map(({ variant, quantity }) => ({
      variantId: variant.id,
      productName: variant.productName,
      sku: variant.sku,
      options: variant.options,
      fieldsSnapshot: { product: variant.productFields, variant: variant.fields },
      quantity,
      unitPriceMinor: variant.priceMinor,
      lineTotalMinor: variant.priceMinor * quantity,
    }));
    const { discountMinor, shippingAddress, note } = request;
    const configEntry = await this.deps.moduleConfig.findModuleConfig(decision.scope, 'orders', tx);
    const ordersConfig = parseModuleConfig('orders', configEntry?.config ?? {});
    const deliveryFeeMinor = request.deliveryFeeMinor ?? ordersConfig.defaultDeliveryFeeMinor ?? 0;
    const totals = orderTotals(
      items.map((item) => item.lineTotalMinor),
      discountMinor,
      deliveryFeeMinor,
    );
    const number = await orders.takeOrderNumber(decision.scope, tx);
    const numbering = ordersConfig.numbering;
    // A configured format uses the shared numbering service; otherwise the legacy prefix style.
    const displayNumber = numbering?.format
      ? (
          await this.deps.numbering.take(
            decision.scope,
            {
              scope: 'orders',
              format: numbering.format,
              resetPeriod: numbering.resetPeriod,
              prefix: numbering.prefix,
              isUsed: (candidate) => orders.isDisplayNumberUsed(decision.scope, candidate, tx),
            },
            tx,
          )
        ).number
      : formatModuleNumber(number, numbering);

    const currency = await this.deps.officeSettings.lockCurrencyForRead(decision.scope, tx);
    if (!currency) {
      throw officeSettingsNotFound();
    }

    const created = await orders.insertOrder(
      {
        ...totals,
        id: generateId(),
        tenantId,
        officeId,
        number,
        displayNumber,
        customerId: customer.id,
        customerName: recipientName ?? customer.name,
        customerPhone: customer.phone,
        shippingAddress,
        note,
        discountMinor,
        deliveryFeeMinor,
        currency,
        createdBy: decision.actorMembershipId,
        source: decision.actorKind === 'storefront_channel' ? 'web' : 'admin',
        storefrontChannelId:
          decision.actorKind === 'storefront_channel' ? decision.channelId : null,
      },
      items,
      tx,
    );
    for (const { variantId, quantity } of items) {
      await stock.apply(tx, decision.scope, {
        variantId,
        delta: -quantity,
        reason: 'order',
        orderId: created.order.id,
        performedBy: decision.actorMembershipId,
      });
    }
    await recordAudit(
      auditLog,
      decision,
      'created',
      created.order,
      { totalMinor: created.order.totalMinor, lines: items.length },
      tx,
    );
    return created;
  }
}

export class ListOrdersUseCase {
  constructor(private readonly deps: OrderUseCaseDeps) {}

  execute(input: { readonly decision: OfficeDecision; readonly query: OrderPageQuery }) {
    return this.deps.orders.listOrders(input.decision.scope, input.query);
  }
}

export class GetOrderUseCase {
  constructor(private readonly deps: OrderUseCaseDeps) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly orderId: string;
  }): Promise<OrderDetail> {
    const { scope } = input.decision;
    const order = await this.deps.orders.findOrder(scope, input.orderId);
    if (!order) {
      throw orderNotFound();
    }
    return { order, items: await this.deps.orders.listItems(scope, order.id) };
  }
}

export class UpdateOrderStatusUseCase {
  constructor(private readonly deps: OrderUseCaseDeps) {}

  execute(input: {
    readonly decision: OfficeDecision;
    readonly orderId: string;
    readonly status: OrderStatus;
  }): Promise<OrderDetail> {
    const { decision, orderId, status } = input;
    const { orders, auditLog } = this.deps;

    return this.deps.unitOfWork.execute(async (tx) => {
      const existing = await lockOrder(this.deps, decision, orderId, tx);
      assertNextStatus(existing.status, status);
      const order = await orders.updateOrder(decision.scope, orderId, { status }, tx);
      const metadata = { from: existing.status, to: status };
      await recordAudit(auditLog, decision, 'status_changed', order, metadata, tx);
      return { order, items: await orders.listItems(decision.scope, orderId, tx) };
    });
  }
}

export class CancelOrderUseCase {
  constructor(private readonly deps: OrderUseCaseDeps) {}

  /** Returns the stock in the same transaction, to archived variants too. */
  execute(input: {
    readonly decision: OfficeDecision;
    readonly orderId: string;
    readonly reason: string;
  }): Promise<OrderDetail> {
    const { decision, orderId, reason } = input;
    const { orders, stock, auditLog } = this.deps;

    return this.deps.unitOfWork.execute(async (tx) => {
      const existing = await lockOrder(this.deps, decision, orderId, tx);
      assertCancellable(existing.status);
      const items = await orders.listItems(decision.scope, orderId, tx);
      const variants = await orders.lockVariants(
        decision.scope,
        items.map((item) => item.variantId),
        tx,
      );
      const onHand = new Map(variants.map((variant) => [variant.id, variant.stockOnHand]));

      for (const { variantId, quantity, sku } of items) {
        // `StockService` does not cap stock, so a caller that adds it must.
        if ((onHand.get(variantId) ?? 0) + quantity > MAX_STOCK) {
          throw new ConflictError(
            'STOCK_LIMIT_EXCEEDED',
            `Returning ${sku} would take its stock above ${MAX_STOCK}`,
          );
        }
        await stock.apply(tx, decision.scope, {
          variantId,
          delta: quantity,
          reason: 'order_cancel',
          orderId,
          performedBy: decision.actorMembershipId,
        });
      }
      const order = await orders.updateOrder(
        decision.scope,
        orderId,
        { status: 'cancelled', cancelledAt: new Date(), cancelReason: reason },
        tx,
      );
      await recordAudit(auditLog, decision, 'cancelled', order, { from: existing.status }, tx);
      return { order, items };
    });
  }
}
