import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lt,
  lte,
  ne,
  or,
  sql,
  sum,
} from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { asOfficeId, asTenantId } from '../../authz/index.js';
import type { OfficeRef } from '../domain/commerce.js';
import type {
  NewOrder,
  NewOrderItem,
  OrderChanges,
  OrderPageQuery,
  OrderRecord,
  OrderRepositoryPort,
  SaleVariant,
  StoredResponse,
} from '../domain/orders.js';
import { containing, phoneText } from './customer-repository.js';
import { toVariant, variantScope } from './product-repository.js';
import {
  idempotencyKeys,
  orderCounters,
  orderItems,
  orders,
  products,
  productVariants,
} from './schema.js';

const FIRST_ORDER_NUMBER = 1001;

function toOrder(row: typeof orders.$inferSelect): OrderRecord {
  return { ...row, tenantId: asTenantId(row.tenantId), officeId: asOfficeId(row.officeId) };
}

/** An item's columns without its scope, which the caller already has. */
function toItem(row: typeof orderItems.$inferSelect) {
  const { tenantId: _tenantId, officeId: _officeId, orderId: _orderId, ...item } = row;
  return item;
}

function orderScope({ tenantId, officeId }: OfficeRef) {
  return and(eq(orders.tenantId, tenantId), eq(orders.officeId, officeId));
}

function keyScope({ tenantId, officeId }: OfficeRef, key: string) {
  return and(
    eq(idempotencyKeys.tenantId, tenantId),
    eq(idempotencyKeys.officeId, officeId),
    eq(idempotencyKeys.key, key),
  );
}

function matching(search: string) {
  const number = /^#?([0-9]{1,9})$/.exec(search)?.[1];
  return or(
    number ? eq(orders.number, Number(number)) : undefined,
    ilike(orders.displayNumber, containing(search)),
    ilike(orders.customerName, containing(search)),
    ilike(orders.customerPhone, containing(phoneText(search))),
  );
}

export class DrizzleOrderRepository implements OrderRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async claimIdempotencyKey(
    office: OfficeRef,
    key: string,
    requestHash: string,
    tx: TransactionContext,
  ): Promise<StoredResponse | null> {
    const executor = resolveDbExecutor(this.db, tx);
    // A concurrent insert of the same key waits here until the other transaction ends.
    const claimed = await executor
      .insert(idempotencyKeys)
      .values({ tenantId: office.tenantId, officeId: office.officeId, key, requestHash })
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });
    if (claimed.length > 0) {
      return null;
    }
    const [row] = await executor.select().from(idempotencyKeys).where(keyScope(office, key));
    if (!row || row.responseStatus === null) {
      throw new Error('Idempotency key has no stored response');
    }
    return { requestHash: row.requestHash, responseBody: row.responseBody };
  }

  async findStoredResponse(office: OfficeRef, key: string): Promise<StoredResponse | null> {
    const [row] = await this.db.select().from(idempotencyKeys).where(keyScope(office, key));
    return row && row.responseStatus !== null
      ? { requestHash: row.requestHash, responseBody: row.responseBody }
      : null;
  }

  async saveResponse(
    office: OfficeRef,
    key: string,
    status: number,
    body: unknown,
    tx: TransactionContext,
  ): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .update(idempotencyKeys)
      .set({ responseStatus: status, responseBody: body })
      .where(keyScope(office, key));
  }

  async lockVariants(
    office: OfficeRef,
    variantIds: readonly string[],
    tx: TransactionContext,
  ): Promise<readonly SaleVariant[]> {
    const rows = await resolveDbExecutor(this.db, tx)
      .select({
        variant: productVariants,
        productName: products.name,
        productFields: products.fields,
      })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(variantScope(office), inArray(productVariants.id, [...variantIds])))
      .orderBy(asc(productVariants.id))
      // Only the variant: a product archive locks its product first, then its variants.
      .for('update', { of: productVariants });
    return rows.map(({ variant, productName, productFields }) => ({
      ...toVariant(variant),
      productName,
      productFields,
    }));
  }

  async takeOrderNumber(office: OfficeRef, tx: TransactionContext): Promise<number> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(orderCounters)
      .values({
        tenantId: office.tenantId,
        officeId: office.officeId,
        lastNumber: FIRST_ORDER_NUMBER,
      })
      .onConflictDoUpdate({
        target: orderCounters.officeId,
        set: { lastNumber: sql`${orderCounters.lastNumber} + 1` },
      })
      .returning({ lastNumber: orderCounters.lastNumber });
    if (!row) {
      throw new Error('Failed to take an order number');
    }
    return row.lastNumber;
  }

  async isDisplayNumberUsed(
    office: OfficeRef,
    number: string,
    tx: TransactionContext,
  ): Promise<boolean> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, office.tenantId),
          eq(orders.officeId, office.officeId),
          eq(orders.displayNumber, number),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async insertOrder(order: NewOrder, items: readonly NewOrderItem[], tx: TransactionContext) {
    const executor = resolveDbExecutor(this.db, tx);
    const [row] = await executor.insert(orders).values(order).returning();
    if (!row) {
      throw new Error('Failed to insert order');
    }
    const { tenantId, officeId, id: orderId } = row;
    const inserted = await executor
      .insert(orderItems)
      .values(items.map((item) => ({ ...item, tenantId, officeId, orderId })))
      .returning();
    return { order: toOrder(row), items: inserted.map(toItem) };
  }

  async findOrder(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<OrderRecord | null> {
    const query = resolveDbExecutor(this.db, tx)
      .select()
      .from(orders)
      .where(and(orderScope(office), eq(orders.id, id)));
    const [row] = tx ? await query.for('update') : await query;
    return row ? toOrder(row) : null;
  }

  async listItems(office: OfficeRef, orderId: string, tx?: TransactionContext) {
    const rows = await resolveDbExecutor(this.db, tx)
      .select()
      .from(orderItems)
      .where(
        and(
          eq(orderItems.tenantId, office.tenantId),
          eq(orderItems.officeId, office.officeId),
          eq(orderItems.orderId, orderId),
        ),
      )
      .orderBy(asc(orderItems.id));
    return rows.map(toItem);
  }

  async updateOrder(
    office: OfficeRef,
    id: string,
    changes: OrderChanges,
    tx: TransactionContext,
  ): Promise<OrderRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .update(orders)
      .set({ ...changes, updatedAt: new Date() })
      .where(and(orderScope(office), eq(orders.id, id)))
      .returning();
    if (!row) {
      throw new Error('Failed to update order');
    }
    return toOrder(row);
  }

  async listOrders(
    office: OfficeRef,
    { page, pageSize, status, customerId, from, to, search }: OrderPageQuery,
  ) {
    const where = and(
      orderScope(office),
      status ? eq(orders.status, status) : undefined,
      customerId ? eq(orders.customerId, customerId) : undefined,
      from ? gte(orders.createdAt, new Date(from)) : undefined,
      // Stored times have microseconds, so take in the whole millisecond of `to`.
      to ? lt(orders.createdAt, new Date(new Date(to).getTime() + 1)) : undefined,
      search ? matching(search) : undefined,
    );
    const [rows, [total]] = await Promise.all([
      this.db
        .select()
        .from(orders)
        .where(where)
        .orderBy(desc(orders.number))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ value: count() }).from(orders).where(where),
    ]);
    return { items: rows.map(toOrder), totalItems: total?.value ?? 0 };
  }

  async customerTotals(office: OfficeRef, customerId: string, tx?: TransactionContext) {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ orderCount: count(), total: sum(orders.totalMinor) })
      .from(orders)
      .where(
        and(orderScope(office), eq(orders.customerId, customerId), ne(orders.status, 'cancelled')),
      );
    return { orderCount: row?.orderCount ?? 0, totalSpentMinor: Number(row?.total ?? 0) };
  }

  async findExpiredStorefrontOrderRefs(
    cutoff: Date,
    limit: number,
  ): Promise<readonly (OfficeRef & { readonly id: string })[]> {
    const rows = await this.db
      .select({
        tenantId: orders.tenantId,
        officeId: orders.officeId,
        id: orders.id,
      })
      .from(orders)
      .where(
        and(eq(orders.source, 'web'), eq(orders.status, 'pending'), lte(orders.createdAt, cutoff)),
      )
      .orderBy(asc(orders.createdAt), asc(orders.id))
      .limit(limit);
    return rows.map((row) => ({
      tenantId: asTenantId(row.tenantId),
      officeId: asOfficeId(row.officeId),
      id: row.id,
    }));
  }

  async lockPendingStorefrontOrder(
    office: OfficeRef,
    id: string,
    cutoff: Date,
    tx: TransactionContext,
  ): Promise<OrderRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select()
      .from(orders)
      .where(
        and(
          orderScope(office),
          eq(orders.id, id),
          eq(orders.source, 'web'),
          eq(orders.status, 'pending'),
          lte(orders.createdAt, cutoff),
        ),
      )
      .for('update', { skipLocked: true });
    return row ? toOrder(row) : null;
  }
}
