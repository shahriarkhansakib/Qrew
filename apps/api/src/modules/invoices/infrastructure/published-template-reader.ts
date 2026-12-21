import { and, desc, eq } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type {
  InvoiceOfficeRef,
  InvoiceTemplateRecord,
  PublishedTemplateReaderPort,
  PublishedVersionRecord,
} from '../domain/invoices.js';
import { invoiceTemplates, invoiceTemplateVersions } from './schema.js';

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
}
