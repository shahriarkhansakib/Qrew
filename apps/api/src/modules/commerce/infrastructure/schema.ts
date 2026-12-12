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
    /** No FK yet: orders do not exist. */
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
  ],
);
