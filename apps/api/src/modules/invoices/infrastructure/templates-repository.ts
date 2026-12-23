import { and, asc, desc, eq } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type {
  InvoiceOfficeRef,
  InvoiceTemplatePatch,
  InvoiceTemplateRecord,
  InvoiceTemplatesRepositoryPort,
  InvoiceTemplateVersionRecord,
  NewInvoiceTemplate,
  NewInvoiceTemplateVersion,
  NewNumberSeries,
  NumberSeriesRecord,
} from '../domain/templates.js';
import {
  invoiceNumberSeries,
  invoices,
  invoiceTemplates,
  invoiceTemplateVersions,
} from './schema.js';

const templateIn = (office: InvoiceOfficeRef) =>
  and(
    eq(invoiceTemplates.tenantId, office.tenantId),
    eq(invoiceTemplates.officeId, office.officeId),
  );

const seriesIn = (office: InvoiceOfficeRef) =>
  and(
    eq(invoiceNumberSeries.tenantId, office.tenantId),
    eq(invoiceNumberSeries.officeId, office.officeId),
  );

const versionOf = (office: InvoiceOfficeRef, templateId: string) =>
  and(
    eq(invoiceTemplateVersions.tenantId, office.tenantId),
    eq(invoiceTemplateVersions.officeId, office.officeId),
    eq(invoiceTemplateVersions.templateId, templateId),
  );

export class DrizzleInvoiceTemplatesRepository implements InvoiceTemplatesRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  async listTemplates(
    office: InvoiceOfficeRef,
    tx?: TransactionContext,
  ): Promise<InvoiceTemplateRecord[]> {
    return resolveDbExecutor(this.db, tx)
      .select()
      .from(invoiceTemplates)
      .where(templateIn(office))
      .orderBy(asc(invoiceTemplates.id));
  }

  async findTemplate(
    office: InvoiceOfficeRef,
    templateId: string,
    tx?: TransactionContext,
  ): Promise<InvoiceTemplateRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select()
      .from(invoiceTemplates)
      .where(and(templateIn(office), eq(invoiceTemplates.id, templateId)));
    return row ?? null;
  }

  async lockTemplateForUpdate(
    office: InvoiceOfficeRef,
    templateId: string,
    tx: TransactionContext,
  ): Promise<void> {
    await resolveDbExecutor(this.db, tx)
      .select({ id: invoiceTemplates.id })
      .from(invoiceTemplates)
      .where(and(templateIn(office), eq(invoiceTemplates.id, templateId)))
      .for('update');
  }

  async templateIdsWithInvoices(
    office: InvoiceOfficeRef,
    tx?: TransactionContext,
  ): Promise<ReadonlySet<string>> {
    const rows = await resolveDbExecutor(this.db, tx)
      .selectDistinct({ templateId: invoices.templateId })
      .from(invoices)
      .where(and(eq(invoices.tenantId, office.tenantId), eq(invoices.officeId, office.officeId)));
    return new Set(rows.map((row) => row.templateId));
  }

  async listSeries(
    office: InvoiceOfficeRef,
    tx?: TransactionContext,
  ): Promise<NumberSeriesRecord[]> {
    return resolveDbExecutor(this.db, tx)
      .select()
      .from(invoiceNumberSeries)
      .where(seriesIn(office))
      .orderBy(asc(invoiceNumberSeries.id));
  }

  async insertSeries(series: NewNumberSeries, tx: TransactionContext): Promise<NumberSeriesRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(invoiceNumberSeries)
      .values(series)
      .returning();
    if (!row) {
      throw new Error('Failed to insert the number series');
    }
    return row;
  }

  async updateSeries(
    office: InvoiceOfficeRef,
    seriesId: string,
    patch: Partial<Omit<NumberSeriesRecord, 'id'>>,
    tx: TransactionContext,
  ): Promise<NumberSeriesRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .update(invoiceNumberSeries)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(seriesIn(office), eq(invoiceNumberSeries.id, seriesId)))
      .returning();
    return row ?? null;
  }

  async insertTemplate(
    template: NewInvoiceTemplate,
    tx: TransactionContext,
  ): Promise<InvoiceTemplateRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(invoiceTemplates)
      .values(template)
      .returning();
    if (!row) {
      throw new Error('Failed to insert the invoice template');
    }
    return row;
  }

  async updateTemplate(
    office: InvoiceOfficeRef,
    templateId: string,
    patch: InvoiceTemplatePatch,
    tx: TransactionContext,
  ): Promise<InvoiceTemplateRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .update(invoiceTemplates)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(templateIn(office), eq(invoiceTemplates.id, templateId)))
      .returning();
    return row ?? null;
  }

  async insertVersion(
    version: NewInvoiceTemplateVersion,
    tx: TransactionContext,
  ): Promise<InvoiceTemplateVersionRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(invoiceTemplateVersions)
      .values(version)
      .returning();
    if (!row) {
      throw new Error('Failed to insert the template version');
    }
    return row;
  }

  async listVersions(
    office: InvoiceOfficeRef,
    templateId: string,
  ): Promise<InvoiceTemplateVersionRecord[]> {
    return this.db
      .select()
      .from(invoiceTemplateVersions)
      .where(versionOf(office, templateId))
      .orderBy(desc(invoiceTemplateVersions.versionNo));
  }

  async findVersion(
    office: InvoiceOfficeRef,
    templateId: string,
    versionNo: number,
    tx?: TransactionContext,
  ): Promise<InvoiceTemplateVersionRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select()
      .from(invoiceTemplateVersions)
      .where(and(versionOf(office, templateId), eq(invoiceTemplateVersions.versionNo, versionNo)));
    return row ?? null;
  }
}
