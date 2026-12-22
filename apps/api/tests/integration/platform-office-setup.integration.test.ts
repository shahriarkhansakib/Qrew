import {
  ApiErrorSchema,
  ExpenseCategoryDtoSchema,
  ExpenseCategoryListDtoSchema,
  FileStageDtoSchema,
  FileWorkflowDtoSchema,
  InvoiceNumberPreviewDtoSchema,
  InvoiceTemplateDtoSchema,
  InvoiceTemplateListDtoSchema,
  InvoiceTemplateVersionDtoSchema,
  InvoiceTemplateVersionListDtoSchema,
  PaymentMethodDtoSchema,
  PaymentMethodListDtoSchema,
} from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { asOfficeId, asTenantId, PERMISSIONS } from '../../src/modules/authz/index.js';
import {
  auditLogs,
  rolePermissions,
  roles as rolesTable,
} from '../../src/modules/authz/infrastructure/schema.js';
import { officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import { ForbiddenError } from '../../src/shared/errors.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'PlatformPassword#2026!';
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

describe('Platform office setup routes (ADR-0011 §5, #141)', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness?.close();
  });

  function req(cookie: string, method: Method, path: string, body?: unknown) {
    return harness.app.request(path, {
      method,
      headers: {
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(cookie ? { cookie } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  async function expectError(res: Response, status: number, code: string) {
    const { error } = ApiErrorSchema.parse(await res.json());
    expect({ status: res.status, code: error.code }).toEqual({ status, code });
    return error;
  }

  async function signInUser(email: string, name: string) {
    const { userDirectory, passwordHasher } = harness.container;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name,
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    const signInRes = await req('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    expect(signInRes.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(signInRes);
    return { userId: user.id, cookie: jar.toHeader() };
  }

  async function seedSuperAdmin(email = 'admin@qrew.test') {
    const user = await signInUser(email, 'Super Admin');
    await harness.container.db
      .update(authUsers)
      .set({ twoFactorEnabled: true })
      .where(eq(authUsers.id, user.userId));
    await harness.container.bootstrapSuperAdmin.execute({ email });
    return user;
  }

  async function seedPlatformAdmin(email = 'readonly@qrew.test') {
    const user = await signInUser(email, 'Platform Admin');
    await harness.container.db
      .update(authUsers)
      .set({ twoFactorEnabled: true })
      .where(eq(authUsers.id, user.userId));
    await harness.container.authzRepo.insertPlatformAssignment({
      userId: asUserId(user.userId),
      roleKey: 'platform_admin',
      grantedByUserId: null,
    });
    return user;
  }

  async function seedTenantOffice(slug = 'acme') {
    const { authzRepo, tenancyRepo } = harness.container;
    const systemRoles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: `Tenant ${slug}`, slug });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'Main Office',
      slug: 'main',
    });
    await harness.container.db
      .insert(officeSettings)
      .values({ tenantId: tenant.id, officeId: office.id, currency: 'BDT' });
    const owner = await signInUser(`owner@${slug}.test`, 'Owner');
    const membership = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: asUserId(owner.userId),
      email: `owner@${slug}.test`,
      name: 'Owner',
      roleId: systemRoles.tenant_owner,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: tenant.id,
      officeId: office.id,
      membershipId: membership.id,
      roleId: systemRoles.office_owner,
    });
    return { tenant, office, owner, membership, systemRoles };
  }

  async function grantOfficeExpenseCategoryRead(
    tenantId: string,
    officeId: string,
    membershipId: string,
  ) {
    const db = harness.container.db;
    const [role] = await db
      .insert(rolesTable)
      .values({
        tenantId,
        officeId,
        scopeType: 'office',
        key: 'expense_reader',
        name: 'Expense Reader',
        isSystem: false,
      })
      .returning();
    if (!role) throw new Error('failed to create office role');
    await db.insert(rolePermissions).values({
      roleId: role.id,
      permission: PERMISSIONS.OFFICE_EXPENSE_CATEGORY_READ,
    });
    const existingAssignment =
      await harness.container.tenancyRepo.findOfficeAssignmentByOfficeAndMembership(
        asTenantId(tenantId),
        asOfficeId(officeId),
        membershipId,
      );
    if (existingAssignment) {
      await harness.container.tenancyRepo.attachOfficeAssignmentCustomRole({
        tenantId: asTenantId(tenantId),
        officeId: asOfficeId(officeId),
        assignmentId: existingAssignment.id,
        roleId: role.id,
      });
    } else {
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId: asTenantId(tenantId),
        officeId: asOfficeId(officeId),
        membershipId,
        roleId: role.id,
      });
    }
  }

  async function grantOnly(
    tenantId: string,
    officeId: string,
    moduleKey: 'invoice_templates' | 'ops_files' | 'expenses' | 'finances',
  ) {
    const { officeModuleRepo } = harness.container;
    await officeModuleRepo.grantTenantModule({
      tenantId: asTenantId(tenantId),
      moduleKey,
      grantedBy: null,
    });
    await officeModuleRepo.grantOfficeModule({
      tenantId: asTenantId(tenantId),
      officeId: asOfficeId(officeId),
      moduleKey,
      grantedBy: null,
    });
  }

  async function enableModule(
    tenantId: string,
    officeId: string,
    moduleKey: 'office_config' | 'invoice_templates' | 'ops_files' | 'expenses' | 'finances',
  ) {
    await harness.container.officeModuleRepo.enableModule({
      tenantId: asTenantId(tenantId),
      officeId: asOfficeId(officeId),
      moduleKey,
      enabledBy: null,
    });
  }

  describe('template currency and number series on the platform mirror', () => {
    it('sets them, and keeps one office from using the series of another', async () => {
      const admin = await seedSuperAdmin();
      const { tenant, office } = await seedTenantOffice('series-setup');
      await grantOnly(tenant.id, office.id, 'invoice_templates');
      const other = await harness.container.tenancyRepo.insertOffice({
        tenantId: tenant.id,
        name: 'Other Office',
        slug: 'other',
      });
      await harness.container.db
        .insert(officeSettings)
        .values({ tenantId: tenant.id, officeId: other.id, currency: 'BDT' });
      await harness.container.officeModuleRepo.grantOfficeModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(other.id),
        moduleKey: 'invoice_templates',
        grantedBy: null,
      });
      const base = (officeId: string) =>
        `/api/v1/platform/tenants/${tenant.id}/offices/${officeId}`;
      const templates = `${base(office.id)}/invoice-templates`;
      const series = `${base(office.id)}/invoice-number-series`;

      const createRes = await req(admin.cookie, 'POST', templates, {
        kind: 'general',
        name: 'Quote',
        code: 'QUO',
        currency: 'USD',
        documentType: 'estimate',
      });
      expect(createRes.status).toBe(201);
      const template = InvoiceTemplateDtoSchema.parse(await createRes.json());
      expect(template).toMatchObject({ currency: 'USD', documentType: 'estimate' });
      const patched = await req(admin.cookie, 'PATCH', `${templates}/${template.id}`, {
        currency: 'EUR',
      });
      expect(InvoiceTemplateDtoSchema.parse(await patched.json()).currency).toBe('EUR');

      const added = await req(admin.cookie, 'POST', series, {
        name: 'Office',
        resetPeriod: 'never',
        nextNumber: 80,
      });
      expect(added.status).toBe(201);
      const { id: seriesId } = (await added.json()) as { id: string };
      const renamed = await req(admin.cookie, 'PATCH', `${series}/${seriesId}`, { name: 'Main' });
      expect(renamed.status).toBe(200);
      const listed = await req(admin.cookie, 'GET', series);
      expect(await listed.json()).toMatchObject({ items: [{ name: 'Main', nextNumber: 80 }] });

      const foreign = `${base(other.id)}/invoice-number-series`;
      expect(await (await req(admin.cookie, 'GET', foreign)).json()).toEqual({ items: [] });
      const edit = await req(admin.cookie, 'PATCH', `${foreign}/${seriesId}`, { name: 'Taken' });
      expect(edit.status).toBe(404);
      const theirs = await req(admin.cookie, 'POST', `${base(other.id)}/invoice-templates`, {
        kind: 'general',
        name: 'Theirs',
        code: 'THE',
      });
      const { id: theirId } = (await theirs.json()) as { id: string };
      const borrow = await req(
        admin.cookie,
        'PATCH',
        `${base(other.id)}/invoice-templates/${theirId}`,
        { numberSeriesId: seriesId },
      );
      expect(borrow.status).toBe(404);
    });
  });

  describe('happy paths', () => {
    it('builds, numbers, publishes, archives and restores an invoice template when granted but not enabled', async () => {
      const admin = await seedSuperAdmin();
      const { tenant, office, owner } = await seedTenantOffice('tpl-setup');

      // Grant invoice_templates ONLY (not enabled, and office_config is neither granted nor enabled)
      await grantOnly(tenant.id, office.id, 'invoice_templates');

      const base = `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/invoice-templates`;

      const createRes = await req(admin.cookie, 'POST', base, {
        kind: 'general',
        name: 'Standard Invoice',
        code: 'STD',
        description: 'Prepared by platform team',
      });
      expect(createRes.status).toBe(201);
      const created = InvoiceTemplateDtoSchema.parse(await createRes.json());
      expect(created.name).toBe('Standard Invoice');
      expect(created.lockVersion).toBe(0);

      const listRes = await req(admin.cookie, 'GET', base);
      expect(listRes.status).toBe(200);
      expect(InvoiceTemplateListDtoSchema.parse(await listRes.json()).items).toHaveLength(1);

      const getRes = await req(admin.cookie, 'GET', `${base}/${created.id}`);
      expect(getRes.status).toBe(200);
      expect(InvoiceTemplateDtoSchema.parse(await getRes.json()).id).toBe(created.id);

      // Edit draft (changes grandTotal.label and bumps lockVersion)
      const updatedDoc = {
        ...created.document,
        grandTotal: { ...created.document.grandTotal, label: 'Grand Total' },
      };
      const draftRes = await req(admin.cookie, 'PUT', `${base}/${created.id}/draft`, {
        lockVersion: created.lockVersion,
        document: updatedDoc,
      });
      expect(draftRes.status).toBe(200);
      const afterDraft = InvoiceTemplateDtoSchema.parse(await draftRes.json());
      expect(afterDraft.lockVersion).toBe(1);
      expect(afterDraft.document.grandTotal.label).toBe('Grand Total');

      // Update numbering & preview next numbers
      const numberingRes = await req(admin.cookie, 'PUT', `${base}/${created.id}/numbering`, {
        draft: { format: 'DRF-{PREFIX}-{SEQ:4}', resetPeriod: 'never' },
        issued: { format: 'INV-{PREFIX}-{SEQ:4}', resetPeriod: 'never' },
      });
      expect(numberingRes.status).toBe(200);
      const previewRes = await req(admin.cookie, 'GET', `${base}/${created.id}/numbering/preview`);
      expect(previewRes.status).toBe(200);
      const preview = InvoiceNumberPreviewDtoSchema.parse(await previewRes.json());
      expect(preview.draft).toBe('DRF-STD-0001');
      expect(preview.issued).toBe('INV-STD-0001');

      // Publish: publishedBy must be null for platform admin
      const publishRes = await req(admin.cookie, 'POST', `${base}/${created.id}/publish`, {
        lockVersion: afterDraft.lockVersion,
        note: 'Initial platform release',
      });
      expect(publishRes.status).toBe(201);
      const published = InvoiceTemplateVersionDtoSchema.parse(await publishRes.json());
      expect(published.versionNo).toBe(1);
      expect(published.publishedBy).toBeNull();

      const versionsRes = await req(admin.cookie, 'GET', `${base}/${created.id}/versions`);
      expect(versionsRes.status).toBe(200);
      expect(
        InvoiceTemplateVersionListDtoSchema.parse(await versionsRes.json()).items,
      ).toHaveLength(1);

      const versionRes = await req(admin.cookie, 'GET', `${base}/${created.id}/versions/1`);
      expect(versionRes.status).toBe(200);
      expect(InvoiceTemplateVersionDtoSchema.parse(await versionRes.json()).publishedBy).toBeNull();

      // Patch details, archive, restore
      const patchRes = await req(admin.cookie, 'PATCH', `${base}/${created.id}`, {
        name: 'Standard Invoice v1',
        defaultDueDays: 14,
      });
      expect(patchRes.status).toBe(200);
      expect(InvoiceTemplateDtoSchema.parse(await patchRes.json()).defaultDueDays).toBe(14);

      const archiveRes = await req(admin.cookie, 'POST', `${base}/${created.id}/archive`);
      expect(archiveRes.status).toBe(200);
      expect(InvoiceTemplateDtoSchema.parse(await archiveRes.json()).status).toBe('archived');

      const restoreRes = await req(admin.cookie, 'POST', `${base}/${created.id}/restore`);
      expect(restoreRes.status).toBe(200);
      expect(InvoiceTemplateDtoSchema.parse(await restoreRes.json()).status).toBe('active');

      // Verify platform audit logs: scopeType === 'platform', actorUserId === admin.userId, no actorMembershipId
      const logs = await harness.container.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.targetId, created.id));
      expect(logs.length).toBeGreaterThanOrEqual(6);
      for (const log of logs) {
        expect(log.scopeType).toBe('platform');
        expect(log.actorUserId).toBe(admin.userId);
        expect(log.metadata).not.toHaveProperty('actorMembershipId');
      }

      // Enable office_config + invoice_templates and confirm client office route sees the template
      await enableModule(tenant.id, office.id, 'office_config');
      await enableModule(tenant.id, office.id, 'invoice_templates');
      const clientList = await req(
        owner.cookie,
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/invoice-templates`,
      );
      expect(clientList.status).toBe(200);
      const clientItems = InvoiceTemplateListDtoSchema.parse(await clientList.json()).items;
      expect(clientItems.map((t) => t.id)).toEqual([created.id]);
    });

    it('sets up file stages, expense categories and payment methods when granted (not enabled) and exposes them to the office', async () => {
      const admin = await seedSuperAdmin();
      const { tenant, office, owner, membership } = await seedTenantOffice('all-setup');
      await grantOfficeExpenseCategoryRead(tenant.id, office.id, membership.id);

      await grantOnly(tenant.id, office.id, 'ops_files');
      await grantOnly(tenant.id, office.id, 'expenses');
      await grantOnly(tenant.id, office.id, 'finances');

      // 1. File stages & workflow
      const fieldRes = await req(
        admin.cookie,
        'POST',
        `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/field-definitions`,
        { entity: 'file', key: 'bl_number', label: 'BL Number', type: 'text', required: false },
      );
      expect(fieldRes.status).toBe(201);

      const opsBase = `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/modules/ops_files`;
      const s1Res = await req(admin.cookie, 'POST', `${opsBase}/stages`, {
        key: 'intake',
        name: 'Intake',
        color: '#2563eb',
      });
      expect(s1Res.status).toBe(201);
      const s1 = FileStageDtoSchema.parse(await s1Res.json());

      const s2Res = await req(admin.cookie, 'POST', `${opsBase}/stages`, {
        key: 'clearance',
        name: 'Clearance',
        color: '#16a34a',
      });
      expect(s2Res.status).toBe(201);
      const s2 = FileStageDtoSchema.parse(await s2Res.json());

      const s3Res = await req(admin.cookie, 'POST', `${opsBase}/stages`, {
        key: 'temp',
        name: 'Temporary',
        color: '#6b7280',
      });
      expect(s3Res.status).toBe(201);
      const s3 = FileStageDtoSchema.parse(await s3Res.json());

      expect(
        (await req(admin.cookie, 'PATCH', `${opsBase}/stages/${s1.id}`, { name: 'Doc Intake' }))
          .status,
      ).toBe(200);
      expect((await req(admin.cookie, 'DELETE', `${opsBase}/stages/${s3.id}`)).status).toBe(200);
      expect(
        (await req(admin.cookie, 'PUT', `${opsBase}/stages/reorder`, { stageIds: [s2.id, s1.id] }))
          .status,
      ).toBe(200);
      expect(
        (
          await req(admin.cookie, 'PUT', `${opsBase}/transitions`, {
            transitions: [{ fromStageId: s1.id, toStageId: s2.id }],
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await req(admin.cookie, 'PUT', `${opsBase}/stages/${s2.id}/required-fields`, {
            fieldKeys: ['bl_number'],
          })
        ).status,
      ).toBe(200);

      const wfRes = await req(admin.cookie, 'GET', `${opsBase}/workflow`);
      expect(wfRes.status).toBe(200);
      const wf = FileWorkflowDtoSchema.parse(await wfRes.json());
      expect(wf.stages.map((s) => s.id)).toEqual([s2.id, s1.id]);
      expect(wf.transitions).toHaveLength(1);
      expect(wf.requiredFields.map((r) => r.fieldKey)).toEqual(['bl_number']);

      // 2. Expense categories
      const expBase = `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/expense-categories`;
      const cat1Res = await req(admin.cookie, 'POST', expBase, {
        name: 'Port Duty',
        token: 'PORT_DUTY',
      });
      expect(cat1Res.status).toBe(201);
      const cat1 = ExpenseCategoryDtoSchema.parse(await cat1Res.json());

      const cat2Res = await req(admin.cookie, 'POST', expBase, {
        name: 'Old Fee',
        token: 'OLD_FEE',
      });
      expect(cat2Res.status).toBe(201);
      const cat2 = ExpenseCategoryDtoSchema.parse(await cat2Res.json());

      expect(
        (await req(admin.cookie, 'PATCH', `${expBase}/${cat1.id}`, { name: 'Customs Port Duty' }))
          .status,
      ).toBe(200);
      expect((await req(admin.cookie, 'POST', `${expBase}/${cat2.id}/archive`)).status).toBe(200);

      const catListRes = await req(admin.cookie, 'GET', expBase);
      expect(catListRes.status).toBe(200);
      expect(ExpenseCategoryListDtoSchema.parse(await catListRes.json()).items).toHaveLength(2);

      // 3. Payment methods
      const pmBase = `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/finances/payment-methods`;
      const pmInitialRes = await req(admin.cookie, 'GET', pmBase);
      expect(pmInitialRes.status).toBe(200);
      const initialMethods = PaymentMethodListDtoSchema.parse(await pmInitialRes.json()).items;

      const pmCreateRes = await req(admin.cookie, 'POST', pmBase, { name: 'Wire Transfer' });
      expect(pmCreateRes.status).toBe(201);
      const createdPm = PaymentMethodDtoSchema.parse(await pmCreateRes.json());

      const pmRenameRes = await req(admin.cookie, 'PATCH', `${pmBase}/${createdPm.id}`, {
        name: 'SWIFT Wire',
      });
      expect(pmRenameRes.status).toBe(200);
      expect(PaymentMethodDtoSchema.parse(await pmRenameRes.json()).name).toBe('SWIFT Wire');

      const allIds = [createdPm.id, ...initialMethods.map((m) => m.id)];
      const pmReorderRes = await req(admin.cookie, 'POST', `${pmBase}/reorder`, { ids: allIds });
      expect(pmReorderRes.status).toBe(200);
      expect(
        PaymentMethodListDtoSchema.parse(await pmReorderRes.json()).items.map((m) => m.id),
      ).toEqual(allIds);

      const pmArchiveRes = await req(admin.cookie, 'POST', `${pmBase}/${createdPm.id}/archive`);
      expect(pmArchiveRes.status).toBe(200);
      expect(PaymentMethodDtoSchema.parse(await pmArchiveRes.json()).status).toBe('archived');

      // Audit log check for platform mutations across stages, categories, payment methods
      for (const targetId of [s1.id, cat1.id, createdPm.id]) {
        const logs = await harness.container.db
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.targetId, targetId));
        expect(logs.length).toBeGreaterThanOrEqual(1);
        for (const log of logs) {
          expect(log.scopeType).toBe('platform');
          expect(log.actorUserId).toBe(admin.userId);
          expect(log.metadata).not.toHaveProperty('actorMembershipId');
        }
      }

      // Enable modules and verify client office routes see everything created by platform
      await enableModule(tenant.id, office.id, 'ops_files');
      await enableModule(tenant.id, office.id, 'expenses');
      await enableModule(tenant.id, office.id, 'finances');

      const clientWf = await req(
        owner.cookie,
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/modules/ops_files/workflow`,
      );
      expect(clientWf.status).toBe(200);
      expect(FileWorkflowDtoSchema.parse(await clientWf.json()).stages.map((s) => s.id)).toEqual([
        s2.id,
        s1.id,
      ]);

      const clientCats = await req(
        owner.cookie,
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/expense-categories`,
      );
      expect(clientCats.status).toBe(200);
      expect(
        ExpenseCategoryListDtoSchema.parse(await clientCats.json()).items.map((c) => c.id),
      ).toContain(cat1.id);

      const clientPms = await req(
        owner.cookie,
        'GET',
        `/api/v1/tenants/${tenant.id}/offices/${office.id}/finances/payment-methods`,
      );
      expect(clientPms.status).toBe(200);
      expect(
        PaymentMethodListDtoSchema.parse(await clientPms.json()).items.map((m) => m.id),
      ).toEqual(allIds);
    });
  });

  describe('edge cases', () => {
    it('returns 409 STALE_LOCK_VERSION when platform and client edit the same invoice template draft concurrently', async () => {
      const admin = await seedSuperAdmin();
      const { tenant, office, owner } = await seedTenantOffice('conflict');

      await grantOnly(tenant.id, office.id, 'invoice_templates');
      await enableModule(tenant.id, office.id, 'office_config');
      await enableModule(tenant.id, office.id, 'invoice_templates');

      const platformBase = `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}/invoice-templates`;
      const clientBase = `/api/v1/tenants/${tenant.id}/offices/${office.id}/invoice-templates`;

      const createRes = await req(admin.cookie, 'POST', platformBase, {
        kind: 'general',
        name: 'Shared Draft',
        code: 'SHR',
      });
      expect(createRes.status).toBe(201);
      const created = InvoiceTemplateDtoSchema.parse(await createRes.json());

      // Platform edits at lockVersion 0 -> bumps to 1
      const platformEdit = await req(admin.cookie, 'PUT', `${platformBase}/${created.id}/draft`, {
        lockVersion: 0,
        document: {
          ...created.document,
          grandTotal: { ...created.document.grandTotal, label: 'Platform Total' },
        },
      });
      expect(platformEdit.status).toBe(200);

      // Client tries to save using stale lockVersion 0 -> 409 STALE_LOCK_VERSION
      const clientStale = await req(owner.cookie, 'PUT', `${clientBase}/${created.id}/draft`, {
        lockVersion: 0,
        document: {
          ...created.document,
          grandTotal: { ...created.document.grandTotal, label: 'Client Total' },
        },
      });
      await expectError(clientStale, 409, 'STALE_LOCK_VERSION');

      // Client reloads (lockVersion 1) and saves -> bumps to 2
      const clientEdit = await req(owner.cookie, 'PUT', `${clientBase}/${created.id}/draft`, {
        lockVersion: 1,
        document: {
          ...created.document,
          grandTotal: { ...created.document.grandTotal, label: 'Client Total v2' },
        },
      });
      expect(clientEdit.status).toBe(200);

      // Platform tries to save using stale lockVersion 1 -> 409 STALE_LOCK_VERSION
      const platformStale = await req(admin.cookie, 'PUT', `${platformBase}/${created.id}/draft`, {
        lockVersion: 1,
        document: {
          ...created.document,
          grandTotal: { ...created.document.grandTotal, label: 'Platform Total v2' },
        },
      });
      await expectError(platformStale, 409, 'STALE_LOCK_VERSION');
    });
  });

  describe('error cases', () => {
    it('returns 403 MODULE_NOT_GRANTED when a module is not granted to the office', async () => {
      const admin = await seedSuperAdmin();
      const { tenant, office } = await seedTenantOffice('ungranted');

      const base = `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}`;
      const paths = [
        `${base}/invoice-templates`,
        `${base}/modules/ops_files/workflow`,
        `${base}/expense-categories`,
        `${base}/finances/payment-methods`,
      ];

      for (const path of paths) {
        const res = await req(admin.cookie, 'GET', path);
        await expectError(res, 403, 'MODULE_NOT_GRANTED');
      }
    });

    it('returns 404 OFFICE_NOT_FOUND when tenantId and officeId do not match', async () => {
      const admin = await seedSuperAdmin();
      const { tenant: tenantA } = await seedTenantOffice('tenant-a');
      const { tenant: tenantB, office: officeB } = await seedTenantOffice('tenant-b');

      await grantOnly(tenantB.id, officeB.id, 'invoice_templates');
      await grantOnly(tenantB.id, officeB.id, 'ops_files');
      await grantOnly(tenantB.id, officeB.id, 'expenses');
      await grantOnly(tenantB.id, officeB.id, 'finances');

      const mismatchedBase = `/api/v1/platform/tenants/${tenantA.id}/offices/${officeB.id}`;
      const paths = [
        `${mismatchedBase}/invoice-templates`,
        `${mismatchedBase}/modules/ops_files/workflow`,
        `${mismatchedBase}/expense-categories`,
        `${mismatchedBase}/finances/payment-methods`,
      ];

      for (const path of paths) {
        const res = await req(admin.cookie, 'GET', path);
        await expectError(res, 404, 'OFFICE_NOT_FOUND');
      }
    });

    it('returns 401 for unauthenticated callers and 403 for customer accounts on every platform setup route', async () => {
      const { tenant, office, owner } = await seedTenantOffice('customer-blocked');
      await grantOnly(tenant.id, office.id, 'invoice_templates');
      await grantOnly(tenant.id, office.id, 'ops_files');
      await grantOnly(tenant.id, office.id, 'expenses');
      await grantOnly(tenant.id, office.id, 'finances');

      const base = `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}`;
      const dummyId = '01950000-0000-7000-8000-000000000001';
      const endpoints: readonly [Method, string, unknown?][] = [
        ['GET', `${base}/invoice-templates`],
        ['POST', `${base}/invoice-templates`, { kind: 'general', name: 'X', code: 'X' }],
        ['GET', `${base}/invoice-templates/${dummyId}`],
        ['PATCH', `${base}/invoice-templates/${dummyId}`, { name: 'Y' }],
        ['PUT', `${base}/invoice-templates/${dummyId}/draft`, {}],
        ['POST', `${base}/invoice-templates/${dummyId}/publish`, { lockVersion: 1 }],
        ['GET', `${base}/invoice-templates/${dummyId}/versions`],
        ['GET', `${base}/invoice-templates/${dummyId}/versions/1`],
        ['PUT', `${base}/invoice-templates/${dummyId}/numbering`, {}],
        ['GET', `${base}/invoice-templates/${dummyId}/numbering/preview`],
        ['POST', `${base}/invoice-templates/${dummyId}/archive`],
        ['POST', `${base}/invoice-templates/${dummyId}/restore`],
        ['GET', `${base}/modules/ops_files/workflow`],
        ['POST', `${base}/modules/ops_files/stages`, { key: 'a', name: 'A', color: '#000000' }],
        ['PATCH', `${base}/modules/ops_files/stages/${dummyId}`, { name: 'B' }],
        ['PUT', `${base}/modules/ops_files/stages/reorder`, { stageIds: [] }],
        ['DELETE', `${base}/modules/ops_files/stages/${dummyId}`],
        ['PUT', `${base}/modules/ops_files/transitions`, { transitions: [] }],
        ['PUT', `${base}/modules/ops_files/stages/${dummyId}/required-fields`, { fieldKeys: [] }],
        ['GET', `${base}/expense-categories`],
        ['POST', `${base}/expense-categories`, { name: 'Fuel', token: 'FUEL' }],
        ['PATCH', `${base}/expense-categories/${dummyId}`, { name: 'Fuel 2' }],
        ['POST', `${base}/expense-categories/${dummyId}/archive`],
        ['GET', `${base}/finances/payment-methods`],
        ['POST', `${base}/finances/payment-methods`, { name: 'Wire' }],
        ['POST', `${base}/finances/payment-methods/reorder`, { ids: [] }],
        ['PATCH', `${base}/finances/payment-methods/${dummyId}`, { name: 'Wire 2' }],
        ['POST', `${base}/finances/payment-methods/${dummyId}/archive`],
      ];

      for (const [method, path, body] of endpoints) {
        expect((await req('', method, path, body)).status).toBe(401);
        const customerRes = await req(owner.cookie, method, path, body);
        await expectError(customerRes, 403, 'FORBIDDEN');
      }
    });

    it('allows GET routes and denies all write routes with 403 for a read-only platform admin', async () => {
      const superAdmin = await seedSuperAdmin();
      const reader = await seedPlatformAdmin();
      const { tenant, office } = await seedTenantOffice('readonly');

      await grantOnly(tenant.id, office.id, 'invoice_templates');
      await grantOnly(tenant.id, office.id, 'ops_files');
      await grantOnly(tenant.id, office.id, 'expenses');
      await grantOnly(tenant.id, office.id, 'finances');

      const base = `/api/v1/platform/tenants/${tenant.id}/offices/${office.id}`;

      // Seed one published template so all GET endpoints return 200
      const tplRes = await req(superAdmin.cookie, 'POST', `${base}/invoice-templates`, {
        kind: 'general',
        name: 'Readable',
        code: 'RD',
      });
      const tpl = InvoiceTemplateDtoSchema.parse(await tplRes.json());
      await req(superAdmin.cookie, 'POST', `${base}/invoice-templates/${tpl.id}/publish`, {
        lockVersion: tpl.lockVersion,
      });

      // Restrict reader to PLATFORM_OFFICE_MODULE_READ only while keeping real authz checks
      const realAuthorize = harness.container.authorizationEngine.authorize.bind(
        harness.container.authorizationEngine,
      );
      const spy = vi
        .spyOn(harness.container.authorizationEngine, 'authorize')
        .mockImplementation(async (input) => {
          const actorUserId = input.actor
            ? input.actor.kind === 'universal_user'
              ? input.actor.identity.userId
              : null
            : (input.identity?.userId ?? null);
          if (
            actorUserId === reader.userId &&
            input.permission !== PERMISSIONS.PLATFORM_OFFICE_MODULE_READ
          ) {
            throw new ForbiddenError('FORBIDDEN', 'Read-only platform admin');
          }
          return realAuthorize(input);
        });

      const dummyId = '01950000-0000-7000-8000-000000000001';

      try {
        const readPaths = [
          `${base}/invoice-templates`,
          `${base}/invoice-templates/${tpl.id}`,
          `${base}/invoice-templates/${tpl.id}/versions`,
          `${base}/invoice-templates/${tpl.id}/versions/1`,
          `${base}/invoice-templates/${tpl.id}/numbering/preview`,
          `${base}/modules/ops_files/workflow`,
          `${base}/expense-categories`,
          `${base}/finances/payment-methods`,
        ];
        for (const path of readPaths) {
          expect((await req(reader.cookie, 'GET', path)).status).toBe(200);
        }

        const writeEndpoints: readonly [Method, string, unknown?][] = [
          ['POST', `${base}/invoice-templates`, { kind: 'general', name: 'X', code: 'X' }],
          ['PATCH', `${base}/invoice-templates/${tpl.id}`, { name: 'Y' }],
          ['PUT', `${base}/invoice-templates/${tpl.id}/draft`, {}],
          ['POST', `${base}/invoice-templates/${tpl.id}/publish`, { lockVersion: 0 }],
          ['PUT', `${base}/invoice-templates/${tpl.id}/numbering`, {}],
          ['POST', `${base}/invoice-templates/${tpl.id}/archive`],
          ['POST', `${base}/invoice-templates/${tpl.id}/restore`],
          ['POST', `${base}/modules/ops_files/stages`, { key: 'a', name: 'A', color: '#000000' }],
          ['PATCH', `${base}/modules/ops_files/stages/${dummyId}`, { name: 'B' }],
          ['PUT', `${base}/modules/ops_files/stages/reorder`, { stageIds: [] }],
          ['DELETE', `${base}/modules/ops_files/stages/${dummyId}`],
          ['PUT', `${base}/modules/ops_files/transitions`, { transitions: [] }],
          ['PUT', `${base}/modules/ops_files/stages/${dummyId}/required-fields`, { fieldKeys: [] }],
          ['POST', `${base}/expense-categories`, { name: 'Fuel', token: 'FUEL' }],
          ['PATCH', `${base}/expense-categories/${dummyId}`, { name: 'Fuel 2' }],
          ['POST', `${base}/expense-categories/${dummyId}/archive`],
          ['POST', `${base}/finances/payment-methods`, { name: 'Wire' }],
          ['POST', `${base}/finances/payment-methods/reorder`, { ids: [] }],
          ['PATCH', `${base}/finances/payment-methods/${dummyId}`, { name: 'Wire 2' }],
          ['POST', `${base}/finances/payment-methods/${dummyId}/archive`],
        ];

        for (const [method, path, body] of writeEndpoints) {
          const res = await req(reader.cookie, method, path, body);
          await expectError(res, 403, 'FORBIDDEN');
        }
      } finally {
        spy.mockRestore();
      }
    });
  });
});
