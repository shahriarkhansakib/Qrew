import { and, desc, eq } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type {
  InvoiceOfficeRef,
  InvoiceSeriesRecord,
  InvoiceTemplateRecord,
  PublishedTemplateReaderPort,
  PublishedVersionRecord,
} from '../domain/invoices.js';
import { invoiceNumberSeries, invoiceTemplates, invoiceTemplateVersions } from './schema.js';

export class DrizzlePublishedTemplateReader implements PublishedTemplateReaderPort {
  constructor(private readonly db: AppDatabase) {}

  async findTemplate(
    office: InvoiceOfficeRef,
    templateId: string,
    tx?: TransactionContext,
  ): Promise<InvoiceTemplateRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select()
      .from(invoiceTemplates)
      .where(
        and(
          eq(invoiceTemplates.tenantId, office.tenantId),
          eq(invoiceTemplates.officeId, office.officeId),
          eq(invoiceTemplates.id, templateId),
        ),
      );
    return row ?? null;
  }

  async lockTemplate(
    office: InvoiceOfficeRef,
    templateId: string,
    tx: TransactionContext,
  ): Promise<InvoiceTemplateRecord | null> {
    await resolveDbExecutor(this.db, tx)
      .select({ id: invoiceTemplates.id })
      .from(invoiceTemplates)
      .where(
        and(
          eq(invoiceTemplates.tenantId, office.tenantId),
          eq(invoiceTemplates.officeId, office.officeId),
          eq(invoiceTemplates.id, templateId),
        ),
      )
      .for('share');
    return this.findTemplate(office, templateId, tx);
  }

  async findSeries(
    office: InvoiceOfficeRef,
    seriesId: string,
    tx?: TransactionContext,
  ): Promise<InvoiceSeriesRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select()
      .from(invoiceNumberSeries)
      .where(
        and(
          eq(invoiceNumberSeries.tenantId, office.tenantId),
          eq(invoiceNumberSeries.officeId, office.officeId),
          eq(invoiceNumberSeries.id, seriesId),
        ),
      );
    return row ?? null;
  }

  async findLatestVersion(
    office: InvoiceOfficeRef,
    templateId: string,
    tx?: TransactionContext,
  ): Promise<PublishedVersionRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select()
      .from(invoiceTemplateVersions)
      .where(
        and(
          eq(invoiceTemplateVersions.tenantId, office.tenantId),
          eq(invoiceTemplateVersions.officeId, office.officeId),
          eq(invoiceTemplateVersions.templateId, templateId),
        ),
      )
      .orderBy(desc(invoiceTemplateVersions.versionNo))
      .limit(1);
    return row ?? null;
  }

  async findVersionById(
    office: InvoiceOfficeRef,
    versionId: string,
    tx?: TransactionContext,
  ): Promise<PublishedVersionRecord | null> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select()
      .from(invoiceTemplateVersions)
      .where(
        and(
          eq(invoiceTemplateVersions.tenantId, office.tenantId),
          eq(invoiceTemplateVersions.officeId, office.officeId),
          eq(invoiceTemplateVersions.id, versionId),
        ),
      );
    return row ?? null;
  }
}
