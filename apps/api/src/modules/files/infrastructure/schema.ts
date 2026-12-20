import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { generateId } from '../../../shared/id.js';
import { customers } from '../../commerce/infrastructure/schema.js';
import { offices } from '../../tenancy/infrastructure/schema.js';

export const fileStages = pgTable(
  'file_stages',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    color: text('color'),
    position: integer('position').notNull().default(0),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'file_stages_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    unique('file_stages_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    uniqueIndex('file_stages_active_key_uq')
      .on(t.officeId, t.key)
      .where(sql`${t.retiredAt} IS NULL`),
    index('file_stages_office_position_idx').on(t.tenantId, t.officeId, t.position, t.id),
    check('file_stages_position_check', sql`${t.position} >= 0`),
  ],
);

export const fileStageTransitions = pgTable(
  'file_stage_transitions',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    fromStageId: uuid('from_stage_id').notNull(),
    toStageId: uuid('to_stage_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'file_stage_transitions_from_fk',
      columns: [t.tenantId, t.officeId, t.fromStageId],
      foreignColumns: [fileStages.tenantId, fileStages.officeId, fileStages.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'file_stage_transitions_to_fk',
      columns: [t.tenantId, t.officeId, t.toStageId],
      foreignColumns: [fileStages.tenantId, fileStages.officeId, fileStages.id],
    }).onDelete('cascade'),
    unique('file_stage_transitions_pair_uq').on(t.tenantId, t.officeId, t.fromStageId, t.toStageId),
    check('file_stage_transitions_not_self_check', sql`${t.fromStageId} <> ${t.toStageId}`),
  ],
);

export const fileStageRequiredFields = pgTable(
  'file_stage_required_fields',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    stageId: uuid('stage_id').notNull(),
    fieldKey: text('field_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'file_stage_required_fields_stage_fk',
      columns: [t.tenantId, t.officeId, t.stageId],
      foreignColumns: [fileStages.tenantId, fileStages.officeId, fileStages.id],
    }).onDelete('cascade'),
    unique('file_stage_required_fields_stage_key_uq').on(
      t.tenantId,
      t.officeId,
      t.stageId,
      t.fieldKey,
    ),
    index('file_stage_required_fields_stage_idx').on(t.tenantId, t.officeId, t.stageId),
  ],
);

export const opsFiles = pgTable(
  'ops_files',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    number: integer('number').notNull(),
    displayNumber: text('display_number').notNull(),
    title: text('title').notNull(),
    clientId: uuid('client_id'),
    stageId: uuid('stage_id').notNull(),
    lifecycle: text('lifecycle', { enum: ['open', 'completed', 'cancelled'] })
      .notNull()
      .default('open'),
    fields: jsonb('fields').$type<Record<string, unknown>>().notNull().default({}),
    /** Tenant membership id or user id. No FK, so the file outlives a removed member. */
    createdBy: uuid('created_by'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'ops_files_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'ops_files_client_fk',
      columns: [t.tenantId, t.officeId, t.clientId],
      foreignColumns: [customers.tenantId, customers.officeId, customers.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'ops_files_stage_fk',
      columns: [t.tenantId, t.officeId, t.stageId],
      foreignColumns: [fileStages.tenantId, fileStages.officeId, fileStages.id],
    }).onDelete('restrict'),
    unique('ops_files_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    unique('ops_files_office_display_number_uq').on(t.tenantId, t.officeId, t.displayNumber),
    index('ops_files_office_lifecycle_idx').on(
      t.tenantId,
      t.officeId,
      t.lifecycle,
      t.archivedAt,
      t.id,
    ),
    index('ops_files_office_stage_idx').on(t.tenantId, t.officeId, t.stageId),
    index('ops_files_office_client_idx').on(t.tenantId, t.officeId, t.clientId),
  ],
);

export const fileStageHistory = pgTable(
  'file_stage_history',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    fileId: uuid('file_id').notNull(),
    fromStageId: uuid('from_stage_id'),
    fromStageName: text('from_stage_name'),
    toStageId: uuid('to_stage_id').notNull(),
    toStageName: text('to_stage_name').notNull(),
    /** Tenant membership id or user id. No FK, so history outlives a removed member. */
    movedBy: uuid('moved_by'),
    note: text('note'),
    fieldsSnapshot: jsonb('fields_snapshot').$type<Record<string, unknown>>().notNull().default({}),
    movedAt: timestamp('moved_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'file_stage_history_file_fk',
      columns: [t.tenantId, t.officeId, t.fileId],
      foreignColumns: [opsFiles.tenantId, opsFiles.officeId, opsFiles.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'file_stage_history_from_stage_fk',
      columns: [t.tenantId, t.officeId, t.fromStageId],
      foreignColumns: [fileStages.tenantId, fileStages.officeId, fileStages.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'file_stage_history_to_stage_fk',
      columns: [t.tenantId, t.officeId, t.toStageId],
      foreignColumns: [fileStages.tenantId, fileStages.officeId, fileStages.id],
    }).onDelete('restrict'),
    index('file_stage_history_file_idx').on(t.tenantId, t.officeId, t.fileId, t.movedAt, t.id),
  ],
);
