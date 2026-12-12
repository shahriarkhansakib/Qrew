import type { CatalogStatus } from '@qrew/contracts';
import { type ErrorDetail, NotFoundError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeRef } from './commerce.js';
import type { CustomFieldValue } from './custom-fields.js';

export type CustomFieldValues = Record<string, CustomFieldValue>;

export interface ProductRecord extends OfficeRef {
  readonly id: string;
  readonly name: string;
  readonly optionNames: readonly string[];
  readonly imageKeys: readonly string[];
  readonly fields: CustomFieldValues;
  readonly status: CatalogStatus;
  readonly archivedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface VariantRecord extends OfficeRef {
  readonly id: string;
  readonly productId: string;
  readonly sku: string;
  readonly options: Record<string, string>;
  readonly priceMinor: number;
  readonly stockOnHand: number;
  readonly lowStockThreshold: number;
  readonly fields: CustomFieldValues;
  readonly status: CatalogStatus;
  readonly archivedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type NewProduct = OfficeRef & Pick<ProductRecord, 'name' | 'optionNames' | 'fields'>;

/** Has no stock: that only changes through `StockService`. */
export type NewVariant = OfficeRef &
  Pick<
    VariantRecord,
    'productId' | 'sku' | 'options' | 'priceMinor' | 'lowStockThreshold' | 'fields'
  >;

export interface ProductChanges {
  readonly name?: string;
  readonly fields?: CustomFieldValues;
  readonly status?: CatalogStatus;
  readonly archivedAt?: Date;
}

export interface VariantChanges {
  readonly sku?: string;
  readonly priceMinor?: number;
  readonly lowStockThreshold?: number;
  readonly fields?: CustomFieldValues;
  readonly status?: CatalogStatus;
  readonly archivedAt?: Date;
}

export interface ProductPageQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly status: CatalogStatus;
  readonly search?: string;
}

/** Every method is scoped to one office, so another office's id is simply not found. */
export interface ProductRepositoryPort {
  listProducts(
    office: OfficeRef,
    query: ProductPageQuery,
  ): Promise<{ readonly items: readonly ProductRecord[]; readonly totalItems: number }>;
  /** Locks the row when called inside a transaction. */
  findProduct(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<ProductRecord | null>;
  /** Locks the row when called inside a transaction. */
  findVariant(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<VariantRecord | null>;
  /** All variants of the product, archived ones included, oldest first. */
  listVariants(
    office: OfficeRef,
    productId: string,
    tx?: TransactionContext,
  ): Promise<readonly VariantRecord[]>;
  insertProduct(input: NewProduct, tx: TransactionContext): Promise<ProductRecord>;
  /** Throws `409 SKU_TAKEN` or `409 VARIANT_OPTIONS_TAKEN`. */
  insertVariant(input: NewVariant, tx: TransactionContext): Promise<VariantRecord>;
  updateProduct(
    office: OfficeRef,
    id: string,
    changes: ProductChanges,
    tx: TransactionContext,
  ): Promise<ProductRecord>;
  /** Throws `409 SKU_TAKEN`. */
  updateVariant(
    office: OfficeRef,
    id: string,
    changes: VariantChanges,
    tx: TransactionContext,
  ): Promise<VariantRecord>;
}

export function productNotFound(): NotFoundError {
  return new NotFoundError('PRODUCT_NOT_FOUND', 'Product not found in this office');
}

export function variantNotFound(): NotFoundError {
  return new NotFoundError('VARIANT_NOT_FOUND', 'Variant not found in this office');
}

/** A variant's option keys must be exactly the product's option names. */
export function checkVariantOptions(
  optionNames: readonly string[],
  options: Readonly<Record<string, string>>,
  fieldPrefix = '',
): ErrorDetail[] {
  const field = (name: string) => `${fieldPrefix}options.${name}`;
  return [
    ...Object.keys(options)
      .filter((name) => !optionNames.includes(name))
      .map((name) => ({
        field: field(name),
        message: 'The product has no such option',
        code: 'unknown_option',
      })),
    ...optionNames
      .filter((name) => !Object.hasOwn(options, name))
      .map((name) => ({ field: field(name), message: 'A value is required', code: 'required' })),
  ];
}

/** Applies validated custom values on top of the stored ones; `null` removes the key. */
export function mergeCustomFields(
  stored: Readonly<CustomFieldValues>,
  changes: Readonly<Record<string, CustomFieldValue | null>>,
): CustomFieldValues {
  const merged = new Map(Object.entries(stored));
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) {
      merged.delete(key);
    } else {
      merged.set(key, value);
    }
  }
  return Object.fromEntries(merged);
}
