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
} from '../domain/templates.js';
import { invoiceTemplates, invoiceTemplateVersions } from './schema.js';

const templateIn = (office: InvoiceOfficeRef) =>
  and(
    eq(invoiceTemplates.tenantId, office.tenantId),
    eq(invoiceTemplates.officeId, office.officeId),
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
