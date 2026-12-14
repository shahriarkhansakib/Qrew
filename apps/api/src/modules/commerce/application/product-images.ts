import {
  type ConfirmImageRequest,
  type CreateImageUploadRequest,
  MAX_IMAGE_BYTES,
  MAX_PRODUCT_IMAGES,
  type UpdateImageRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError } from '../../../shared/errors.js';
import { generateId } from '../../../shared/id.js';
import type { ObjectStoragePort } from '../../../shared/object-storage-port.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import {
  contentTypeOfKey,
  imageAlreadyAdded,
  imageNotFound,
  imageRejected,
  imageStorageKey,
  imagesNotConfigured,
  type ProductImageRecord,
  type ProductImageRepositoryPort,
  UPLOAD_URL_TTL_SECONDS,
} from '../domain/product-images.js';
import {
  type ProductRecord,
  type ProductRepositoryPort,
  productNotFound,
  variantNotFound,
} from '../domain/products.js';
import type { OfficeDecision } from './office-modules.js';
import { type ImageView, toImageView } from './product-image-views.js';

export interface ProductImageUseCaseDeps {
  readonly products: ProductRepositoryPort;
  readonly images: ProductImageRepositoryPort;
  readonly storage: ObjectStoragePort | null;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
  readonly logger: { warn(details: object, message: string): void };
}

interface ProductInput {
  readonly decision: OfficeDecision;
  readonly productId: string;
}

function requireStorage({ storage }: ProductImageUseCaseDeps): ObjectStoragePort {
  if (!storage) {
    throw imagesNotConfigured();
  }
  return storage;
}

/** The product, which must be active. Inside a transaction this locks its row. */
async function findActiveProduct(
  deps: ProductImageUseCaseDeps,
  { decision, productId }: ProductInput,
  tx?: TransactionContext,
): Promise<ProductRecord> {
  const product = await deps.products.findProduct(decision.scope, productId, tx);
  if (!product) {
    throw productNotFound();
  }
  if (product.status === 'archived') {
    throw new ConflictError('RECORD_ARCHIVED', 'An archived record cannot be changed');
  }
  return product;
}

/** An image can only point at an active variant of its own product. */
async function assertVariantOf(
  deps: ProductImageUseCaseDeps,
  decision: OfficeDecision,
  product: ProductRecord,
  variantId: string,
  tx?: TransactionContext,
): Promise<void> {
  const variants = await deps.products.listVariants(decision.scope, product.id, tx);
  const variant = variants.find((candidate) => candidate.id === variantId);
  if (!variant) {
    throw variantNotFound();
  }
  if (variant.status === 'archived') {
    throw new ConflictError('RECORD_ARCHIVED', 'An archived record cannot be changed');
  }
}

function assertBelowLimit(images: readonly ProductImageRecord[]): void {
  if (images.length >= MAX_PRODUCT_IMAGES) {
    throw new ConflictError(
      'IMAGE_LIMIT_REACHED',
      `A product can have at most ${MAX_PRODUCT_IMAGES} images`,
    );
  }
}

function recordAudit(
  deps: ProductImageUseCaseDeps,
  decision: OfficeDecision,
  action: 'added' | 'updated' | 'removed' | 'reordered',
  target: { readonly type: 'product' | 'product_image'; readonly id: string },
  metadata: Record<string, unknown>,
  tx: TransactionContext,
): Promise<void> {
  return deps.auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId: decision.scope.tenantId,
      officeId: decision.scope.officeId,
      scopeType: 'office',
      action: `office.commerce.product_image.${action}`,
      targetType: target.type,
      targetId: target.id,
      metadata: { actorMembershipId: decision.actorMembershipId, ...metadata },
    },
    tx,
  );
}

export class RequestImageUploadUseCase {
  constructor(private readonly deps: ProductImageUseCaseDeps) {}

  /** Stores nothing: the image exists once the upload is confirmed. */
  async execute(input: ProductInput & { readonly upload: CreateImageUploadRequest }) {
    const storage = requireStorage(this.deps);
    const { decision, upload } = input;
    const product = await findActiveProduct(this.deps, input);
    if (upload.variantId) {
      await assertVariantOf(this.deps, decision, product, upload.variantId);
    }
    assertBelowLimit(await this.deps.images.listByProducts(decision.scope, [product.id]));

    const storageKey = imageStorageKey(
      decision.scope,
      product.id,
      generateId(),
      upload.contentType,
    );
    const expiresAt = new Date(Date.now() + UPLOAD_URL_TTL_SECONDS * 1000);
    const uploadUrl = await storage.presignPut({
      key: storageKey,
      contentType: upload.contentType,
      bytes: upload.bytes,
      expiresInSeconds: UPLOAD_URL_TTL_SECONDS,
    });
    return { uploadUrl, storageKey, expiresAt };
  }
}

export class ConfirmProductImageUseCase {
  constructor(private readonly deps: ProductImageUseCaseDeps) {}

  async execute(input: ProductInput & { readonly image: ConfirmImageRequest }): Promise<ImageView> {
    const storage = requireStorage(this.deps);
    const { decision, image } = input;
    const found = await findActiveProduct(this.deps, input);
    const contentType = contentTypeOfKey(image.storageKey, decision.scope, found.id);
    if (!contentType) {
      throw imageRejected('IMAGE_KEY_INVALID', 'The storage key was not issued for this product');
    }
    // Ahead of the transaction: no row lock is held during a network call.
    const object = await storage.head(image.storageKey);
    if (!object) {
      throw imageRejected('IMAGE_NOT_UPLOADED', 'Upload the file before confirming it');
    }
    const sizeOk = object.bytes > 0 && object.bytes <= MAX_IMAGE_BYTES;
    if (object.contentType !== contentType || !sizeOk) {
      throw imageRejected('IMAGE_MISMATCH', 'The uploaded file has the wrong type or size');
    }

    return this.deps.unitOfWork.execute(async (tx) => {
      const product = await findActiveProduct(this.deps, input, tx);
      if (image.variantId) {
        await assertVariantOf(this.deps, decision, product, image.variantId, tx);
      }
      const existing = await this.deps.images.listByProducts(decision.scope, [product.id], tx);
      // A retry of a stored confirm says so, even at the image limit.
      if (existing.some((other) => other.storageKey === image.storageKey)) {
        throw imageAlreadyAdded();
      }
      assertBelowLimit(existing);
      const { tenantId, officeId } = decision.scope;
      const created = await this.deps.images.insert(
        {
          tenantId,
          officeId,
          productId: product.id,
          variantId: image.variantId ?? null,
          storageKey: image.storageKey,
          contentType,
          bytes: object.bytes,
          alt: image.alt ?? null,
          position: Math.max(-1, ...existing.map((other) => other.position)) + 1,
        },
        tx,
      );
      await recordAudit(
        this.deps,
        decision,
        'added',
        { type: 'product_image', id: created.id },
        { productId: product.id, variantId: created.variantId },
        tx,
      );
      return toImageView(storage, created);
    });
  }
}

export class ReorderProductImagesUseCase {
  constructor(private readonly deps: ProductImageUseCaseDeps) {}

  async execute(
    input: ProductInput & { readonly imageIds: readonly string[] },
  ): Promise<readonly ImageView[]> {
    const storage = requireStorage(this.deps);
    const { decision, imageIds } = input;

    return this.deps.unitOfWork.execute(async (tx) => {
      const product = await findActiveProduct(this.deps, input, tx);
      const existing = await this.deps.images.listByProducts(decision.scope, [product.id], tx);
      const byId = new Map(existing.map((image) => [image.id, image]));
      if (imageIds.length !== byId.size || !imageIds.every((id) => byId.has(id))) {
        throw imageRejected('IMAGE_ORDER_INVALID', 'List every image of the product exactly once');
      }
      const reordered: ProductImageRecord[] = [];
      for (const [position, id] of imageIds.entries()) {
        reordered.push(await this.deps.images.update(decision.scope, id, { position }, tx));
      }
      await recordAudit(
        this.deps,
        decision,
        'reordered',
        { type: 'product', id: product.id },
        { imageIds },
        tx,
      );
      return reordered.map((image) => toImageView(storage, image));
    });
  }
}

export class UpdateProductImageUseCase {
  constructor(private readonly deps: ProductImageUseCaseDeps) {}

  async execute(
    input: ProductInput & { readonly imageId: string; readonly changes: UpdateImageRequest },
  ): Promise<ImageView> {
    const storage = requireStorage(this.deps);
    const { decision, imageId, changes } = input;

    return this.deps.unitOfWork.execute(async (tx) => {
      const product = await findActiveProduct(this.deps, input, tx);
      const existing = await this.deps.images.listByProducts(decision.scope, [product.id], tx);
      const current = existing.find((image) => image.id === imageId);
      if (!current) {
        throw imageNotFound();
      }
      // Resending the stored variant is not a move, even if that variant is archived by now.
      if (changes.variantId && changes.variantId !== current.variantId) {
        await assertVariantOf(this.deps, decision, product, changes.variantId, tx);
      }
      const updated = await this.deps.images.update(decision.scope, imageId, changes, tx);
      await recordAudit(
        this.deps,
        decision,
        'updated',
        { type: 'product_image', id: imageId },
        { productId: product.id, changed: Object.keys(changes) },
        tx,
      );
      return toImageView(storage, updated);
    });
  }
}

export class DeleteProductImageUseCase {
  constructor(private readonly deps: ProductImageUseCaseDeps) {}

  /**
   * Removes the row, then the object. A failed object removal only leaves an unreferenced file,
   * so it is logged and the request still succeeds.
   */
  async execute(input: ProductInput & { readonly imageId: string }): Promise<void> {
    const storage = requireStorage(this.deps);
    const { decision, imageId } = input;

    const storageKey = await this.deps.unitOfWork.execute(async (tx) => {
      const product = await findActiveProduct(this.deps, input, tx);
      const existing = await this.deps.images.listByProducts(decision.scope, [product.id], tx);
      const image = existing.find((candidate) => candidate.id === imageId);
      if (!image) {
        throw imageNotFound();
      }
      await this.deps.images.delete(decision.scope, imageId, tx);
      await recordAudit(
        this.deps,
        decision,
        'removed',
        { type: 'product_image', id: imageId },
        { productId: product.id },
        tx,
      );
      return image.storageKey;
    });

    try {
      await storage.delete(storageKey);
    } catch (error) {
      this.deps.logger.warn({ storageKey, err: error }, 'product_image_object_delete_failed');
    }
  }
}
