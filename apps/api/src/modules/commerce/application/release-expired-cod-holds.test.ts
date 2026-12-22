import { MAX_STOCK } from '@qrew/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AuditLogPort } from '../../../shared/audit.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import { asOfficeId, asTenantId } from '../../authz/index.js';
import type { OfficeRef } from '../domain/commerce.js';
import type { OrderItemRecord, OrderRecord, SaleVariant } from '../domain/orders.js';
import type { StockLedgerPort } from '../domain/stock.js';
import { ReleaseExpiredCodHoldsUseCase } from './release-expired-cod-holds.js';
import { StockService } from './stock-service.js';

const OFFICE: OfficeRef = {
  tenantId: asTenantId('01950000-0000-7000-8000-000000000001'),
  officeId: asOfficeId('01950000-0000-7000-8000-000000000002'),
};

function makeOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  const now = new Date('2026-12-20T00:00:00.000Z');
  return {
    ...OFFICE,
    id: '01950000-0000-7000-8000-000000000101',
    number: 1001,
    displayNumber: null,
    customerId: '01950000-0000-7000-8000-000000000201',
    customerName: 'Shopper',
    customerPhone: '+8801711000001',
    shippingAddress: 'Dhaka',
    note: null,
    status: 'pending',
    subtotalMinor: 10000,
    discountMinor: 0,
    deliveryFeeMinor: 0,
    totalMinor: 10000,
    currency: 'BDT',
    createdBy: null,
    source: 'web',
    storefrontChannelId: '01950000-0000-7000-8000-000000000301',
    createdAt: now,
    updatedAt: now,
    cancelledAt: null,
    cancelReason: null,
    ...overrides,
  };
}

function makeItem(variantId: string, quantity: number): OrderItemRecord {
  return {
    id: '01950000-0000-7000-8000-000000000401',
    variantId,
    productName: 'Shirt',
    sku: 'SHIRT-M',
    options: { Size: 'M' },
    fieldsSnapshot: { product: {}, variant: {} },
    quantity,
    unitPriceMinor: 5000,
    lineTotalMinor: 5000 * quantity,
  };
}

function makeVariant(id: string, stockOnHand: number): SaleVariant {
  const now = new Date('2026-12-01T00:00:00.000Z');
  return {
    ...OFFICE,
    id,
    productId: '01950000-0000-7000-8000-000000000501',
    sku: 'SHIRT-M',
    options: { Size: 'M' },
    priceMinor: 5000,
    stockOnHand,
    lowStockThreshold: 2,
    fields: {},
    status: 'active',
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    productName: 'Shirt',
    productFields: {},
  };
}

function createHarness(initialOrders: OrderRecord[], initialStock: Record<string, number>) {
  const orderMap = new Map(initialOrders.map((o) => [o.id, { ...o }]));
  const itemsByOrder = new Map<string, OrderItemRecord[]>();
  const stockByVariant = new Map(Object.entries(initialStock));
  const lockedOrders = new Set<string>();
  const movements: unknown[] = [];
  const audits: unknown[] = [];

  const unitOfWork: UnitOfWorkPort = {
    execute: async (work) => work({} as TransactionContext),
    executeWithAdvisoryLock: async (_key, work) => work({} as TransactionContext),
  };

  const ledger: StockLedgerPort = {
    addToStock: async (_office, variantId, delta) => {
      const next = (stockByVariant.get(variantId) ?? 0) + delta;
      if (next < 0) return null;
      stockByVariant.set(variantId, next);
      return next;
    },
    insertMovement: async (_office, movement) => {
      const rec = {
        id: '01950000-0000-7000-8000-000000000999',
        ...movement,
        note: movement.note ?? null,
        orderId: movement.orderId ?? null,
        createdAt: new Date(),
      };
      movements.push(rec);
      return rec;
    },
    listMovements: async () => ({ items: [], totalItems: 0 }),
    listLowStock: async () => ({ items: [], totalItems: 0 }),
  };

  const auditLog: AuditLogPort = {
    record: async (entry) => {
      audits.push(entry);
    },
  };

  const logger = { info: vi.fn(), error: vi.fn() };

  const orders = {
    findExpiredStorefrontOrderRefs: async (cutoff: Date, limit: number) =>
      [...orderMap.values()]
        .filter((o) => o.source === 'web' && o.status === 'pending' && o.createdAt <= cutoff)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, limit)
        .map((o) => ({ tenantId: o.tenantId, officeId: o.officeId, id: o.id })),
    lockPendingStorefrontOrder: async (_office: OfficeRef, id: string, cutoff: Date) => {
      if (lockedOrders.has(id)) return null;
      const o = orderMap.get(id);
      if (o?.source !== 'web' || o.status !== 'pending' || o.createdAt > cutoff) return null;
      lockedOrders.add(id);
      return o;
    },
    listItems: async (_office: OfficeRef, orderId: string) => itemsByOrder.get(orderId) ?? [],
    lockVariants: async (_office: OfficeRef, variantIds: readonly string[]) =>
      variantIds.map((id) => makeVariant(id, stockByVariant.get(id) ?? 0)),
    updateOrder: async (
      _office: OfficeRef,
      id: string,
      changes: { status: OrderRecord['status']; cancelledAt?: Date; cancelReason?: string },
    ) => {
      const current = orderMap.get(id);
      if (!current) throw new Error('missing');
      const updated: OrderRecord = {
        ...current,
        status: changes.status,
        cancelledAt: changes.cancelledAt ?? current.cancelledAt,
        cancelReason: changes.cancelReason ?? current.cancelReason,
      };
      orderMap.set(id, updated);
      lockedOrders.delete(id);
      return updated;
    },
  };

  const useCase = new ReleaseExpiredCodHoldsUseCase({
    orders,
    stock: new StockService(ledger),
    unitOfWork,
    auditLog,
    expiryHours: 48,
    logger,
  });

  return { useCase, orderMap, itemsByOrder, stockByVariant, movements, audits, logger };
}

describe('ReleaseExpiredCodHoldsUseCase', () => {
  const variantId = '01950000-0000-7000-8000-000000000601';

  describe('happy paths', () => {
    it('cancels expired pending storefront COD orders, restores stock, and records movement + audit', async () => {
      const order = makeOrder({ createdAt: new Date('2026-12-19T00:00:00.000Z') });
      const { useCase, orderMap, itemsByOrder, stockByVariant, movements, audits } = createHarness(
        [order],
        { [variantId]: 7 },
      );
      itemsByOrder.set(order.id, [makeItem(variantId, 3)]);

      const now = new Date('2026-12-22T00:00:00.000Z');
      const result = await useCase.execute({ now });

      expect(result).toEqual({ releasedCount: 1, skippedCount: 0, failedCount: 0 });
      expect(stockByVariant.get(variantId)).toBe(10);
      expect(orderMap.get(order.id)?.status).toBe('cancelled');
      expect(movements).toHaveLength(1);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        actorUserId: null,
        action: 'office.commerce.order.cancelled',
        targetId: order.id,
        metadata: { actorKind: 'system', reason: 'cod_hold_expired', from: 'pending' },
      });
    });
  });

  describe('edge cases', () => {
    it('skips confirmed storefront orders, fresh pending orders, and old pending staff orders', async () => {
      const confirmed = makeOrder({
        id: '01950000-0000-7000-8000-000000000102',
        status: 'confirmed',
        createdAt: new Date('2026-12-18T00:00:00.000Z'),
      });
      const fresh = makeOrder({
        id: '01950000-0000-7000-8000-000000000103',
        status: 'pending',
        createdAt: new Date('2026-12-21T12:00:00.000Z'),
      });
      const staff = makeOrder({
        id: '01950000-0000-7000-8000-000000000104',
        source: 'admin',
        status: 'pending',
        createdAt: new Date('2026-12-18T00:00:00.000Z'),
      });
      const { useCase, stockByVariant, movements, audits } = createHarness(
        [confirmed, fresh, staff],
        { [variantId]: 5 },
      );

      const result = await useCase.execute({ now: new Date('2026-12-22T00:00:00.000Z') });

      expect(result).toEqual({ releasedCount: 0, skippedCount: 0, failedCount: 0 });
      expect(stockByVariant.get(variantId)).toBe(5);
      expect(movements).toHaveLength(0);
      expect(audits).toHaveLength(0);
    });

    it('releases an expired order only once when two runs overlap', async () => {
      const order = makeOrder({ createdAt: new Date('2026-12-18T00:00:00.000Z') });
      const { useCase, itemsByOrder, stockByVariant, movements, audits } = createHarness([order], {
        [variantId]: 6,
      });
      itemsByOrder.set(order.id, [makeItem(variantId, 4)]);

      const now = new Date('2026-12-22T00:00:00.000Z');
      const [r1, r2] = await Promise.all([useCase.execute({ now }), useCase.execute({ now })]);

      expect(r1.releasedCount + r2.releasedCount).toBe(1);
      expect(r1.skippedCount + r2.skippedCount).toBe(1);
      expect(stockByVariant.get(variantId)).toBe(10);
      expect(movements).toHaveLength(1);
      expect(audits).toHaveLength(1);
    });
  });

  describe('error cases', () => {
    it('logs and isolates STOCK_LIMIT_EXCEEDED so other expired orders still release', async () => {
      const blocked = makeOrder({
        id: '01950000-0000-7000-8000-000000000105',
        createdAt: new Date('2026-12-18T00:00:00.000Z'),
      });
      const ok = makeOrder({
        id: '01950000-0000-7000-8000-000000000106',
        createdAt: new Date('2026-12-19T00:00:00.000Z'),
      });
      const { useCase, orderMap, itemsByOrder, stockByVariant, logger } = createHarness(
        [blocked, ok],
        { [variantId]: MAX_STOCK - 3 },
      );
      itemsByOrder.set(blocked.id, [makeItem(variantId, 5)]);
      itemsByOrder.set(ok.id, [makeItem(variantId, 2)]);

      const result = await useCase.execute({ now: new Date('2026-12-22T00:00:00.000Z') });

      expect(result).toEqual({ releasedCount: 1, skippedCount: 0, failedCount: 1 });
      expect(orderMap.get(blocked.id)?.status).toBe('pending');
      expect(orderMap.get(ok.id)?.status).toBe('cancelled');
      expect(stockByVariant.get(variantId)).toBe(MAX_STOCK - 1);
      expect(logger.error).toHaveBeenCalledTimes(1);
    });
  });
});
