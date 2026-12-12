import { sql } from 'drizzle-orm';
import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { generateId } from '../../../shared/id.js';
import { offices } from '../../tenancy/infrastructure/schema.js';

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
