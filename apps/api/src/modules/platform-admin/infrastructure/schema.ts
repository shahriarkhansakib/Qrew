import type { PlanEntitlementDto, PlanQuotas } from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { generateId } from '../../../shared/id.js';

export const subscriptionPlans = pgTable(
  'subscription_plans',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    key: text('key').notNull(),
    name: text('name').notNull(),
    tagline: text('tagline').notNull().default(''),
    badge: text('badge').notNull().default(''),
    accentColor: text('accent_color'),
    currency: text('currency').notNull(),
    monthlyPriceMinor: bigint('monthly_price_minor', { mode: 'number' }).notNull(),
    annualPriceMinor: bigint('annual_price_minor', { mode: 'number' }).notNull(),
    isPopular: boolean('is_popular').notNull().default(false),
    isCustom: boolean('is_custom').notNull().default(true),
    auditRetention: text('audit_retention').notNull().default('1 Year'),
    supportSla: text('support_sla').notNull().default('4h Priority'),
    quotas: jsonb('quotas').$type<PlanQuotas>().notNull(),
    entitlements: jsonb('entitlements').$type<PlanEntitlementDto[]>().notNull(),
    sortOrder: integer('sort_order').notNull().default(100),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('subscription_plans_key_lower_uq').on(sql`lower(${t.key})`),
    uniqueIndex('subscription_plans_name_lower_uq').on(sql`lower(${t.name})`),
    uniqueIndex('subscription_plans_single_popular_uq')
      .on(t.isPopular)
      .where(sql`${t.isPopular} = true`),
  ],
);
