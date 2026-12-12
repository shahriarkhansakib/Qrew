import { and, asc, count, desc, eq, exists, ilike, or, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import { ConflictError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { asOfficeId, asTenantId } from '../../authz/index.js';
import type { OfficeRef } from '../domain/commerce.js';
import type {
  NewProduct,
  NewVariant,
  ProductChanges,
  ProductPageQuery,
  ProductRecord,
  ProductRepositoryPort,
  VariantChanges,
  VariantRecord,
} from '../domain/products.js';
import type { NewStockMovement, StockLedgerPort } from '../domain/stock.js';
import { products, productVariants, stockMovements } from './schema.js';

function toProduct(row: typeof products.$inferSelect): ProductRecord {
  return { ...row, tenantId: asTenantId(row.tenantId), officeId: asOfficeId(row.officeId) };
}

function toVariant(row: typeof productVariants.$inferSelect): VariantRecord {
  return { ...row, tenantId: asTenantId(row.tenantId), officeId: asOfficeId(row.officeId) };
}

function productScope({ tenantId, officeId }: OfficeRef) {
  return and(eq(products.tenantId, tenantId), eq(products.officeId, officeId));
}

function variantScope({ tenantId, officeId }: OfficeRef) {
  return and(eq(productVariants.tenantId, tenantId), eq(productVariants.officeId, officeId));
}

/** Turns a unique index violation on variants into its `409`; anything else is rethrown. */
function asVariantConflict(error: unknown): unknown {
  const { cause } = (error ?? {}) as { cause?: { code?: unknown; constraint?: unknown } };
  if (cause?.code !== '23505') {
    return error;
  }
  if (cause.constraint === 'product_variants_active_sku_uq') {
    const message = 'An active variant of this office already uses that SKU';
    return new ConflictError('SKU_TAKEN', message, [{ field: 'sku', message }]);
  }
  if (cause.constraint === 'product_variants_active_options_uq') {
    const message = 'The product already has an active variant with these options';
    return new ConflictError('VARIANT_OPTIONS_TAKEN', message, [{ field: 'options', message }]);
  }
  return error;
}

export class DrizzleProductRepository implements ProductRepositoryPort, StockLedgerPort {
  constructor(private readonly db: AppDatabase) {}

  async listProducts(office: OfficeRef, { page, pageSize, status, search }: ProductPageQuery) {
    // `%`, `_` and `\` in the search text are literals, not wildcards.
    const pattern = search ? `%${search.replace(/[\\%_]/g, '\\$&')}%` : undefined;
    const where = and(
      productScope(office),
      eq(products.status, status),
      pattern
        ? or(
            ilike(products.name, pattern),
            exists(
              this.db
                .select({ one: sql`1` })
                .from(productVariants)
                .where(
                  and(
                    eq(productVariants.productId, products.id),
                    // An archived product has only archived variants.
                    eq(productVariants.status, status),
                    ilike(productVariants.sku, pattern),
                  ),
                ),
            ),
          )
        : undefined,
    );
    const [rows, [total]] = await Promise.all([
      this.db
        .select()
        .from(products)
        .where(where)
        .orderBy(desc(products.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ value: count() }).from(products).where(where),
    ]);
    return { items: rows.map(toProduct), totalItems: total?.value ?? 0 };
  }

  async findProduct(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<ProductRecord | null> {
    const query = resolveDbExecutor(this.db, tx)
      .select()
      .from(products)
      .where(and(productScope(office), eq(products.id, id)));
    const [row] = tx ? await query.for('update') : await query;
    return row ? toProduct(row) : null;
  }

  async findVariant(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<VariantRecord | null> {
    const query = resolveDbExecutor(this.db, tx)
      .select()
      .from(productVariants)
      .where(and(variantScope(office), eq(productVariants.id, id)));
    const [row] = tx ? await query.for('update') : await query;
    return row ? toVariant(row) : null;
  }

  async listVariants(
    office: OfficeRef,
    productId: string,
    tx?: TransactionContext,
  ): Promise<readonly VariantRecord[]> {
    const rows = await resolveDbExecutor(this.db, tx)
      .select()
      .from(productVariants)
      .where(and(variantScope(office), eq(productVariants.productId, productId)))
      .orderBy(asc(productVariants.id));
    return rows.map(toVariant);
  }

  async insertProduct(input: NewProduct, tx: TransactionContext): Promise<ProductRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(products)
      .values({ ...input, optionNames: [...input.optionNames] })
      .returning();
    if (!row) {
      throw new Error('Failed to insert product');
    }
    return toProduct(row);
  }

  async insertVariant(input: NewVariant, tx: TransactionContext): Promise<VariantRecord> {
    try {
      const [row] = await resolveDbExecutor(this.db, tx)
        .insert(productVariants)
        .values(input)
        .returning();
      if (!row) {
        throw new Error('Failed to insert variant');
      }
      return toVariant(row);
    } catch (error) {
      throw asVariantConflict(error);
    }
  }

  async updateProduct(
    office: OfficeRef,
    id: string,
    changes: ProductChanges,
    tx: TransactionContext,
  ): Promise<ProductRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .update(products)
      .set({ ...changes, updatedAt: new Date() })
      .where(and(productScope(office), eq(products.id, id)))
      .returning();
    if (!row) {
      throw new Error('Failed to update product');
    }
    return toProduct(row);
  }

  async updateVariant(
    office: OfficeRef,
    id: string,
    changes: VariantChanges,
    tx: TransactionContext,
  ): Promise<VariantRecord> {
    try {
      const [row] = await resolveDbExecutor(this.db, tx)
        .update(productVariants)
        .set({ ...changes, updatedAt: new Date() })
        .where(and(variantScope(office), eq(productVariants.id, id)))
        .returning();
      if (!row) {
        throw new Error('Failed to update variant');
      }
      return toVariant(row);
    } catch (error) {
      throw asVariantConflict(error);
    }
  }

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
  ): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .insert(stockMovements)
      .values({ ...movement, tenantId: office.tenantId, officeId: office.officeId });
  }
}
