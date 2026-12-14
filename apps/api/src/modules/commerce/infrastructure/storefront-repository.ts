import { and, asc, desc, eq, ilike, inArray, lt, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { asOfficeId, asTenantId } from '../../authz/index.js';
import type { OfficeRef } from '../domain/commerce.js';
import type {
  CataloguePageQuery,
  CatalogueProduct,
  NewStorefrontChannel,
  StorefrontCataloguePort,
  StorefrontChannelChanges,
  StorefrontChannelRecord,
  StorefrontChannelRepositoryPort,
} from '../domain/storefront.js';
import { containing } from './customer-repository.js';
import { variantScope } from './product-repository.js';
import { products, productVariants, storefrontChannels } from './schema.js';

function toChannel(row: typeof storefrontChannels.$inferSelect): StorefrontChannelRecord {
  return { ...row, tenantId: asTenantId(row.tenantId), officeId: asOfficeId(row.officeId) };
}

export class DrizzleStorefrontChannelRepository implements StorefrontChannelRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async findByKey(publishableKey: string): Promise<StorefrontChannelRecord | null> {
    const [row] = await this.db
      .select()
      .from(storefrontChannels)
      .where(eq(storefrontChannels.publishableKey, publishableKey));
    return row ? toChannel(row) : null;
  }

  async isOriginAllowed(origin: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: storefrontChannels.id })
      .from(storefrontChannels)
      .where(
        and(
          eq(storefrontChannels.status, 'active'),
          sql`${origin} = ANY(${storefrontChannels.allowedOrigins})`,
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async listChannels(): Promise<readonly StorefrontChannelRecord[]> {
    const rows = await this.db
      .select()
      .from(storefrontChannels)
      .orderBy(asc(storefrontChannels.id));
    return rows.map(toChannel);
  }

  async findById(id: string, tx: TransactionContext): Promise<StorefrontChannelRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select()
      .from(storefrontChannels)
      .where(eq(storefrontChannels.id, id))
      .for('update');
    return row ? toChannel(row) : null;
  }

  async insert(
    input: NewStorefrontChannel,
    tx: TransactionContext,
  ): Promise<StorefrontChannelRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(storefrontChannels)
      .values({ ...input, allowedOrigins: [...input.allowedOrigins] })
      .returning();
    if (!row) {
      throw new Error('Failed to insert storefront channel');
    }
    return toChannel(row);
  }

  async update(
    id: string,
    changes: StorefrontChannelChanges,
    tx: TransactionContext,
  ): Promise<StorefrontChannelRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .update(storefrontChannels)
      .set({
        ...changes,
        allowedOrigins: changes.allowedOrigins ? [...changes.allowedOrigins] : undefined,
        updatedAt: new Date(),
      })
      .where(eq(storefrontChannels.id, id))
      .returning();
    if (!row) {
      throw new Error('Failed to update storefront channel');
    }
    return toChannel(row);
  }
}

function activeProducts({ tenantId, officeId }: OfficeRef) {
  return and(
    eq(products.tenantId, tenantId),
    eq(products.officeId, officeId),
    eq(products.status, 'active'),
  );
}

/** Selects only what the catalogue may show, plus stock for `available`. */
export class DrizzleStorefrontCatalogue implements StorefrontCataloguePort {
  constructor(private readonly db: AppDatabase) {}

  listProducts(office: OfficeRef, { category, search, after, limit }: CataloguePageQuery) {
    return this.read(
      office,
      and(
        category ? sql`${products.fields} ->> 'category' = ${category}` : undefined,
        search ? ilike(products.name, containing(search)) : undefined,
        after ? lt(products.id, after) : undefined,
      ),
      limit,
    );
  }

  async findProduct(office: OfficeRef, id: string): Promise<CatalogueProduct | null> {
    const [product] = await this.read(office, eq(products.id, id), 1);
    return product ?? null;
  }

  private async read(
    office: OfficeRef,
    filter: ReturnType<typeof and>,
    limit: number,
  ): Promise<CatalogueProduct[]> {
    const found = await this.db
      .select({
        id: products.id,
        name: products.name,
        optionNames: products.optionNames,
        fields: products.fields,
      })
      .from(products)
      .where(and(activeProducts(office), filter))
      .orderBy(desc(products.id))
      .limit(limit);
    if (found.length === 0) {
      return [];
    }
    const variants = await this.db
      .select({
        id: productVariants.id,
        productId: productVariants.productId,
        options: productVariants.options,
        priceMinor: productVariants.priceMinor,
        stockOnHand: productVariants.stockOnHand,
      })
      .from(productVariants)
      .where(
        and(
          variantScope(office),
          eq(productVariants.status, 'active'),
          inArray(
            productVariants.productId,
            found.map((product) => product.id),
          ),
        ),
      )
      .orderBy(asc(productVariants.id));
    return found.map((product) => ({
      ...product,
      variants: variants.filter((variant) => variant.productId === product.id),
    }));
  }
}
