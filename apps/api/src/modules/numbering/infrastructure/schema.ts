import { bigint, foreignKey, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { offices } from '../../tenancy/infrastructure/schema.js';

/**
 * The last number taken per office, scope and reset period (`all`, `YYYY` or `YYYY-MM`).
 * Independent of any number format, so changing a format continues the sequence.
 */
export const numberingCounters = pgTable(
  'numbering_counters',
  {
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    scope: text('scope').notNull(),
    periodKey: text('period_key').notNull(),
    lastNumber: bigint('last_number', { mode: 'number' }).notNull(),
  },
  (t) => [
    primaryKey({ name: 'numbering_counters_pk', columns: [t.officeId, t.scope, t.periodKey] }),
    foreignKey({
      name: 'numbering_counters_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
  ],
);
