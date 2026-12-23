import type { InvoiceNumbering, ListInvoicesQuery } from '@qrew/contracts';
import { and, asc, count, desc, eq, getTableColumns, gte, lte, type SQL, sql } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type {
  InvoiceChanges,
  InvoiceOfficeRef,
  InvoiceRecord,
  InvoiceRepositoryPort,
  InvoiceRevisionRecord,
  NewInvoice,
  NewInvoiceRevision,
} from '../domain/invoices.js';
import { invoiceRevisions, invoices, invoiceTemplateVersions } from './schema.js';

function revisionsOf(office: InvoiceOfficeRef, invoiceId: string): SQL | undefined {
  return and(
    eq(invoiceRevisions.tenantId, office.tenantId),
    eq(invoiceRevisions.officeId, office.officeId),
    eq(invoiceRevisions.invoiceId, invoiceId),
  );
}

function scoped(office: InvoiceOfficeRef): SQL | undefined {
  return and(eq(invoices.tenantId, office.tenantId), eq(invoices.officeId, office.officeId));
}

/** Matches the numbers, the typed recipient, the client's name and the name printed. */
function matching(office: InvoiceOfficeRef, search: string): SQL {
  const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
  return sql`(${invoices.draftNumber} ILIKE ${pattern}
    OR ${invoices.issuedNumber} ILIKE ${pattern}
    OR ${invoices.recipientName} ILIKE ${pattern}
    OR ${invoices.computedSnapshot} ->> 'billedTo' ILIKE ${pattern}
    OR EXISTS (SELECT 1 FROM customers c WHERE c.tenant_id = ${office.tenantId}
      AND c.office_id = ${office.officeId} AND c.id = ${invoices.clientId}
      AND c.name ILIKE ${pattern}))`;
}

const SORTS = {
  created: invoices.createdAt,
  issueDate: invoices.issueDate,
  dueDate: invoices.dueDate,
  number: sql`coalesce(${invoices.issuedNumber}, ${invoices.draftNumber})`,
  total: invoices.totalMinor,
} as const;

export class DrizzleInvoiceRepository implements InvoiceRepositoryPort {
  constructor(private readonly db: AppDatabase) {}

  private select(tx?: TransactionContext) {
    return resolveDbExecutor(this.db, tx)
      .select({
        ...getTableColumns(invoices),
        templateVersionNo: invoiceTemplateVersions.versionNo,
      })
      .from(invoices)
      .innerJoin(
        invoiceTemplateVersions,
        eq(invoiceTemplateVersions.id, invoices.templateVersionId),
      );
  }

  async listInvoices(office: InvoiceOfficeRef, query: ListInvoicesQuery) {
    const { search, status, documentType, clientId, templateId, fileId, from, to, page, pageSize } =
      query;
    const where = and(
      scoped(office),
      status ? eq(invoices.status, status) : undefined,
      documentType ? eq(invoices.documentType, documentType) : undefined,
      clientId ? eq(invoices.clientId, clientId) : undefined,
      templateId ? eq(invoices.templateId, templateId) : undefined,
      fileId ? eq(invoices.fileId, fileId) : undefined,
      from ? gte(invoices.issueDate, from) : undefined,
      to ? lte(invoices.issueDate, to) : undefined,
      search ? matching(office, search) : undefined,
    );
    const direction = query.order === 'asc' ? asc : desc;
    const [items, [total]] = await Promise.all([
      this.select()
        .where(where)
        .orderBy(sql`${direction(SORTS[query.sort])} NULLS LAST`, direction(invoices.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ value: count() }).from(invoices).where(where),
    ]);
    return { items: items as InvoiceRecord[], totalItems: total?.value ?? 0 };
  }

  async findInvoice(
    office: InvoiceOfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<InvoiceRecord | null> {
    const where = and(scoped(office), eq(invoices.id, id));
    /*
     * The row is locked on its own: locking through the join would lose it when the other
     * transaction moved it to another template version.
     */
    if (tx) {
      await resolveDbExecutor(this.db, tx)
        .select({ id: invoices.id })
        .from(invoices)
        .where(where)
        .for('update');
    }
    const [row] = await this.select(tx).where(where);
    return (row as InvoiceRecord | undefined) ?? null;
  }

  async findInvoiceKind(office: InvoiceOfficeRef, id: string) {
    const [row] = await this.db
      .select({ kind: invoices.kind })
      .from(invoices)
      .where(and(scoped(office), eq(invoices.id, id)));
    return row?.kind ?? null;
  }

  async isNumberUsed(
    office: InvoiceOfficeRef,
    series: keyof InvoiceNumbering,
    number: string,
    tx?: TransactionContext,
  ): Promise<boolean> {
    const column = series === 'draft' ? invoices.draftNumber : invoices.issuedNumber;
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(scoped(office), eq(column, number)))
      .limit(1);
    return row !== undefined;
  }

  async findByIssuedNumber(office: InvoiceOfficeRef, number: string, tx: TransactionContext) {
    const [row] = await resolveDbExecutor(this.db, tx)
      .select({ id: invoices.id, draftNumber: invoices.draftNumber })
      .from(invoices)
      .where(and(scoped(office), eq(invoices.issuedNumber, number)))
      .limit(1);
    return row ?? null;
  }

  async insertInvoice(input: NewInvoice, tx: TransactionContext): Promise<InvoiceRecord> {
    const [row] = await resolveDbExecutor(this.db, tx)
      .insert(invoices)
      .values(input)
      .returning({ id: invoices.id });
    const created = row && (await this.findInvoice(input, row.id, tx));
    if (!created) throw new Error('Failed to insert invoice');
    return created;
  }

  async updateInvoice(
    office: InvoiceOfficeRef,
    id: string,
    changes: InvoiceChanges,
    tx: TransactionContext,
  ): Promise<InvoiceRecord> {
    await resolveDbExecutor(this.db, tx)
      .update(invoices)
      .set({ ...changes, lockVersion: sql`${invoices.lockVersion} + 1`, updatedAt: new Date() })
      .where(and(scoped(office), eq(invoices.id, id)));
    const updated = await this.findInvoice(office, id, tx);
    if (!updated) throw new Error('Failed to update invoice');
    return updated;
  }

  async insertRevision(input: NewInvoiceRevision, tx: TransactionContext): Promise<void> {
    await resolveDbExecutor(this.db, tx).insert(invoiceRevisions).values(input);
  }

  async listRevisions(
    office: InvoiceOfficeRef,
    invoiceId: string,
  ): Promise<readonly InvoiceRevisionRecord[]> {
    return this.db
      .select()
      .from(invoiceRevisions)
      .where(revisionsOf(office, invoiceId))
      .orderBy(asc(invoiceRevisions.revisionNo));
  }

  async findRevision(
    office: InvoiceOfficeRef,
    invoiceId: string,
    revisionNo: number,
  ): Promise<InvoiceRevisionRecord | null> {
    /* Past the column's range Postgres raises an error instead of finding nothing. */
    if (revisionNo > 2_147_483_647) return null;
    const [row] = await this.db
      .select()
      .from(invoiceRevisions)
      .where(and(revisionsOf(office, invoiceId), eq(invoiceRevisions.revisionNo, revisionNo)));
    return row ?? null;
  }
}
