import type { ObjectStoragePort } from '../../../shared/object-storage-port.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeRef } from '../domain/commerce.js';
import type { ProductImageRecord, ProductImageRepositoryPort } from '../domain/product-images.js';

/** An image as readers see it. */
export interface ImageView {
  readonly id: string;
  readonly url: string;
  readonly variantId: string | null;
  readonly alt: string | null;
  readonly position: number;
}

interface ImageReadDeps {
  readonly images: ProductImageRepositoryPort;
  readonly storage: ObjectStoragePort | null;
}

export function toImageView(storage: ObjectStoragePort, record: ProductImageRecord): ImageView {
  const { id, storageKey, variantId, alt, position } = record;
  return { id, url: storage.publicUrl(storageKey), variantId, alt, position };
}

/** Each product's images in order. Empty without object storage, which has no URLs to give. */
export async function imagesByProduct(
  { images, storage }: ImageReadDeps,
  office: OfficeRef,
  productIds: readonly string[],
  tx?: TransactionContext,
): Promise<ReadonlyMap<string, readonly ImageView[]>> {
  const views = new Map<string, ImageView[]>();
  if (!storage || productIds.length === 0) {
    return views;
  }
  for (const record of await images.listByProducts(office, productIds, tx)) {
    const list = views.get(record.productId) ?? [];
    list.push(toImageView(storage, record));
    views.set(record.productId, list);
  }
  return views;
}

export async function productImageViews(
  deps: ImageReadDeps,
  office: OfficeRef,
  productId: string,
  tx?: TransactionContext,
): Promise<readonly ImageView[]> {
  const views = await imagesByProduct(deps, office, [productId], tx);
  return [...views.values()].flat();
}
