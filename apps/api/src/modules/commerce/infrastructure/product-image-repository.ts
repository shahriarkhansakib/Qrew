import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import { ConflictError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { asOfficeId, asTenantId } from '../../authz/index.js';
import type { OfficeRef } from '../domain/commerce.js';
import type {
  NewProductImage,
  ProductImageChanges,
  ProductImageRecord,
  ProductImageRepositoryPort,
} from '../domain/product-images.js';
import { productImages } from './schema.js';

function toImage(row: typeof productImages.$inferSelect): ProductImageRecord {
  return { ...row, tenantId: asTenantId(row.tenantId), officeId: asOfficeId(row.officeId) };
}

function imageScope({ tenantId, officeId }: OfficeRef) {
  return and(eq(productImages.tenantId, tenantId), eq(productImages.officeId, officeId));
}

export class DrizzleProductImageRepository implements ProductImageRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async listByProducts(
    office: OfficeRef,
    productIds: readonly string[],
    tx?: TransactionContext,
  ): Promise<readonly ProductImageRecord[]> {
    const rows = await resolveDbExecutor(this.db, tx)
      .select()
      .from(productImages)
      .where(
        and(
          imageScope(office),
          inArray(productImages.productId, [...productIds]),
          isNull(productImages.archivedAt),
        ),
      )
      .orderBy(asc(productImages.position), asc(productImages.id));
    return rows.map(toImage);
  }

  async insert(input: NewProductImage, tx: TransactionContext): Promise<ProductImageRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(productImages)
      .values(input)
      .onConflictDoNothing({ target: productImages.storageKey })
      .returning();
    if (!row) {
      throw new ConflictError('IMAGE_ALREADY_ADDED', 'This upload has already been confirmed');
    }
    return toImage(row);
  }

  async update(
    office: OfficeRef,
    id: string,
    changes: ProductImageChanges,
    tx: TransactionContext,
  ): Promise<ProductImageRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .update(productImages)
      .set({ ...changes, updatedAt: new Date() })
      .where(and(imageScope(office), eq(productImages.id, id)))
      .returning();
    if (!row) {
      throw new Error('Failed to update product image');
    }
    return toImage(row);
  }

  async delete(office: OfficeRef, id: string, tx: TransactionContext): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .delete(productImages)
      .where(and(imageScope(office), eq(productImages.id, id)));
  }

  async archiveByProduct(
    office: OfficeRef,
    productId: string,
    archivedAt: Date,
    tx: TransactionContext,
  ): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .update(productImages)
      .set({ archivedAt, updatedAt: new Date() })
      .where(
        and(
          imageScope(office),
          eq(productImages.productId, productId),
          isNull(productImages.archivedAt),
        ),
      );
  }
}
