import {
  type CreateProductRequest,
  type CreateVariantRequest,
  parseModuleConfig,
  type UpdateProductRequest,
  type UpdateVariantRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, type ErrorDetail, ForbiddenError } from '../../../shared/errors.js';
import type { ObjectStoragePort } from '../../../shared/object-storage-port.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { OfficeModuleConfigReaderPort } from '../../tenancy/index.js';
import type { FieldDefinitionRepositoryPort } from '../domain/commerce.js';
import type { CustomFieldValues } from '../domain/custom-fields.js';
import type { ProductImageRepositoryPort } from '../domain/product-images.js';
import {
  checkVariantOptions,
  type ProductPageQuery,
  type ProductRecord,
  type ProductRepositoryPort,
  productNotFound,
  type VariantRecord,
  variantNotFound,
} from '../domain/products.js';
import { assertValid, customValues } from './custom-values.js';
import type { OfficeDecision } from './office-modules.js';
import { type ImageView, imagesByProduct, productImageViews } from './product-image-views.js';
import type { StockService } from './stock-service.js';

export interface ProductDetail {
  readonly product: ProductRecord;
  readonly variants: readonly VariantRecord[];
  readonly images: readonly ImageView[];
}

export interface ProductUseCaseDeps {
  readonly products: ProductRepositoryPort;
  readonly fieldDefinitions: FieldDefinitionRepositoryPort;
  readonly moduleConfig: OfficeModuleConfigReaderPort;
  readonly stock: StockService;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
  readonly images: ProductImageRepositoryPort;
  /** `null` when object storage is not configured. */
  readonly storage: ObjectStoragePort | null;
}

function assertActive(record: ProductRecord | VariantRecord): void {
  if (record.status === 'archived') {
    throw new ConflictError('RECORD_ARCHIVED', 'An archived record cannot be changed');
  }
}

function recordAudit(
  auditLog: AuditLogPort,
  decision: OfficeDecision,
  target: 'product' | 'variant',
  action: 'created' | 'updated' | 'archived',
  targetId: string,
  metadata: Record<string, unknown>,
  tx: TransactionContext,
): Promise<void> {
  return auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId: decision.scope.tenantId,
      officeId: decision.scope.officeId,
      scopeType: 'office',
      action: `office.commerce.${target}.${action}`,
      targetType: target === 'product' ? 'product' : 'product_variant',
      targetId,
      metadata: { actorMembershipId: decision.actorMembershipId, ...metadata },
    },
    tx,
  );
}

/** Inserts the variant and, when it starts with stock, its `opening` movement. */
async function insertVariantWithStock(
  deps: ProductUseCaseDeps,
  decision: OfficeDecision,
  productId: string,
  variant: CreateVariantRequest,
  lowStockThreshold: number,
  fields: CustomFieldValues,
  tx: TransactionContext,
): Promise<VariantRecord> {
  const { tenantId, officeId } = decision.scope;
  const { initialStock, lowStockThreshold: _ignored, ...values } = variant;
  const created = await deps.products.insertVariant(
    { ...values, lowStockThreshold, fields, tenantId, officeId, productId },
    tx,
  );
  if (initialStock === 0) {
    return created;
  }
  await deps.stock.apply(tx, decision.scope, {
    variantId: created.id,
    delta: initialStock,
    reason: 'opening',
    performedBy: decision.actorMembershipId,
  });
  // Read back: the stock change also moved `updatedAt`.
  return (await deps.products.findVariant(decision.scope, created.id, tx)) ?? created;
}

/** Names the row of a create request that clashed: `variants.2.sku`, not just `sku`. */
function atVariant(error: unknown, index: number, sku: string): unknown {
  const conflict =
    error instanceof ConflictError
      ? {
          SKU_TAKEN: ['sku', `An active variant of this office already uses the SKU ${sku}`],
          VARIANT_OPTIONS_TAKEN: ['options', `SKU ${sku} repeats the options of another variant`],
        }[error.code]
      : undefined;
  if (!(error instanceof ConflictError) || !conflict) {
    return error;
  }
  const [key, message = error.message] = conflict;
  return new ConflictError(error.code, message, [{ field: `variants.${index}.${key}`, message }]);
}

/** Locks the product, so writes to it and to its variants happen one at a time. */
async function lockProduct(
  deps: ProductUseCaseDeps,
  decision: OfficeDecision,
  productId: string,
  tx: TransactionContext,
): Promise<ProductRecord> {
  const product = await deps.products.findProduct(decision.scope, productId, tx);
  if (!product) {
    throw productNotFound();
  }
  return product;
}

/**
 * The product a variant belongs to, which never changes. Call it before opening the
 * transaction: a read without `tx` inside one would take a second pool connection.
 */
async function findProductId(
  deps: ProductUseCaseDeps,
  decision: OfficeDecision,
  variantId: string,
): Promise<string> {
  const variant = await deps.products.findVariant(decision.scope, variantId);
  if (!variant) {
    throw variantNotFound();
  }
  return variant.productId;
}

/** Locks the owning product first, then the variant. */
async function lockVariant(
  deps: ProductUseCaseDeps,
  decision: OfficeDecision,
  { productId, variantId }: { readonly productId: string; readonly variantId: string },
  tx: TransactionContext,
): Promise<{ readonly product: ProductRecord; readonly variant: VariantRecord }> {
  const product = await lockProduct(deps, decision, productId, tx);
  const variant = await deps.products.findVariant(decision.scope, variantId, tx);
  if (!variant) {
    throw variantNotFound();
  }
  return { product, variant };
}

export class ListProductsUseCase {
  constructor(private readonly deps: ProductUseCaseDeps) {}

  async execute(input: { readonly decision: OfficeDecision; readonly query: ProductPageQuery }) {
    const { scope } = input.decision;
    const { items, totalItems } = await this.deps.products.listProducts(scope, input.query);
    const ids = items.map((product) => product.id);
    const images = await imagesByProduct(this.deps, scope, ids);
    return {
      items: items.map((product) => ({ product, images: images.get(product.id) ?? [] })),
      totalItems,
    };
  }
}

export class GetProductUseCase {
  constructor(private readonly deps: ProductUseCaseDeps) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly productId: string;
  }): Promise<ProductDetail> {
    const { scope } = input.decision;
    const product = await this.deps.products.findProduct(scope, input.productId);
    if (!product) {
      throw productNotFound();
    }
    return {
      product,
      variants: await this.deps.products.listVariants(scope, product.id),
      images: await productImageViews(this.deps, scope, product.id),
    };
  }
}

export class CreateProductUseCase {
  constructor(private readonly deps: ProductUseCaseDeps) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly product: CreateProductRequest;
  }): Promise<ProductDetail> {
    const { decision, product } = input;
    const { tenantId, officeId } = decision.scope;
    const definitions = await this.deps.fieldDefinitions.listActive(decision.scope);
    const details: ErrorDetail[] = [];
    const productFields = customValues('product', product.fields, definitions, details);
    const variants = product.variants.map((variant, index) => {
      const fieldPrefix = `variants.${index}.`;
      details.push(...checkVariantOptions(product.optionNames, variant.options, fieldPrefix));
      return {
        variant,
        fields: customValues('variant', variant.fields, definitions, details, { fieldPrefix }),
      };
    });
    assertValid(details);

    return this.deps.unitOfWork.execute(async (tx) => {
      const created = await this.deps.products.insertProduct(
        {
          tenantId,
          officeId,
          name: product.name,
          optionNames: product.optionNames,
          fields: productFields,
        },
        tx,
      );
      let defaultLowStockThreshold = 0;
      if (variants.some(({ variant }) => variant.lowStockThreshold === undefined)) {
        const inventoryEntry = await this.deps.moduleConfig.findModuleConfig(
          decision.scope,
          'inventory',
          tx,
        );
        const inventoryConfig = parseModuleConfig('inventory', inventoryEntry?.config ?? {});
        defaultLowStockThreshold = inventoryConfig.defaultLowStockThreshold ?? 0;
      }

      const createdVariants: VariantRecord[] = [];
      for (const [index, { variant, fields }] of variants.entries()) {
        try {
          createdVariants.push(
            await insertVariantWithStock(
              this.deps,
              decision,
              created.id,
              variant,
              variant.lowStockThreshold ?? defaultLowStockThreshold,
              fields,
              tx,
            ),
          );
        } catch (error) {
          throw atVariant(error, index, variant.sku);
        }
      }
      await recordAudit(
        this.deps.auditLog,
        decision,
        'product',
        'created',
        created.id,
        {
          name: created.name,
          variants: createdVariants.map(({ id, sku, priceMinor, stockOnHand }) => ({
            id,
            sku,
            priceMinor,
            openingStock: stockOnHand,
          })),
        },
        tx,
      );
      return { product: created, variants: createdVariants, images: [] };
    });
  }
}

export class UpdateProductUseCase {
  constructor(private readonly deps: ProductUseCaseDeps) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly productId: string;
    readonly changes: UpdateProductRequest;
  }): Promise<ProductDetail> {
    const { decision, productId, changes } = input;
    const definitions = await this.deps.fieldDefinitions.listActive(decision.scope, 'product');

    return this.deps.unitOfWork.execute(async (tx) => {
      const existing = await lockProduct(this.deps, decision, productId, tx);
      assertActive(existing);
      const details: ErrorDetail[] = [];
      const fields =
        changes.fields &&
        customValues('product', changes.fields, definitions, details, { stored: existing.fields });
      assertValid(details);

      const product = await this.deps.products.updateProduct(
        decision.scope,
        productId,
        { name: changes.name, fields },
        tx,
      );
      await recordAudit(
        this.deps.auditLog,
        decision,
        'product',
        'updated',
        productId,
        { changed: Object.keys(changes) },
        tx,
      );
      return {
        product,
        variants: await this.deps.products.listVariants(decision.scope, productId, tx),
        images: await productImageViews(this.deps, decision.scope, productId, tx),
      };
    });
  }
}

export class ArchiveProductUseCase {
  constructor(private readonly deps: ProductUseCaseDeps) {}

  /** Idempotent. Archives the product's variants with it, which frees their SKUs. */
  async execute(input: {
    readonly decision: OfficeDecision;
    readonly productId: string;
  }): Promise<ProductDetail> {
    const { decision, productId } = input;
    const { products } = this.deps;

    return this.deps.unitOfWork.execute(async (tx) => {
      const existing = await lockProduct(this.deps, decision, productId, tx);
      const variants = await products.listVariants(decision.scope, productId, tx);
      if (existing.status === 'archived') {
        return { product: existing, variants, images: [] };
      }

      const archive = { status: 'archived', archivedAt: new Date() } as const;
      const active = variants.filter((variant) => variant.status === 'active');
      for (const variant of active) {
        await products.updateVariant(decision.scope, variant.id, archive, tx);
      }
      const product = await products.updateProduct(decision.scope, productId, archive, tx);
      await this.deps.images.archiveByProduct(decision.scope, productId, archive.archivedAt, tx);
      await recordAudit(
        this.deps.auditLog,
        decision,
        'product',
        'archived',
        productId,
        { variantIds: active.map((variant) => variant.id) },
        tx,
      );
      return {
        product,
        variants: await products.listVariants(decision.scope, productId, tx),
        images: [],
      };
    });
  }
}

export class AddVariantUseCase {
  constructor(private readonly deps: ProductUseCaseDeps) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly productId: string;
    readonly variant: CreateVariantRequest;
  }): Promise<VariantRecord> {
    const { decision, productId, variant } = input;
    const definitions = await this.deps.fieldDefinitions.listActive(decision.scope, 'variant');

    return this.deps.unitOfWork.execute(async (tx) => {
      const product = await lockProduct(this.deps, decision, productId, tx);
      assertActive(product);
      const details = checkVariantOptions(product.optionNames, variant.options);
      const fields = customValues('variant', variant.fields, definitions, details);
      assertValid(details);

      let lowStockThreshold = variant.lowStockThreshold;
      if (lowStockThreshold === undefined) {
        const inventoryEntry = await this.deps.moduleConfig.findModuleConfig(
          decision.scope,
          'inventory',
          tx,
        );
        const inventoryConfig = parseModuleConfig('inventory', inventoryEntry?.config ?? {});
        lowStockThreshold = inventoryConfig.defaultLowStockThreshold ?? 0;
      }

      const created = await insertVariantWithStock(
        this.deps,
        decision,
        productId,
        variant,
        lowStockThreshold,
        fields,
        tx,
      );
      await recordAudit(
        this.deps.auditLog,
        decision,
        'variant',
        'created',
        created.id,
        {
          productId,
          sku: created.sku,
          priceMinor: created.priceMinor,
          openingStock: created.stockOnHand,
        },
        tx,
      );
      return created;
    });
  }
}

export class UpdateVariantUseCase {
  constructor(private readonly deps: ProductUseCaseDeps) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly variantId: string;
    readonly changes: UpdateVariantRequest;
    readonly canSetPrice: boolean;
  }): Promise<VariantRecord> {
    const { decision, variantId, changes, canSetPrice } = input;
    const definitions = await this.deps.fieldDefinitions.listActive(decision.scope, 'variant');

    const productId = await findProductId(this.deps, decision, variantId);

    return this.deps.unitOfWork.execute(async (tx) => {
      const ids = { productId, variantId };
      const { product, variant } = await lockVariant(this.deps, decision, ids, tx);
      assertActive(product);
      assertActive(variant);

      const priceChanged =
        changes.priceMinor !== undefined && changes.priceMinor !== variant.priceMinor;
      if (priceChanged && !canSetPrice) {
        throw new ForbiddenError('FORBIDDEN', 'You do not have permission to change prices');
      }
      const details: ErrorDetail[] = [];
      const fields =
        changes.fields &&
        customValues('variant', changes.fields, definitions, details, { stored: variant.fields });
      assertValid(details);

      const updated = await this.deps.products.updateVariant(
        decision.scope,
        variantId,
        { ...changes, fields },
        tx,
      );
      await recordAudit(
        this.deps.auditLog,
        decision,
        'variant',
        'updated',
        variantId,
        {
          changed: Object.keys(changes),
          ...(priceChanged
            ? { priceMinor: { from: variant.priceMinor, to: updated.priceMinor } }
            : {}),
        },
        tx,
      );
      return updated;
    });
  }
}

export class ArchiveVariantUseCase {
  constructor(private readonly deps: ProductUseCaseDeps) {}

  /** Idempotent. A product always keeps at least one active variant. */
  async execute(input: {
    readonly decision: OfficeDecision;
    readonly variantId: string;
  }): Promise<VariantRecord> {
    const { decision, variantId } = input;

    const productId = await findProductId(this.deps, decision, variantId);

    return this.deps.unitOfWork.execute(async (tx) => {
      const ids = { productId, variantId };
      const { product, variant } = await lockVariant(this.deps, decision, ids, tx);
      if (variant.status === 'archived') {
        return variant;
      }
      const variants = await this.deps.products.listVariants(decision.scope, product.id, tx);
      if (!variants.some((other) => other.id !== variantId && other.status === 'active')) {
        throw new ConflictError(
          'LAST_ACTIVE_VARIANT',
          'A product needs an active variant; archive the product instead',
        );
      }

      const archived = await this.deps.products.updateVariant(
        decision.scope,
        variantId,
        { status: 'archived', archivedAt: new Date() },
        tx,
      );
      await recordAudit(
        this.deps.auditLog,
        decision,
        'variant',
        'archived',
        variantId,
        { productId: product.id, sku: archived.sku },
        tx,
      );
      return archived;
    });
  }
}
