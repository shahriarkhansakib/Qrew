import { DEFAULT_INVOICE_NUMBERING, type InvoiceDocument } from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { customers } from '../../src/modules/commerce/infrastructure/schema.js';
import {
  invoiceRevisions,
  invoices,
  invoiceTemplates,
  invoiceTemplateVersions,
} from '../../src/modules/invoices/infrastructure/schema.js';
import { offices } from '../../src/modules/tenancy/infrastructure/schema.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

/** The tables do not read the document, so the smallest shape will do. */
const DOCUMENT = {} as InvoiceDocument;
const SNAPSHOT = {} as NonNullable<typeof invoices.$inferInsert.computedSnapshot>;

type Scope = { tenantId: string; officeId: string };

describe('invoice tables', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness.close();
  });

  const db = () => harness.container.db;

  async function violation(query: PromiseLike<unknown>): Promise<string | undefined> {
    try {
      await query;
    } catch (error) {
      const cause = (error as { cause?: { constraint?: string } }).cause;
      return cause?.constraint;
    }
    return undefined;
  }

  async function seed() {
    const { tenancyRepo } = harness.container;
    const tenant = await tenancyRepo.insertTenant({ name: 'acme', slug: 'acme' });
    const scopes: Scope[] = [];
    for (const slug of ['north', 'south']) {
      const office = await tenancyRepo.insertOffice({ tenantId: tenant.id, name: slug, slug });
      scopes.push({ tenantId: tenant.id, officeId: office.id });
    }
    const [north, south] = scopes as [Scope, Scope];
    const template = await insertTemplate(north, 'INV');
    const version = await insertVersion(north, template.id, 1);
    return { north, south, template, version };
  }

  async function insertTemplate(
    scope: Scope,
    code: string,
    extra: Partial<typeof invoiceTemplates.$inferInsert> = {},
  ) {
    const [template] = await db()
      .insert(invoiceTemplates)
      .values({
        ...scope,
        kind: 'general',
        name: code,
        code,
        document: DOCUMENT,
        numbering: DEFAULT_INVOICE_NUMBERING,
        ...extra,
      })
      .returning();
    if (!template) throw new Error('template was not inserted');
    return template;
  }

  async function insertVersion(scope: Scope, templateId: string, versionNo: number) {
    const [version] = await db()
      .insert(invoiceTemplateVersions)
      .values({ ...scope, templateId, versionNo, document: DOCUMENT })
      .returning();
    if (!version) throw new Error('version was not inserted');
    return version;
  }

  function draft(
    seeded: Awaited<ReturnType<typeof seed>>,
    draftNumber: string,
    extra: Partial<typeof invoices.$inferInsert> = {},
  ): typeof invoices.$inferInsert {
    return {
      ...seeded.north,
      kind: 'general',
      templateId: seeded.template.id,
      templateVersionId: seeded.version.id,
      draftNumber,
      document: DOCUMENT,
      currency: 'BDT',
      ...extra,
    };
  }

  const issued = {
    status: 'issued',
    issuedNumber: 'INV-2026-0001',
    issueDate: '2026-12-21',
    computedSnapshot: SNAPSHOT,
  } as const;

  async function insertClient(scope: Scope) {
    const [client] = await db()
      .insert(customers)
      .values({ ...scope, name: 'Client' })
      .returning();
    if (!client) throw new Error('client was not inserted');
    return client;
  }

  describe('happy paths', () => {
    it('stores a draft, an issued and a void invoice with their revisions', async () => {
      const seeded = await seed();
      const client = await insertClient(seeded.north);
      await db()
        .insert(invoices)
        .values(draft(seeded, 'D-1', { clientId: client.id }));
      await db()
        .insert(invoices)
        .values(draft(seeded, 'D-2', { status: 'void', voidReason: 'x', voidedAt: new Date() }));
      const [invoice] = await db()
        .insert(invoices)
        .values(draft(seeded, 'D-3', { ...issued, recipientName: 'Walk-in' }))
        .returning();
      if (!invoice) throw new Error('invoice was not inserted');
      for (const revisionNo of [0, 1]) {
        await db()
          .insert(invoiceRevisions)
          .values({
            ...seeded.north,
            invoiceId: invoice.id,
            revisionNo,
            document: DOCUMENT,
            computedSnapshot: SNAPSHOT,
            totalMinor: 0,
            reason: revisionNo === 0 ? null : 'Fixed a price',
          });
      }
      expect(invoice.headerValues).toEqual({});
    });
  });

  describe('edge cases', () => {
    it('keeps codes, defaults and numbers per office', async () => {
      const seeded = await seed();
      await db()
        .update(invoiceTemplates)
        .set({ isDefault: true })
        .where(eq(invoiceTemplates.id, seeded.template.id));
      const other = await insertTemplate(seeded.south, 'inv', { isDefault: true });
      const otherVersion = await insertVersion(seeded.south, other.id, 1);
      await db().insert(invoices).values(draft(seeded, 'D-1'));
      await db()
        .insert(invoices)
        .values(
          draft(seeded, 'D-1', {
            ...seeded.south,
            templateId: other.id,
            templateVersionId: otherVersion.id,
          }),
        );
    });

    it('removes everything with the office', async () => {
      const seeded = await seed();
      const client = await insertClient(seeded.north);
      const [invoice] = await db()
        .insert(invoices)
        .values(draft(seeded, 'D-1', { ...issued, clientId: client.id }))
        .returning();
      if (!invoice) throw new Error('invoice was not inserted');
      await db()
        .insert(invoiceRevisions)
        .values({
          ...seeded.north,
          invoiceId: invoice.id,
          revisionNo: 0,
          document: DOCUMENT,
          computedSnapshot: SNAPSHOT,
          totalMinor: 0,
        });
      await db().delete(offices).where(eq(offices.id, seeded.north.officeId));
      expect(await db().select().from(invoices)).toEqual([]);
      expect(await db().select().from(invoiceTemplateVersions)).toEqual([]);
    });
  });

  describe('error cases', () => {
    it('refuses an unknown kind or status, or a kind other than the template', async () => {
      const seeded = await seed();
      const insert = (extra: Record<string, string>) =>
        violation(
          db()
            .insert(invoices)
            .values(draft(seeded, 'D-1', extra)),
        );
      expect(await insert({ status: 'paid' })).toBe('invoices_status_check');
      expect(await insert({ kind: 'order' })).toBe('invoices_template_kind_fk');
      expect(await insert({ kind: 'file' })).toBe('invoices_file_check');
      expect(
        await violation(insertTemplate(seeded.north, 'B', { status: 'gone' as 'active' })),
      ).toBe('invoice_templates_status_check');
    });

    it('refuses a second code ignoring case, or a second default of a kind', async () => {
      const seeded = await seed();
      expect(await violation(insertTemplate(seeded.north, 'inv'))).toBe(
        'invoice_templates_office_code_uq',
      );
      await insertTemplate(seeded.north, 'A', { isDefault: true });
      expect(await violation(insertTemplate(seeded.north, 'B', { isDefault: true }))).toBe(
        'invoice_templates_office_kind_type_default_uq',
      );
    });

    it('refuses a repeated version number', async () => {
      const seeded = await seed();
      expect(await violation(insertVersion(seeded.north, seeded.template.id, 1))).toBe(
        'invoice_template_versions_template_no_uq',
      );
    });

    it("refuses a version of another template, or another office's template or client", async () => {
      const seeded = await seed();
      const second = await insertTemplate(seeded.north, 'B');
      const client = await insertClient(seeded.south);
      const insert = (extra: Partial<typeof invoices.$inferInsert>) =>
        violation(
          db()
            .insert(invoices)
            .values(draft(seeded, 'D-1', extra)),
        );
      expect(await insert({ templateId: second.id })).toBe('invoices_template_version_fk');
      // Both template keys reject it; Postgres reports the first.
      expect(await insert({ ...seeded.south })).toMatch(/^invoices_template_(kind|version)_fk$/);
      expect(await insert({ clientId: client.id })).toBe('invoices_client_fk');
    });

    it('refuses an incomplete issued or void invoice, or two recipients', async () => {
      const seeded = await seed();
      const client = await insertClient(seeded.north);
      const insert = (extra: Partial<typeof invoices.$inferInsert>) =>
        violation(
          db()
            .insert(invoices)
            .values(draft(seeded, 'D-1', extra)),
        );
      for (const missing of ['issuedNumber', 'issueDate', 'computedSnapshot'] as const) {
        expect(await insert({ ...issued, [missing]: null }), missing).toBe('invoices_issued_check');
      }
      expect(await insert({ status: 'void', voidedAt: new Date() })).toBe('invoices_void_check');
      expect(await insert({ clientId: client.id, recipientName: 'Walk-in' })).toBe(
        'invoices_recipient_check',
      );
    });

    it('refuses repeated draft and issued numbers', async () => {
      const seeded = await seed();
      await db()
        .insert(invoices)
        .values(draft(seeded, 'D-1', issued));
      expect(await violation(db().insert(invoices).values(draft(seeded, 'D-1')))).toBe(
        'invoices_office_draft_number_uq',
      );
      expect(
        await violation(
          db()
            .insert(invoices)
            .values(draft(seeded, 'D-2', issued)),
        ),
      ).toBe('invoices_office_issued_number_uq');
    });

    it('keeps a client and a template version that an invoice uses', async () => {
      const seeded = await seed();
      const client = await insertClient(seeded.north);
      await db()
        .insert(invoices)
        .values(draft(seeded, 'D-1', { clientId: client.id }));
      expect(await violation(db().delete(customers).where(eq(customers.id, client.id)))).toBe(
        'invoices_client_fk',
      );
      expect(
        await violation(
          db()
            .delete(invoiceTemplateVersions)
            .where(eq(invoiceTemplateVersions.id, seeded.version.id)),
        ),
      ).toBe('invoices_template_version_fk');
    });

    it('refuses a repeated revision number and an edit without a reason', async () => {
      const seeded = await seed();
      const [invoice] = await db()
        .insert(invoices)
        .values(draft(seeded, 'D-1', issued))
        .returning();
      if (!invoice) throw new Error('invoice was not inserted');
      const revision = (revisionNo: number) =>
        db()
          .insert(invoiceRevisions)
          .values({
            ...seeded.north,
            invoiceId: invoice.id,
            revisionNo,
            document: DOCUMENT,
            computedSnapshot: SNAPSHOT,
            totalMinor: 0,
          });
      await revision(0);
      expect(await violation(revision(0))).toBe('invoice_revisions_invoice_no_uq');
      expect(await violation(revision(1))).toBe('invoice_revisions_reason_check');
    });
  });
});
