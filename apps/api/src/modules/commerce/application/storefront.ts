import { createHash } from 'node:crypto';
import type {
  ListStorefrontProductsQuery,
  StorefrontCatalogDto,
  StorefrontCheckoutDto,
  StorefrontCheckoutRequest,
  StorefrontProductDto,
  StorefrontProductListDto,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import type { EmailOutboundPort } from '../../../shared/email-port.js';
import {
  BadRequestError,
  ConflictError,
  type ErrorDetail,
  ForbiddenError,
} from '../../../shared/errors.js';
import type { AppLogger } from '../../../shared/logger.js';
import type { ObjectStoragePort } from '../../../shared/object-storage-port.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { PERMISSIONS } from '../../authz/index.js';
import type { OfficeModuleRepositoryPort } from '../../tenancy/index.js';
import type {
  FieldDefinitionRecord,
  FieldDefinitionRepositoryPort,
  OfficeSettingsRepositoryPort,
} from '../domain/commerce.js';
import type { CustomerRepositoryPort } from '../domain/customers.js';
import type { ProductImageRepositoryPort } from '../domain/product-images.js';
import { productNotFound } from '../domain/products.js';
import {
  type CatalogueProduct,
  type OrderNotificationRecipientPort,
  type StoreDirectoryPort,
  type StorefrontCataloguePort,
  type StorefrontChannelRecord,
  type StorefrontChannelRepositoryPort,
  storefrontKeyInvalid,
  storefrontOriginForbidden,
  type TurnstileVerifierPort,
} from '../domain/storefront.js';
import { officeSettingsNotFound } from './office-settings.js';
import { type CreateOrderUseCase, orderActorMetadata, type StorefrontActor } from './orders.js';
import { type ImageView, imagesByProduct, productImageViews } from './product-image-views.js';

export interface StorefrontUseCaseDeps {
  readonly channels: StorefrontChannelRepositoryPort;
  readonly catalogue: StorefrontCataloguePort;
  readonly stores: StoreDirectoryPort;
  readonly modules: Pick<OfficeModuleRepositoryPort, 'isModuleEnabled'>;
  readonly fieldDefinitions: Pick<FieldDefinitionRepositoryPort, 'listActive'>;
  readonly officeSettings: OfficeSettingsRepositoryPort;
  readonly customers: CustomerRepositoryPort;
  readonly createOrder: CreateOrderUseCase;
  readonly turnstile: TurnstileVerifierPort;
  readonly auditLog: AuditLogPort;
  readonly images: ProductImageRepositoryPort;
  /** `null` when object storage is not configured. */
  readonly storage: ObjectStoragePort | null;
  readonly recipients: OrderNotificationRecipientPort;
  readonly emailPort: EmailOutboundPort;
  readonly webPublicOrigin: string;
  readonly logger: AppLogger;
}

/** A request that passed the key and origin checks. Its channel is its whole scope. */
export interface StorefrontContext {
  readonly channel: StorefrontChannelRecord;
  readonly storeName: string;
}

/** The only authorization of the Storefront API: an active channel, and one of its origins. */
export class AuthenticateStorefrontUseCase {
  constructor(private readonly deps: StorefrontUseCaseDeps) {}

  async execute(input: {
    readonly key: string | undefined;
    readonly origin: string | undefined;
  }): Promise<StorefrontContext> {
    const channel = input.key ? await this.deps.channels.findByKey(input.key) : null;
    if (channel?.status !== 'active') {
      throw storefrontKeyInvalid();
    }
    const store = await this.deps.stores.findActiveStore(channel.tenantId, channel.officeId);
    if (!store) {
      throw storefrontKeyInvalid();
    }
    if (!input.origin || !channel.allowedOrigins.includes(input.origin)) {
      throw storefrontOriginForbidden();
    }
    if (!(await this.deps.modules.isModuleEnabled(channel, 'channels'))) {
      throw new ForbiddenError('MODULE_NOT_ENABLED', 'This store is not selling at the moment');
    }
    return { channel, storeName: store.name };
  }

  isOriginAllowed(origin: string): Promise<boolean> {
    return this.deps.channels.isOriginAllowed(origin);
  }
}

async function currencyOf(
  deps: StorefrontUseCaseDeps,
  { channel }: StorefrontContext,
): Promise<string> {
  const currency = await deps.officeSettings.findCurrency(channel);
  if (!currency) {
    throw officeSettingsNotFound();
  }
  return currency;
}

/** The office's product fields that anyone may read. */
async function publicDefinitions(
  deps: StorefrontUseCaseDeps,
  { channel }: StorefrontContext,
): Promise<readonly FieldDefinitionRecord[]> {
  const definitions = await deps.fieldDefinitions.listActive(channel, 'product');
  return definitions.filter((definition) => definition.isPublic);
}

/** Built field by field, so a new column is never published by accident. */
function toStorefrontProduct(
  product: CatalogueProduct,
  definitions: readonly FieldDefinitionRecord[],
  currency: string,
  images: readonly ImageView[] = [],
): StorefrontProductDto {
  const fields: StorefrontProductDto['fields'] = {};
  for (const { key } of definitions) {
    const value = product.fields[key];
    if (value !== undefined && value !== null) {
      fields[key] = value;
    }
  }
  // An image of a variant that is not listed, such as an archived one, is not published.
  const listed = new Set(product.variants.map((variant) => variant.id));
  const shown = images.filter(({ variantId }) => variantId === null || listed.has(variantId));
  return {
    id: product.id,
    name: product.name,
    fields,
    optionNames: [...product.optionNames],
    images: shown.map(({ url, alt, variantId }) => ({ url, alt, variantId })),
    variants: product.variants.map((variant) => ({
      id: variant.id,
      options: variant.options,
      priceMinor: variant.priceMinor,
      currency,
      available: variant.stockOnHand > 0,
    })),
  };
}

export class GetStorefrontCatalogUseCase {
  constructor(private readonly deps: StorefrontUseCaseDeps) {}

  async execute(context: StorefrontContext): Promise<StorefrontCatalogDto> {
    const definitions = await publicDefinitions(this.deps, context);
    const category = definitions.find((definition) => definition.key === 'category');
    return {
      storeName: context.storeName,
      currency: await currencyOf(this.deps, context),
      categories: [...(category?.options ?? [])],
    };
  }
}

export class ListStorefrontProductsUseCase {
  constructor(private readonly deps: StorefrontUseCaseDeps) {}

  async execute(
    context: StorefrontContext,
    query: ListStorefrontProductsQuery,
  ): Promise<StorefrontProductListDto> {
    const definitions = await publicDefinitions(this.deps, context);
    // Filtering by a private field would reveal its values.
    if (query.category && !definitions.some((definition) => definition.key === 'category')) {
      return { items: [], nextCursor: null };
    }
    // One more than asked, to know whether another page follows.
    const found = await this.deps.catalogue.listProducts(context.channel, {
      category: query.category,
      search: query.q,
      after: query.cursor,
      limit: query.limit + 1,
    });
    const page = found.slice(0, query.limit);
    const currency = await currencyOf(this.deps, context);
    const ids = page.map((product) => product.id);
    const images = await imagesByProduct(this.deps, context.channel, ids);
    return {
      items: page.map((product) =>
        toStorefrontProduct(product, definitions, currency, images.get(product.id)),
      ),
      nextCursor: found.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }
}

export class GetStorefrontProductUseCase {
  constructor(private readonly deps: StorefrontUseCaseDeps) {}

  async execute(context: StorefrontContext, productId: string): Promise<StorefrontProductDto> {
    const product = await this.deps.catalogue.findProduct(context.channel, productId);
    if (!product) {
      throw productNotFound();
    }
    return toStorefrontProduct(
      product,
      await publicDefinitions(this.deps, context),
      await currencyOf(this.deps, context),
      await productImageViews(this.deps, context.channel, product.id),
    );
  }
}

/** The order errors name the SKU and the quantity left; a shopper gets the variant id only. */
function withoutStockNumbers(error: unknown, lines: StorefrontCheckoutRequest['lines']): unknown {
  if (!(error instanceof ConflictError) || error.code !== 'INSUFFICIENT_STOCK') {
    return error;
  }
  const details: ErrorDetail[] = (error.details ?? []).map(({ field, code }) => {
    const index = Number(field?.split('.')[1]);
    return {
      field: `lines.${index}.quantity`,
      message: `Not enough stock of variant ${lines[index]?.variantId}`,
      code,
    };
  });
  return new ConflictError(error.code, error.message, details);
}

export class StorefrontCheckoutUseCase {
  constructor(private readonly deps: StorefrontUseCaseDeps) {}

  async execute(input: {
    readonly context: StorefrontContext;
    readonly idempotencyKey: string;
    readonly request: StorefrontCheckoutRequest;
    readonly clientIp: string | undefined;
    /** Runs for a new order once a person is confirmed; throws to refuse it. */
    readonly admit: () => void;
  }): Promise<StorefrontCheckoutDto> {
    const { context, request, clientIp } = input;
    const { channel } = context;
    // The token is new on every attempt, so it is not part of what makes a request the same.
    const { turnstileToken, ...order } = request;
    const requestHash = createHash('sha256').update(JSON.stringify(order)).digest('hex');
    // An admin key has no space, so a website can never read a stored staff response.
    const idempotencyKey = `web ${channel.id} ${input.idempotencyKey}`;

    // A replay comes before Turnstile: the token of the first attempt is already spent.
    let created = await this.deps.createOrder.findReplay(channel, idempotencyKey, requestHash);
    if (!created) {
      if (!(await this.deps.turnstile.verify(turnstileToken, clientIp))) {
        throw new BadRequestError('TURNSTILE_FAILED', 'The human check failed. Try again.');
      }
      input.admit();
      const actor: StorefrontActor = {
        actorKind: 'storefront_channel',
        actorUserId: null,
        actorMembershipId: null,
        channelId: channel.id,
        channelName: channel.name,
        scope: { kind: 'office', tenantId: channel.tenantId, officeId: channel.officeId },
      };
      try {
        created = await this.deps.createOrder.executeForStorefront({
          actor,
          idempotencyKey,
          requestHash,
          prepare: (tx) => this.prepare(actor, order, tx),
        });
      } catch (error) {
        throw withoutStockNumbers(error, request.lines);
      }

      const itemCount = order.lines.reduce((sum, line) => sum + line.quantity, 0);
      void this.notifyOfficeStaff({
        channel,
        orderId: created.id,
        orderNumber: created.number,
        orderDisplayNumber: created.displayNumber,
        totalMinor: created.totalMinor,
        currency: created.currency,
        itemCount,
        district: order.district,
      });
    }
    return {
      orderNumber: created.number,
      orderDisplayNumber: created.displayNumber,
      status: created.status,
      totalMinor: created.totalMinor,
      currency: created.currency,
    };
  }

  private async notifyOfficeStaff(input: {
    readonly channel: StorefrontChannelRecord;
    readonly orderId: string;
    readonly orderNumber: number;
    readonly orderDisplayNumber: string;
    readonly totalMinor: number;
    readonly currency: string;
    readonly itemCount: number;
    readonly district: string;
  }): Promise<void> {
    try {
      const target = await this.deps.recipients.resolveNotificationTarget({
        tenantId: input.channel.tenantId,
        officeId: input.channel.officeId,
        permission: PERMISSIONS.OFFICE_COMMERCE_ORDER_READ,
      });
      if (!target || target.emails.length === 0) return;

      const totalFormatted = formatOrderTotal(input.totalMinor, input.currency);
      const itemLabel = input.itemCount === 1 ? '1 item' : `${input.itemCount} items`;
      const adminUrl = `${this.deps.webPublicOrigin}/office/${encodeURIComponent(target.tenantSlug)}/${encodeURIComponent(target.officeSlug)}/orders`;
      const subject = `New web order ${input.orderDisplayNumber} (${totalFormatted})`;
      const text = [
        `A new web order (${input.orderDisplayNumber}) has been placed.`,
        `Total: ${totalFormatted}`,
        `Items: ${itemLabel}`,
        `District: ${input.district}`,
        `View orders: ${adminUrl}`,
      ].join('\n');
      const html = [
        `<p>A new web order (<strong>${escapeHtml(input.orderDisplayNumber)}</strong>) has been placed.</p>`,
        `<ul>`,
        `<li><strong>Total:</strong> ${escapeHtml(totalFormatted)}</li>`,
        `<li><strong>Items:</strong> ${escapeHtml(itemLabel)}</li>`,
        `<li><strong>District:</strong> ${escapeHtml(input.district)}</li>`,
        `</ul>`,
        `<p><a href="${escapeHtml(adminUrl)}">View orders in Qrew</a></p>`,
      ].join('');

      const results = await Promise.allSettled(
        target.emails.map((to) =>
          this.deps.emailPort.sendEmail({
            to,
            subject,
            text,
            html,
          }),
        ),
      );
      for (const result of results) {
        if (result.status === 'rejected') {
          this.deps.logger.warn(
            { err: result.reason, orderId: input.orderId, officeId: input.channel.officeId },
            'Failed to send new web order notification email',
          );
        }
      }
    } catch (error) {
      this.deps.logger.warn(
        { err: error, orderId: input.orderId, officeId: input.channel.officeId },
        'Failed to dispatch new web order notifications',
      );
    }
  }

  /** An existing customer is left as it is: a guest cannot prove who they are. */
  private async prepare(
    actor: StorefrontActor,
    order: Omit<StorefrontCheckoutRequest, 'turnstileToken'>,
    tx: TransactionContext,
  ) {
    const { name, phone } = order.customer;
    const { tenantId, officeId } = actor.scope;
    const { customer, created } = await this.deps.customers.findOrCreateByPhone(
      { tenantId, officeId, name, phone, email: null, fields: {} },
      // Staff may have saved the number with the country code.
      [phone, `+88${phone}`, `88${phone}`],
      tx,
    );
    if (created) {
      await this.deps.auditLog.record(
        {
          actorUserId: null,
          tenantId,
          officeId,
          scopeType: 'office',
          action: 'office.client.created',
          targetType: 'customer',
          targetId: customer.id,
          metadata: orderActorMetadata(actor),
        },
        tx,
      );
    }
    return {
      recipientName: name,
      request: {
        customerId: customer.id,
        items: order.lines,
        shippingAddress: `${order.address}, ${order.district}`,
        note: order.note,
        discountMinor: 0,
      },
    };
  }
}

function formatOrderTotal(totalMinor: number, currency: string): string {
  try {
    const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency });
    const exponent = formatter.resolvedOptions().maximumFractionDigits ?? 2;
    return formatter.format(totalMinor / 10 ** exponent);
  } catch {
    return `${(totalMinor / 100).toFixed(2)} ${currency}`;
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
