import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { generateId } from '../../../shared/id.js';
import { offices } from '../../tenancy/infrastructure/schema.js';
import type { CustomFieldValue } from '../domain/custom-fields.js';

export const officeModules = pgTable(
  'office_modules',
  {
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    moduleKey: text('module_key', { enum: ['commerce'] }).notNull(),
    enabledAt: timestamp('enabled_at', { withTimezone: true }).notNull().defaultNow(),
    /** Tenant membership id. No FK, so deleting a member keeps the module enabled. */
    enabledBy: uuid('enabled_by'),
  },
  (t) => [
    primaryKey({ name: 'office_modules_pk', columns: [t.officeId, t.moduleKey] }),
    foreignKey({
      name: 'office_modules_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    index('office_modules_tenant_office_idx').on(t.tenantId, t.officeId),
  ],
);

export const fieldDefinitions = pgTable(
  'field_definitions',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    entity: text('entity', { enum: ['product', 'variant', 'customer'] }).notNull(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    type: text('type', {
      enum: [
        'text',
        'textarea',
        'number',
        'checkbox',
        'date',
        'select',
        'multiselect',
        'url',
        'email',
        'tel',
      ],
    }).notNull(),
    required: boolean('required').notNull().default(false),
    options: jsonb('options').$type<string[]>().notNull().default([]),
    sortOrder: integer('sort_order').notNull().default(0),
    /** Whether the Storefront API may show this field's values to anyone. */
    isPublic: boolean('is_public').notNull().default(false),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'field_definitions_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    uniqueIndex('field_definitions_active_key_uq')
      .on(t.officeId, t.entity, t.key)
      .where(sql`${t.retiredAt} IS NULL`),
    index('field_definitions_tenant_office_idx').on(t.tenantId, t.officeId),
  ],
);

export const products = pgTable(
  'products',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    name: text('name').notNull(),
    optionNames: jsonb('option_names').$type<string[]>().notNull().default([]),
    imageKeys: text('image_keys').array().notNull().default([]),
    fields: jsonb('fields').$type<Record<string, CustomFieldValue>>().notNull().default({}),
    status: text('status', { enum: ['active', 'archived'] })
      .notNull()
      .default('active'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'products_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    unique('products_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    index('products_office_status_idx').on(t.tenantId, t.officeId, t.status, t.id),
  ],
);

export const productVariants = pgTable(
  'product_variants',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    productId: uuid('product_id').notNull(),
    sku: text('sku').notNull(),
    options: jsonb('options').$type<Record<string, string>>().notNull().default({}),
    priceMinor: bigint('price_minor', { mode: 'number' }).notNull(),
    /** Written only by `StockService`. */
    stockOnHand: integer('stock_on_hand').notNull().default(0),
    lowStockThreshold: integer('low_stock_threshold').notNull().default(0),
    fields: jsonb('fields').$type<Record<string, CustomFieldValue>>().notNull().default({}),
    status: text('status', { enum: ['active', 'archived'] })
      .notNull()
      .default('active'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'product_variants_product_fk',
      columns: [t.tenantId, t.officeId, t.productId],
      foreignColumns: [products.tenantId, products.officeId, products.id],
    }).onDelete('cascade'),
    unique('product_variants_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    uniqueIndex('product_variants_active_sku_uq')
      .on(t.officeId, sql`lower(${t.sku})`)
      .where(sql`${t.status} = 'active'`),
    uniqueIndex('product_variants_active_options_uq')
      .on(t.productId, t.options)
      .where(sql`${t.status} = 'active'`),
    index('product_variants_product_idx').on(t.productId),
    check('product_variants_price_check', sql`${t.priceMinor} >= 0`),
    check('product_variants_stock_check', sql`${t.stockOnHand} >= 0`),
    check('product_variants_threshold_check', sql`${t.lowStockThreshold} >= 0`),
  ],
);

/** Metadata of files held in object storage. Archiving a product archives these rows. */
export const productImages = pgTable(
  'product_images',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    productId: uuid('product_id').notNull(),
    /** Set for an image of one variant; the use cases keep it within the same product. */
    variantId: uuid('variant_id'),
    storageKey: text('storage_key').notNull(),
    contentType: text('content_type', {
      enum: ['image/jpeg', 'image/png', 'image/webp'],
    }).notNull(),
    bytes: integer('bytes').notNull(),
    width: integer('width'),
    height: integer('height'),
    alt: text('alt'),
    position: integer('position').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'product_images_product_fk',
      columns: [t.tenantId, t.officeId, t.productId],
      foreignColumns: [products.tenantId, products.officeId, products.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'product_images_variant_fk',
      columns: [t.tenantId, t.officeId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.officeId, productVariants.id],
    }).onDelete('cascade'),
    unique('product_images_storage_key_uq').on(t.storageKey),
    index('product_images_product_idx').on(t.tenantId, t.officeId, t.productId, t.position),
    check('product_images_bytes_check', sql`${t.bytes} > 0`),
  ],
);

/** Append-only ledger: every change of `stock_on_hand` has a row here. */
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    delta: integer('delta').notNull(),
    reason: text('reason', {
      enum: ['opening', 'receive', 'adjust', 'order', 'order_cancel'],
    }).notNull(),
    note: text('note'),
    orderId: uuid('order_id'),
    /** Tenant membership id. No FK, so the history outlives a removed member. */
    performedBy: uuid('performed_by'),
    stockAfter: integer('stock_after').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'stock_movements_variant_fk',
      columns: [t.tenantId, t.officeId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.officeId, productVariants.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'stock_movements_order_fk',
      columns: [t.tenantId, t.officeId, t.orderId],
      foreignColumns: [orders.tenantId, orders.officeId, orders.id],
    }).onDelete('cascade'),
    index('stock_movements_variant_idx').on(t.officeId, t.variantId, t.id),
    check('stock_movements_delta_check', sql`${t.delta} <> 0`),
    check('stock_movements_stock_after_check', sql`${t.stockAfter} >= 0`),
  ],
);

export const customers = pgTable(
  'customers',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    name: text('name').notNull(),
    /** Stored without separators, as the contract normalises it. */
    phone: text('phone'),
    email: text('email'),
    fields: jsonb('fields').$type<Record<string, CustomFieldValue>>().notNull().default({}),
    status: text('status', { enum: ['active', 'archived'] })
      .notNull()
      .default('active'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'customers_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    unique('customers_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    uniqueIndex('customers_active_phone_uq')
      .on(t.officeId, t.phone)
      .where(sql`${t.status} = 'active' AND ${t.phone} IS NOT NULL`),
    index('customers_office_status_idx').on(t.tenantId, t.officeId, t.status, t.id),
    index('customers_office_created_idx').on(t.tenantId, t.officeId, t.createdAt),
  ],
);

/** One office's website. Disabled, never deleted, so its orders keep their origin. */
export const storefrontChannels = pgTable(
  'storefront_channels',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    name: text('name').notNull(),
    /** Public by design: every visitor of the website can read it. */
    publishableKey: text('publishable_key').notNull(),
    /** Exact origins, such as `https://shop.example.com`. */
    allowedOrigins: text('allowed_origins').array().notNull().default([]),
    status: text('status', { enum: ['active', 'disabled'] })
      .notNull()
      .default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'storefront_channels_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    unique('storefront_channels_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    unique('storefront_channels_publishable_key_uq').on(t.publishableKey),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    number: integer('number').notNull(),
    customerId: uuid('customer_id').notNull(),
    /** Copied from the customer at sale time, as is the phone. */
    customerName: text('customer_name').notNull(),
    customerPhone: text('customer_phone'),
    shippingAddress: text('shipping_address'),
    note: text('note'),
    status: text('status', {
      enum: ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'],
    })
      .notNull()
      .default('pending'),
    subtotalMinor: bigint('subtotal_minor', { mode: 'number' }).notNull(),
    discountMinor: bigint('discount_minor', { mode: 'number' }).notNull(),
    deliveryFeeMinor: bigint('delivery_fee_minor', { mode: 'number' }).notNull(),
    totalMinor: bigint('total_minor', { mode: 'number' }).notNull(),
    currency: text('currency').notNull(),
    /** Tenant membership id. No FK, so the order outlives a removed member. */
    createdBy: uuid('created_by'),
    source: text('source', { enum: ['admin', 'web'] })
      .notNull()
      .default('admin'),
    storefrontChannelId: uuid('storefront_channel_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
  },
  (t) => [
    foreignKey({
      name: 'orders_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'orders_customer_fk',
      columns: [t.tenantId, t.officeId, t.customerId],
      foreignColumns: [customers.tenantId, customers.officeId, customers.id],
    }),
    foreignKey({
      name: 'orders_storefront_channel_fk',
      columns: [t.tenantId, t.officeId, t.storefrontChannelId],
      foreignColumns: [
        storefrontChannels.tenantId,
        storefrontChannels.officeId,
        storefrontChannels.id,
      ],
    }),
    unique('orders_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    uniqueIndex('orders_office_number_uq').on(t.officeId, t.number),
    index('orders_office_status_idx').on(t.tenantId, t.officeId, t.status, t.number),
    index('orders_office_customer_idx').on(t.tenantId, t.officeId, t.customerId),
    index('orders_office_created_idx').on(t.tenantId, t.officeId, t.createdAt),
    check(
      'orders_amounts_check',
      sql`${t.discountMinor} >= 0 AND ${t.deliveryFeeMinor} >= 0 AND ${t.discountMinor} <= ${t.subtotalMinor} AND ${t.totalMinor} = ${t.subtotalMinor} - ${t.discountMinor} + ${t.deliveryFeeMinor}`,
    ),
  ],
);

/** What was sold, copied at sale time. */
export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    orderId: uuid('order_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    productName: text('product_name').notNull(),
    sku: text('sku').notNull(),
    options: jsonb('options').$type<Record<string, string>>().notNull(),
    fieldsSnapshot: jsonb('fields_snapshot')
      .$type<{
        product: Record<string, CustomFieldValue>;
        variant: Record<string, CustomFieldValue>;
      }>()
      .notNull(),
    quantity: integer('quantity').notNull(),
    unitPriceMinor: bigint('unit_price_minor', { mode: 'number' }).notNull(),
    lineTotalMinor: bigint('line_total_minor', { mode: 'number' }).notNull(),
  },
  (t) => [
    foreignKey({
      name: 'order_items_order_fk',
      columns: [t.tenantId, t.officeId, t.orderId],
      foreignColumns: [orders.tenantId, orders.officeId, orders.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'order_items_variant_fk',
      columns: [t.tenantId, t.officeId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.officeId, productVariants.id],
    }),
    uniqueIndex('order_items_order_variant_uq').on(t.orderId, t.variantId),
    check('order_items_quantity_check', sql`${t.quantity} > 0`),
  ],
);

/** The last order number each office has used. */
export const orderCounters = pgTable(
  'order_counters',
  {
    officeId: uuid('office_id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    lastNumber: integer('last_number').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'order_counters_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
  ],
);

/** The stored response of a create request, so a retry gets the same answer. */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    /** Null only until the transaction that took the key commits. */
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'idempotency_keys_pk', columns: [t.officeId, t.key] }),
    foreignKey({
      name: 'idempotency_keys_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
  ],
);

/** One row per office. An office without one uses `DEFAULT_CURRENCY`. */
export const officeSettings = pgTable(
  'office_settings',
  {
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').primaryKey(),
    /** ISO 4217 code. */
    currency: text('currency').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'office_settings_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    check('office_settings_currency_check', sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);
