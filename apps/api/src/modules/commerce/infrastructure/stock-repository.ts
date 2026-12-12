import { and, asc, count, desc, eq, getTableColumns, lte, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeRef } from '../domain/commerce.js';
import type {
  NewStockMovement,
  PageQuery,
  StockLedgerPort,
  StockMovementQuery,
  StockMovementRecord,
} from '../domain/stock.js';
import { toVariant, variantScope } from './product-repository.js';
import { products, productVariants, stockMovements } from './schema.js';

/** A movement's columns without its scope, which the caller already has. */
const {
  tenantId: _tenantId,
  officeId: _officeId,
  ...movementColumns
} = getTableColumns(stockMovements);

export class DrizzleStockRepository implements StockLedgerPort {
  constructor(private readonly db: AppDatabase) {}

  async addToStock(
    office: OfficeRef,
    variantId: string,
    delta: number,
    tx: TransactionContext,
  ): Promise<number | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .update(productVariants)
      .set({
        stockOnHand: sql`${productVariants.stockOnHand} + ${delta}`,
        updatedAt: new Date(),
      })
      .where(
        and(
          variantScope(office),
          eq(productVariants.id, variantId),
          sql`${productVariants.stockOnHand} + ${delta} >= 0`,
        ),
      )
      .returning({ stockOnHand: productVariants.stockOnHand });
    return row?.stockOnHand ?? null;
  }

  async insertMovement(
    office: OfficeRef,
    movement: NewStockMovement & { readonly stockAfter: number },
    tx: TransactionContext,
  ): Promise<StockMovementRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(stockMovements)
      .values({ ...movement, tenantId: office.tenantId, officeId: office.officeId })
      .returning(movementColumns);
    if (!row) {
      throw new Error('Failed to insert stock movement');
    }
    return row;
  }

  async listMovements(
    office: OfficeRef,
    { page, pageSize, variantId, productId, reason }: StockMovementQuery,
  ) {
    const where = and(
      eq(stockMovements.tenantId, office.tenantId),
      eq(stockMovements.officeId, office.officeId),
      variantId ? eq(stockMovements.variantId, variantId) : undefined,
      productId ? eq(productVariants.productId, productId) : undefined,
      reason ? eq(stockMovements.reason, reason) : undefined,
    );
    // The composite FK keeps a movement's variant in the same office.
    const sameVariant = eq(productVariants.id, stockMovements.variantId);
    const [items, [total]] = await Promise.all([
      this.db
        .select({
          ...movementColumns,
          productId: productVariants.productId,
          sku: productVariants.sku,
        })
        .from(stockMovements)
        .innerJoin(productVariants, sameVariant)
        .where(where)
        // UUIDv7 ids are made under the variant's row lock, so within one API process they
        // follow the stock changes.
        .orderBy(desc(stockMovements.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db
        .select({ value: count() })
        .from(stockMovements)
        .innerJoin(productVariants, sameVariant)
        .where(where),
    ]);
    return { items, totalItems: total?.value ?? 0 };
  }

  async listLowStock(office: OfficeRef, { page, pageSize }: PageQuery) {
    const where = and(
      variantScope(office),
      eq(productVariants.status, 'active'),
      lte(productVariants.stockOnHand, productVariants.lowStockThreshold),
    );
    const [rows, [total]] = await Promise.all([
      this.db
        .select({ variant: productVariants, productName: products.name })
        .from(productVariants)
        .innerJoin(products, eq(products.id, productVariants.productId))
        .where(where)
        .orderBy(
          asc(sql`${productVariants.stockOnHand} - ${productVariants.lowStockThreshold}`),
          asc(productVariants.id),
        )
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ value: count() }).from(productVariants).where(where),
    ]);
    return {
      items: rows.map(({ variant, productName }) => ({ ...toVariant(variant), productName })),
      totalItems: total?.value ?? 0,
    };
  }
}
