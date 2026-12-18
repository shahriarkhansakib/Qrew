import { AppError, ValidationError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeId, TenantId } from '../../authz/index.js';
import type { OfficeRef } from './commerce.js';
import type { CustomFieldValues } from './custom-fields.js';

export type StorefrontChannelStatus = 'active' | 'disabled';

export interface StorefrontChannelRecord extends OfficeRef {
  readonly id: string;
  readonly name: string;
  readonly publishableKey: string;
  readonly allowedOrigins: readonly string[];
  readonly status: StorefrontChannelStatus;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type NewStorefrontChannel = OfficeRef &
  Pick<StorefrontChannelRecord, 'name' | 'publishableKey' | 'allowedOrigins'>;

export interface StorefrontChannelChanges {
  readonly publishableKey?: string;
  readonly allowedOrigins?: readonly string[];
  readonly status?: StorefrontChannelStatus;
}

/**
 * Not scoped to an office: a website request is only its key, and the channel it finds is what
 * scopes everything after. The other methods serve the operator CLI.
 */
export interface StorefrontChannelRepositoryPort {
  findByKey(publishableKey: string): Promise<StorefrontChannelRecord | null>;
  /** Whether any active channel allows the origin. A preflight carries no key. */
  isOriginAllowed(origin: string): Promise<boolean>;
  listChannels(): Promise<readonly StorefrontChannelRecord[]>;
  /** Locks the row until the transaction ends. */
  findById(id: string, tx: TransactionContext): Promise<StorefrontChannelRecord | null>;
  insert(input: NewStorefrontChannel, tx: TransactionContext): Promise<StorefrontChannelRecord>;
  update(
    id: string,
    changes: StorefrontChannelChanges,
    tx: TransactionContext,
  ): Promise<StorefrontChannelRecord>;
}

export interface CatalogueVariant {
  readonly id: string;
  readonly options: Record<string, string>;
  readonly priceMinor: number;
  readonly stockOnHand: number;
}

/** An active product with its active variants. `fields` still holds the private ones. */
export interface CatalogueProduct {
  readonly id: string;
  readonly name: string;
  readonly optionNames: readonly string[];
  readonly fields: CustomFieldValues;
  readonly variants: readonly CatalogueVariant[];
}

export interface CataloguePageQuery {
  readonly category?: string;
  readonly search?: string;
  /** Only products older than this id. */
  readonly after?: string;
  readonly limit: number;
}

export interface StorefrontCataloguePort {
  /** Newest first. */
  listProducts(office: OfficeRef, query: CataloguePageQuery): Promise<readonly CatalogueProduct[]>;
  findProduct(office: OfficeRef, id: string): Promise<CatalogueProduct | null>;
}

export interface OrderNotificationTarget {
  readonly tenantSlug: string;
  readonly officeSlug: string;
  readonly emails: readonly string[];
}

export interface OrderNotificationRecipientPort {
  resolveNotificationTarget(input: {
    readonly tenantId: TenantId;
    readonly officeId: OfficeId;
    readonly permission: string;
  }): Promise<OrderNotificationTarget | null>;
}

/** Implemented over `modules/tenancy` in the composition root. */
export interface StoreDirectoryPort {
  /** Null when the tenant is not active or the office is archived. */
  findActiveStore(
    tenantId: TenantId,
    officeId: OfficeId,
  ): Promise<{ readonly name: string } | null>;
}

export interface TurnstileVerifierPort {
  verify(token: string | undefined, remoteIp: string | undefined): Promise<boolean>;
}

export function storefrontKeyInvalid(): AppError {
  return new AppError({
    code: 'STOREFRONT_KEY_INVALID',
    message: 'The storefront key is missing or not valid',
    statusCode: 401,
  });
}

export function storefrontOriginForbidden(): AppError {
  return new AppError({
    code: 'STOREFRONT_ORIGIN_FORBIDDEN',
    message: 'This website is not allowed to use this storefront key',
    statusCode: 403,
  });
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** An origin exactly as a browser sends it. Plain `http` only for a developer's own machine. */
export function parseOrigin(value: string): string {
  const invalid = () =>
    new ValidationError(
      `'${value}' is not an origin such as https://shop.example.com (no path or trailing slash)`,
    );
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid();
  }
  const secure =
    url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname));
  if (!secure || url.origin !== value) {
    throw invalid();
  }
  return value;
}
