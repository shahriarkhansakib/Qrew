import type {
  ComputedInvoice,
  InvoiceDocument,
  InvoiceHeaderValues,
  InvoiceNumbering,
} from '@qrew/contracts';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { generateId } from '../../../shared/id.js';
import { customers } from '../../commerce/infrastructure/schema.js';
import { opsFiles } from '../../files/infrastructure/schema.js';
import { offices } from '../../tenancy/infrastructure/schema.js';

const kind = () => text('kind', { enum: ['general', 'file', 'order'] }).notNull();
const documentType = () =>
  text('document_type', { enum: ['bill', 'estimate'] })
    .notNull()
    .default('bill');

/** A named issued-number counter templates can share; the count is in `numbering_counters`. */
export const invoiceNumberSeries = pgTable(
  'invoice_number_series',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    name: text('name').notNull(),
    /** The `{PREFIX}` of its templates' issued numbers. */
    prefix: text('prefix').notNull().default(''),
    resetPeriod: text('reset_period', { enum: ['never', 'yearly', 'monthly'] }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'invoice_number_series_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    unique('invoice_number_series_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    uniqueIndex('invoice_number_series_office_name_uq').on(t.officeId, sql`lower(${t.name})`),
    check(
      'invoice_number_series_reset_check',
      sql`${t.resetPeriod} IN ('never', 'yearly', 'monthly')`,
    ),
  ],
);

/** A template and its working draft. Published versions live in `invoice_template_versions`. */
export const invoiceTemplates = pgTable(
  'invoice_templates',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    kind: kind(),
    documentType: documentType(),
    /** `null`: the office currency, whatever it is at the time. */
    currency: text('currency'),
    /** `null`: the template counts on its own. */
    numberSeriesId: uuid('number_series_id'),
    name: text('name').notNull(),
    /** Also the `{PREFIX}` of its numbers. */
    code: text('code').notNull(),
    description: text('description').notNull().default(''),
    status: text('status', { enum: ['active', 'archived'] })
      .notNull()
      .default('active'),
    isDefault: boolean('is_default').notNull().default(false),
    document: jsonb('document').$type<InvoiceDocument>().notNull(),
    lockVersion: integer('lock_version').notNull().default(0),
    /** `0` until first published. */
    latestVersionNo: integer('latest_version_no').notNull().default(0),
    numbering: jsonb('numbering').$type<InvoiceNumbering>().notNull(),
    defaultPaymentTerms: text('default_payment_terms'),
    defaultDueDays: integer('default_due_days'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'invoice_templates_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'invoice_templates_series_fk',
      columns: [t.tenantId, t.officeId, t.numberSeriesId],
      foreignColumns: [
        invoiceNumberSeries.tenantId,
        invoiceNumberSeries.officeId,
        invoiceNumberSeries.id,
      ],
    }),
    unique('invoice_templates_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    unique('invoice_templates_id_kind_uq').on(t.tenantId, t.officeId, t.id, t.kind),
    check('invoice_templates_kind_check', sql`${t.kind} IN ('general', 'file', 'order')`),
    check('invoice_templates_status_check', sql`${t.status} IN ('active', 'archived')`),
    check('invoice_templates_document_type_check', sql`${t.documentType} IN ('bill', 'estimate')`),
    uniqueIndex('invoice_templates_office_code_uq').on(t.officeId, sql`lower(${t.code})`),
    uniqueIndex('invoice_templates_office_kind_type_default_uq')
      .on(t.officeId, t.kind, t.documentType)
      .where(sql`${t.isDefault}`),
  ],
);

/** A published, frozen copy of a template's document. Never updated. */
export const invoiceTemplateVersions = pgTable(
  'invoice_template_versions',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    templateId: uuid('template_id').notNull(),
    versionNo: integer('version_no').notNull(),
    document: jsonb('document').$type<InvoiceDocument>().notNull(),
    note: text('note'),
    /** Tenant membership id. No FK, so the history outlives a removed member. */
    publishedBy: uuid('published_by'),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'invoice_template_versions_template_fk',
      columns: [t.tenantId, t.officeId, t.templateId],
      foreignColumns: [invoiceTemplates.tenantId, invoiceTemplates.officeId, invoiceTemplates.id],
    }).onDelete('cascade'),
    unique('invoice_template_versions_template_id_uq').on(
      t.tenantId,
      t.officeId,
      t.templateId,
      t.id,
    ),
    uniqueIndex('invoice_template_versions_template_no_uq').on(t.templateId, t.versionNo),
    check('invoice_template_versions_no_check', sql`${t.versionNo} > 0`),
  ],
);

export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    kind: kind(),
    documentType: documentType(),
    templateId: uuid('template_id').notNull(),
    /** The pinned version; the foreign key proves it belongs to `template_id`. */
    templateVersionId: uuid('template_version_id').notNull(),
    /** The ops file a `file` invoice is for. */
    fileId: uuid('file_id'),
    status: text('status', { enum: ['draft', 'issued', 'void'] })
      .notNull()
      .default('draft'),
    draftNumber: text('draft_number').notNull(),
    issuedNumber: text('issued_number'),
    clientId: uuid('client_id'),
    recipientName: text('recipient_name'),
    document: jsonb('document').$type<InvoiceDocument>().notNull(),
    /** Header cell id to the value typed for this invoice. */
    headerValues: jsonb('header_values').$type<InvoiceHeaderValues>().notNull().default({}),
    computedSnapshot: jsonb('computed_snapshot').$type<ComputedInvoice>(),
    totalMinor: bigint('total_minor', { mode: 'number' }).notNull().default(0),
    /** What is printed. An office relabel rewrites it on drafts only. */
    currency: text('currency').notNull(),
    /** Its amounts are office-currency amounts, which a relabel moves; else `currency` is fixed. */
    inOfficeCurrency: boolean('in_office_currency').notNull().default(true),
    /** While set, the due date is this many days after the issue date. */
    dueDays: integer('due_days'),
    exchangeRate: numeric('exchange_rate'),
    issueDate: date('issue_date', { mode: 'string' }),
    dueDate: date('due_date', { mode: 'string' }),
    paymentTerms: text('payment_terms'),
    revisionNo: integer('revision_no').notNull().default(0),
    lockVersion: integer('lock_version').notNull().default(0),
    voidReason: text('void_reason'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: uuid('voided_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'invoices_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    /** An invoice is of its template's kind. */
    foreignKey({
      name: 'invoices_template_kind_fk',
      columns: [t.tenantId, t.officeId, t.templateId, t.kind],
      foreignColumns: [
        invoiceTemplates.tenantId,
        invoiceTemplates.officeId,
        invoiceTemplates.id,
        invoiceTemplates.kind,
      ],
    }),
    foreignKey({
      name: 'invoices_template_version_fk',
      columns: [t.tenantId, t.officeId, t.templateId, t.templateVersionId],
      foreignColumns: [
        invoiceTemplateVersions.tenantId,
        invoiceTemplateVersions.officeId,
        invoiceTemplateVersions.templateId,
        invoiceTemplateVersions.id,
      ],
    }).onDelete('restrict'),
    foreignKey({
      name: 'invoices_client_fk',
      columns: [t.tenantId, t.officeId, t.clientId],
      foreignColumns: [customers.tenantId, customers.officeId, customers.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'invoices_file_fk',
      columns: [t.tenantId, t.officeId, t.fileId],
      foreignColumns: [opsFiles.tenantId, opsFiles.officeId, opsFiles.id],
    }).onDelete('restrict'),
    unique('invoices_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    uniqueIndex('invoices_office_draft_number_uq').on(t.officeId, t.draftNumber),
    uniqueIndex('invoices_office_issued_number_uq').on(t.officeId, t.issuedNumber),
    index('invoices_client_idx').on(t.officeId, t.clientId, t.id),
    index('invoices_template_idx').on(t.officeId, t.templateId, t.id),
    index('invoices_file_idx').on(t.officeId, t.fileId, t.id),
    check('invoices_kind_check', sql`${t.kind} IN ('general', 'file', 'order')`),
    check('invoices_document_type_check', sql`${t.documentType} IN ('bill', 'estimate')`),
    check('invoices_file_check', sql`(${t.kind} = 'file') = (${t.fileId} IS NOT NULL)`),
    check('invoices_status_check', sql`${t.status} IN ('draft', 'issued', 'void')`),
    check('invoices_recipient_check', sql`${t.clientId} IS NULL OR ${t.recipientName} IS NULL`),
    check(
      'invoices_issued_check',
      sql`${t.status} <> 'issued' OR (${t.issuedNumber} IS NOT NULL AND ${t.issueDate} IS NOT NULL AND ${t.computedSnapshot} IS NOT NULL)`,
    ),
    check(
      'invoices_void_check',
      sql`${t.status} <> 'void' OR (${t.voidReason} IS NOT NULL AND ${t.voidedAt} IS NOT NULL)`,
    ),
  ],
);

/** Append-only: revision `0` is the invoice as issued, then one row per post-issue edit. */
export const invoiceRevisions = pgTable(
  'invoice_revisions',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    invoiceId: uuid('invoice_id').notNull(),
    revisionNo: integer('revision_no').notNull(),
    document: jsonb('document').$type<InvoiceDocument>().notNull(),
    computedSnapshot: jsonb('computed_snapshot').$type<ComputedInvoice>().notNull(),
    totalMinor: bigint('total_minor', { mode: 'number' }).notNull(),
    reason: text('reason'),
    authorId: uuid('author_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'invoice_revisions_invoice_fk',
      columns: [t.tenantId, t.officeId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.officeId, invoices.id],
    }).onDelete('cascade'),
    uniqueIndex('invoice_revisions_invoice_no_uq').on(t.invoiceId, t.revisionNo),
    check('invoice_revisions_no_check', sql`${t.revisionNo} >= 0`),
    check('invoice_revisions_reason_check', sql`${t.revisionNo} = 0 OR ${t.reason} IS NOT NULL`),
  ],
);
