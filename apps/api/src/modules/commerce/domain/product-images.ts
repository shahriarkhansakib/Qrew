import type { ImageContentType } from '@qrew/contracts';
import { AppError, ConflictError, NotFoundError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeRef } from './commerce.js';

export interface ProductImageRecord extends OfficeRef {
  readonly id: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly storageKey: string;
  readonly contentType: ImageContentType;
  readonly bytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly alt: string | null;
  readonly position: number;
  readonly archivedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type NewProductImage = OfficeRef &
  Pick<
    ProductImageRecord,
    'productId' | 'variantId' | 'storageKey' | 'contentType' | 'bytes' | 'alt' | 'position'
  >;

export interface ProductImageChanges {
  readonly alt?: string | null;
  readonly variantId?: string | null;
  readonly position?: number;
}

/** Every method is scoped to one office. Archived images are invisible to all but the archive. */
export interface ProductImageRepositoryPort {
  /** Ordered by `position`, then age. */
  listByProducts(
    office: OfficeRef,
    productIds: readonly string[],
    tx?: TransactionContext,
  ): Promise<readonly ProductImageRecord[]>;
  /** Throws `409 IMAGE_ALREADY_ADDED` when the storage key has a row. */
  insert(input: NewProductImage, tx: TransactionContext): Promise<ProductImageRecord>;
  update(
    office: OfficeRef,
    id: string,
    changes: ProductImageChanges,
    tx: TransactionContext,
  ): Promise<ProductImageRecord>;
  delete(office: OfficeRef, id: string, tx: TransactionContext): Promise<void>;
  archiveByProduct(
    office: OfficeRef,
    productId: string,
    archivedAt: Date,
    tx: TransactionContext,
  ): Promise<void>;
}

/** How long an upload URL works. */
export const UPLOAD_URL_TTL_SECONDS = 5 * 60;

const EXTENSIONS: Record<ImageContentType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const FILE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(\w+)$/;

function productPrefix({ tenantId, officeId }: OfficeRef, productId: string): string {
  return `tenants/${tenantId}/offices/${officeId}/products/${productId}/`;
}

export function imageStorageKey(
  office: OfficeRef,
  productId: string,
  imageId: string,
  contentType: ImageContentType,
): string {
  return `${productPrefix(office, productId)}${imageId}.${EXTENSIONS[contentType]}`;
}

/**
 * The content type a key was issued for, or `null` for a key this API would not issue for this
 * product, so a client cannot attach another office's object.
 */
export function contentTypeOfKey(
  key: string,
  office: OfficeRef,
  productId: string,
): ImageContentType | null {
  const prefix = productPrefix(office, productId);
  if (!key.startsWith(prefix)) return null;
  const extension = FILE_NAME.exec(key.slice(prefix.length))?.[1];
  const match = Object.entries(EXTENSIONS).find(([, value]) => value === extension);
  return (match?.[0] as ImageContentType | undefined) ?? null;
}

export function imageAlreadyAdded(): ConflictError {
  return new ConflictError('IMAGE_ALREADY_ADDED', 'This upload has already been confirmed');
}

export function imageNotFound(): NotFoundError {
  return new NotFoundError('IMAGE_NOT_FOUND', 'Image not found on this product');
}

export function imageRejected(
  code: 'IMAGE_KEY_INVALID' | 'IMAGE_NOT_UPLOADED' | 'IMAGE_MISMATCH' | 'IMAGE_ORDER_INVALID',
  message: string,
): AppError {
  return new AppError({ code, message, statusCode: 422 });
}

export function imagesNotConfigured(): AppError {
  return new AppError({
    code: 'IMAGES_NOT_CONFIGURED',
    message: 'Image storage is not configured',
    statusCode: 503,
    exposeMessage: true,
  });
}
