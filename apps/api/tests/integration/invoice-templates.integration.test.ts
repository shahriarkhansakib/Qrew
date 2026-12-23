import {
  ApiErrorSchema,
  InvoiceNumberPreviewDtoSchema,
  InvoiceTemplateDtoSchema,
  InvoiceTemplateListDtoSchema,
  InvoiceTemplateVersionDtoSchema,
  InvoiceTemplateVersionListDtoSchema,
} from '@qrew/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DrizzleUnitOfWork } from '../../src/db/client.js';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { generateId } from '../../src/shared/id.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';
type Template = ReturnType<typeof InvoiceTemplateDtoSchema.parse>;

describe('Invoice templates', () => {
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

  async function request(cookie: string, method: Method, path: string, body?: unknown) {
    return harness.app.request(path, {
      method,
      headers: {
        cookie,
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function expectError(res: Response, status: number, code: string) {
    const { error } = ApiErrorSchema.parse(await res.json());
    expect({ status: res.status, code: error.code }).toEqual({ status, code });
    return error;
  }

  async function seed(options: { enableTemplates?: boolean; slug?: string } = {}) {
    const slug = options.slug ?? 'acme';
    const { authzRepo, tenancyRepo, userDirectory, passwordHasher, officeModuleRepo } =
      harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: slug, slug });
    const [north, south] = await Promise.all(
      ['north', 'south'].map((office) =>
        tenancyRepo.insertOffice({ tenantId: tenant.id, name: office, slug: office }),
      ),
    );
    if (!north || !south) throw new Error('offices were not seeded');
    await harness.container.db
      .insert(officeSettings)
      .values(
        [north, south].map((o) => ({ tenantId: tenant.id, officeId: o.id, currency: 'BDT' })),
      );

    const email = `owner@${slug}.test`;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name: 'Owner',
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    const ownerMembership = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: asUserId(user.id),
      email,
      name: 'Owner',
      roleId: roles.tenant_owner,
    });
    for (const officeItem of [north, south]) {
      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: officeItem.id,
        membershipId: ownerMembership.id,
        roleId: roles.office_owner,
      });
    }
    const signIn = await request('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    expect(signIn.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(signIn);

    const modules = ['office_config', 'invoices'] as const;
    for (const { id } of [north, south]) {
      for (const moduleKey of [
        ...modules,
        ...((options.enableTemplates ?? true) ? (['invoice_templates'] as const) : []),
      ]) {
        await officeModuleRepo.enableModule({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(id),
          moduleKey,
          enabledBy: null,
        });
      }
    }

    const base = (officeId: string) =>
      `/api/v1/tenants/${tenant.id}/offices/${officeId}/invoice-templates`;
    return {
      roles,
      tenant,
      north,
      cookie: jar.toHeader(),
      url: base(north.id),
      southUrl: base(south.id),
    };
  }
  type Seeded = Awaited<ReturnType<typeof seed>>;

  /** An office member of north who holds only these permissions. */
  async function seedMember(seeded: Seeded, key: string, permissions: readonly string[]) {
    const { authzRepo, tenancyRepo } = harness.container;
    const role = await authzRepo.insertCustomRole({
      tenantId: asTenantId(seeded.tenant.id),
      officeId: asOfficeId(seeded.north.id),
      scopeType: 'office',
      key,
      name: key,
      permissions,
    });
    const membership = await tenancyRepo.insertMembership({
      tenantId: seeded.tenant.id,
      userId: null,
      email: `${key}@acme.test`,
      name: key,
      roleId: null,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: seeded.tenant.id,
      officeId: seeded.north.id,
      membershipId: membership.id,
      roleId: role.id,
    });
    const token = `member-${key}-${Date.now()}`;
    await tenancyRepo.insertMemberSession({
      tenantId: seeded.tenant.id,
      membershipId: membership.id,
      tokenHash: hashMemberToken(token),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    return `qrew_member_session=${token}`;
  }

  async function templateFrom(res: Response, status = 200): Promise<Template> {
    const json = await res.json();
    expect({ status: res.status, json }).toMatchObject({ status });
    return InvoiceTemplateDtoSchema.parse(json);
  }

  async function createTemplate(seeded: Seeded, code: string, sourceTemplateId?: string) {
    const res = await request(seeded.cookie, 'POST', seeded.url, {
      name: `Template ${code}`,
      code,
      ...(sourceTemplateId ? { sourceTemplateId } : {}),
    });
    return templateFrom(res, 201);
  }

  /** The draft with one more row of `quantity` x 100. */
  function withRow(template: Template, quantity: string): Template['document'] {
    const document = structuredClone(template.document);
    const [, , quantityColumn, rateColumn] = document.columns;
    if (!quantityColumn || !rateColumn) throw new Error('unexpected columns');
    document.sections[0]?.rows.push({
      id: generateId(),
      origin: 'template',
      locked: false,
      cells: { [quantityColumn.id]: quantity, [rateColumn.id]: '100' },
      formula: null,
    });
    return document;
  }

  async function saveDraft(
    seeded: Seeded,
    template: Template,
    document: Template['document'],
    cookie = seeded.cookie,
  ) {
    return request(cookie, 'PUT', `${seeded.url}/${template.id}/draft`, {
      lockVersion: template.lockVersion,
      document,
    });
  }

  async function publish(seeded: Seeded, template: Template) {
    return request(seeded.cookie, 'POST', `${seeded.url}/${template.id}/publish`, {
      lockVersion: template.lockVersion,
    });
  }

  async function auditActions(seeded: Seeded, targetId: string): Promise<string[]> {
    const logs = await harness.container.authzRepo.listAuditLogs({
      tenantId: asTenantId(seeded.tenant.id),
      officeId: asOfficeId(seeded.north.id),
    });
    return logs.filter((l) => l.targetId === targetId).map((l) => l.action);
  }

  describe('happy paths', () => {
    it('creates, edits and publishes twice; version 1 reads back unchanged', async () => {
      const seeded = await seed();
      const created = await createTemplate(seeded, 'INV');
      expect(created).toMatchObject({ latestVersionNo: 0, isDefault: false, problems: [] });
      expect(created.document.sections[0]?.title).toBe('Section 1');

      const first = await templateFrom(await saveDraft(seeded, created, withRow(created, '1')));
      expect(first.lockVersion).toBe(1);
      const v1 = await publish(seeded, first);
      expect(v1.status).toBe(201);
      const version1 = InvoiceTemplateVersionDtoSchema.parse(await v1.json());

      const second = await templateFrom(await saveDraft(seeded, first, withRow(first, '2')));
      expect(second).toMatchObject({ isDefault: true, latestVersionNo: 1 });
      expect((await publish(seeded, second)).status).toBe(201);

      const reread = await request(seeded.cookie, 'GET', `${seeded.url}/${created.id}/versions/1`);
      expect(InvoiceTemplateVersionDtoSchema.parse(await reread.json())).toEqual(version1);
      const list = await request(seeded.cookie, 'GET', `${seeded.url}/${created.id}/versions`);
      expect(
        InvoiceTemplateVersionListDtoSchema.parse(await list.json()).items.map((v) => v.versionNo),
      ).toEqual([2, 1]);
      const all = await request(seeded.cookie, 'GET', seeded.url);
      expect(InvoiceTemplateListDtoSchema.parse(await all.json()).items).toHaveLength(1);

      expect(await auditActions(seeded, created.id)).toEqual(
        expect.arrayContaining([
          'office.invoice_template.create',
          'office.invoice_template.update_draft',
          'office.invoice_template.publish',
        ]),
      );
    });

    it('duplicates a document under new ids, with its own counters', async () => {
      const seeded = await seed();
      const created = await createTemplate(seeded, 'INV');
      const source = await templateFrom(await saveDraft(seeded, created, withRow(created, '3')));
      const copy = await createTemplate(seeded, 'QUO', source.id);

      expect(copy.document.sections[0]?.rows).toHaveLength(1);
      expect(copy.document.sections[0]?.rows[0]?.id).not.toBe(
        source.document.sections[0]?.rows[0]?.id,
      );
      expect(copy.problems).toEqual([]);

      await new DrizzleUnitOfWork(harness.container.db).execute((tx) =>
        harness.container.numbering.take(
          { tenantId: seeded.tenant.id, officeId: seeded.north.id },
          { scope: `invoice_template:${source.id}:draft`, format: 'X-{SEQ}' },
          tx,
        ),
      );
      const preview = async (id: string) => {
        const res = await request(seeded.cookie, 'GET', `${seeded.url}/${id}/numbering/preview`);
        return InvoiceNumberPreviewDtoSchema.parse(await res.json());
      };
      const year = new Date().getUTCFullYear();
      expect(await preview(source.id)).toEqual({
        draft: 'DRAFT-INV-0002',
        issued: `INV-${year}-0001`,
      });
      expect((await preview(copy.id)).draft).toBe('DRAFT-QUO-0001');
      // Looking again takes nothing.
      expect((await preview(copy.id)).draft).toBe('DRAFT-QUO-0001');
    });

    it('moves the default, clears it on archive and restores without it', async () => {
      const seeded = await seed();
      const a = await createTemplate(seeded, 'AAA');
      const b = await createTemplate(seeded, 'BBB');
      await expectError(
        await request(seeded.cookie, 'PATCH', `${seeded.url}/${b.id}`, { isDefault: true }),
        409,
        'TEMPLATE_NOT_PUBLISHED',
      );
      expect((await publish(seeded, a)).status).toBe(201);
      expect((await publish(seeded, b)).status).toBe(201);
      const get = async (id: string) =>
        templateFrom(await request(seeded.cookie, 'GET', `${seeded.url}/${id}`));
      expect((await get(a.id)).isDefault).toBe(true);
      expect((await get(b.id)).isDefault).toBe(false);

      await templateFrom(
        await request(seeded.cookie, 'PATCH', `${seeded.url}/${b.id}`, {
          isDefault: true,
          defaultDueDays: 7,
        }),
      );
      expect((await get(a.id)).isDefault).toBe(false);

      const archived = await templateFrom(
        await request(seeded.cookie, 'POST', `${seeded.url}/${b.id}/archive`),
      );
      expect(archived).toMatchObject({ status: 'archived', isDefault: false });
      await expectError(await saveDraft(seeded, b, withRow(b, '1')), 409, 'RECORD_ARCHIVED');
      await expectError(await publish(seeded, b), 409, 'RECORD_ARCHIVED');
      const restored = await templateFrom(
        await request(seeded.cookie, 'POST', `${seeded.url}/${b.id}/restore`),
      );
      expect(restored).toMatchObject({ status: 'active', isDefault: false });
      expect(await auditActions(seeded, b.id)).toEqual(
        expect.arrayContaining([
          'office.invoice_template.update',
          'office.invoice_template.archive',
          'office.invoice_template.restore',
        ]),
      );
    });
  });

  describe('edge cases', () => {
    it('saves a draft with a broken formula but does not publish it', async () => {
      const seeded = await seed();
      const created = await createTemplate(seeded, 'INV');
      const document = structuredClone(created.document);
      document.grandTotal.formula = `{{$tok:${generateId()}}} + 1`;

      const saved = await templateFrom(await saveDraft(seeded, created, document));
      expect(saved.problems).toEqual([
        expect.objectContaining({ location: { kind: 'grandTotal' } }),
      ]);
      const error = await expectError(await publish(seeded, saved), 422, 'VALIDATION_ERROR');
      expect(error.details).toEqual([expect.objectContaining({ field: 'grandTotal' })]);
    });

    it('does not publish an unchanged draft, and writes nothing for an unchanged save', async () => {
      const seeded = await seed();
      const created = await createTemplate(seeded, 'INV');
      expect((await publish(seeded, created)).status).toBe(201);
      await expectError(await publish(seeded, created), 409, 'NOTHING_TO_PUBLISH');

      const same = await templateFrom(await saveDraft(seeded, created, created.document));
      expect(same.lockVersion).toBe(0);
      expect(await auditActions(seeded, created.id)).not.toContain(
        'office.invoice_template.update_draft',
      );
    });

    it('lets each editor change only their own part', async () => {
      const seeded = await seed();
      const created = await createTemplate(seeded, 'INV');
      const headerEditor = await seedMember(seeded, 'header_editor', [
        'office.invoice_template.read',
        'office.invoice_template.header_fields',
      ]);
      await expectError(
        await saveDraft(seeded, created, withRow(created, '1'), headerEditor),
        403,
        'FORBIDDEN',
      );
      const reader = await templateFrom(
        await request(headerEditor, 'GET', `${seeded.url}/${created.id}`),
      );
      expect(reader.lockVersion).toBe(0);
      expect(reader.document.sections[0]?.rows).toEqual([]);

      const document = structuredClone(created.document);
      document.header.cells.push({
        id: generateId(),
        row: 0,
        col: 0,
        rowspan: 1,
        colspan: 1,
        label: 'Office',
        source: { kind: 'text', text: 'Dhaka' },
      });
      const saved = await templateFrom(await saveDraft(seeded, created, document, headerEditor));
      expect(saved.lockVersion).toBe(1);
      await expectError(
        await request(headerEditor, 'PATCH', `${seeded.url}/${created.id}`, { name: 'x' }),
        403,
        'FORBIDDEN',
      );
    });

    it('allows clearing or renaming section titles and preserves them on duplicate', async () => {
      const seeded = await seed();
      const created = await createTemplate(seeded, 'INV');
      expect(created.document.sections[0]?.title).toBe('Section 1');

      const clearedDoc = structuredClone(created.document);
      if (clearedDoc.sections[0]) clearedDoc.sections[0].title = '';
      const cleared = await templateFrom(await saveDraft(seeded, created, clearedDoc));
      expect(cleared.document.sections[0]?.title).toBe('');

      const duplicate = await createTemplate(seeded, 'INV_COPY', cleared.id);
      expect(duplicate.document.sections[0]?.title).toBe('');

      const renamedDoc = structuredClone(duplicate.document);
      if (renamedDoc.sections[0]) renamedDoc.sections[0].title = 'Labor & Materials';
      const renamed = await templateFrom(await saveDraft(seeded, duplicate, renamedDoc));
      expect(renamed.document.sections[0]?.title).toBe('Labor & Materials');
    });
  });

  describe('concurrency', () => {
    const statuses = async (requests: Promise<Response>[]) =>
      (await Promise.all(requests)).map((r) => r.status).sort();

    it('lists templates for a member who only creates invoices, but opens none', async () => {
      const seeded = await seed();
      const template = await createTemplate(seeded, 'INV');
      const clerk = await seedMember(seeded, 'clerk', ['office.invoice.general.create']);
      const list = await request(clerk, 'GET', seeded.url);
      expect(list.status).toBe(200);
      const { items } = (await list.json()) as { items: { id: string }[] };
      expect(items.map((item) => item.id)).toEqual([template.id]);
      await expectError(
        await request(clerk, 'GET', `${seeded.url}/${template.id}`),
        403,
        'FORBIDDEN',
      );
    });

    it('lets one of two racing saves, publishes and creates win', async () => {
      const seeded = await seed();
      const created = await createTemplate(seeded, 'INV');
      expect(
        await statuses(['1', '2'].map((q) => saveDraft(seeded, created, withRow(created, q)))),
      ).toEqual([200, 409]);

      const saved = await templateFrom(
        await request(seeded.cookie, 'GET', `${seeded.url}/${created.id}`),
      );
      expect(await statuses([publish(seeded, saved), publish(seeded, saved)])).toEqual([201, 409]);

      const create = () =>
        request(seeded.cookie, 'POST', seeded.url, { name: 'Twin', code: 'TWIN' });
      expect(await statuses([create(), create()])).toEqual([201, 409]);
    });

    it('saves more drafts at once than the pool has connections', async () => {
      const seeded = await seed();
      const templates: Template[] = [];
      for (let i = 0; i < 14; i += 1) {
        templates.push(await createTemplate(seeded, `T${i}`));
      }
      expect(await statuses(templates.map((t) => saveDraft(seeded, t, withRow(t, '1'))))).toEqual(
        templates.map(() => 200),
      );
    });
  });

  describe('errors', () => {
    it('refuses a stale lock version', async () => {
      const seeded = await seed();
      const created = await createTemplate(seeded, 'INV');
      await templateFrom(await saveDraft(seeded, created, withRow(created, '1')));
      await expectError(
        await saveDraft(seeded, created, withRow(created, '2')),
        409,
        'STALE_LOCK_VERSION',
      );
      await expectError(await publish(seeded, created), 409, 'STALE_LOCK_VERSION');
    });

    it('refuses a taken code and colliding number formats, archived templates included', async () => {
      const seeded = await seed();
      const a = await createTemplate(seeded, 'INV');
      const b = await createTemplate(seeded, 'QUO');
      await expectError(
        await request(seeded.cookie, 'POST', seeded.url, { name: 'Again', code: 'inv' }),
        409,
        'TEMPLATE_CODE_TAKEN',
      );
      await expectError(
        await request(seeded.cookie, 'PATCH', `${seeded.url}/${b.id}`, { code: 'INV' }),
        409,
        'TEMPLATE_CODE_TAKEN',
      );
      await request(seeded.cookie, 'POST', `${seeded.url}/${a.id}/archive`);

      const numbering = (format: string) => ({
        draft: { format: 'D-{PREFIX}-{SEQ:4}', resetPeriod: 'never' },
        issued: { format, resetPeriod: 'never' },
      });
      const put = (format: string) =>
        request(seeded.cookie, 'PUT', `${seeded.url}/${b.id}/numbering`, numbering(format));
      await expectError(await put('INV-2026-{SEQ:4}'), 409, 'INVOICE_NUMBER_FORMAT_CONFLICT');
      await expectError(await put('{FILE_NO}-{SEQ}'), 422, 'VALIDATION_ERROR');
      const saved = await templateFrom(await put('Q/{SEQ:5}'));
      expect(saved.numbering.issued.format).toBe('Q/{SEQ:5}');
      expect(await auditActions(seeded, b.id)).toContain('office.invoice_template.numbering');
    });

    it('answers 404 for a template of another office, on reads and writes', async () => {
      const seeded = await seed();
      const created = await createTemplate(seeded, 'INV');
      const other = `${seeded.southUrl}/${created.id}`;
      const code = 'INVOICE_TEMPLATE_NOT_FOUND';
      const lock = { lockVersion: 0 };
      await expectError(await request(seeded.cookie, 'GET', other), 404, code);
      await expectError(await request(seeded.cookie, 'GET', `${other}/versions`), 404, code);
      await expectError(
        await request(seeded.cookie, 'PUT', `${other}/draft`, {
          ...lock,
          document: created.document,
        }),
        404,
        code,
      );
      await expectError(await request(seeded.cookie, 'POST', `${other}/publish`, lock), 404, code);
      await expectError(await request(seeded.cookie, 'POST', `${other}/archive`), 404, code);
      await expectError(await request(seeded.cookie, 'POST', `${other}/restore`), 404, code);
      await expectError(
        await request(seeded.cookie, 'PATCH', other, { name: 'Stolen' }),
        404,
        code,
      );
      await expectError(
        await request(seeded.cookie, 'PUT', `${other}/numbering`, created.numbering),
        404,
        code,
      );
      await expectError(
        await request(seeded.cookie, 'GET', `${other}/numbering/preview`),
        404,
        code,
      );
      await expectError(
        await request(seeded.cookie, 'GET', `${other}/versions/1`),
        404,
        'INVOICE_TEMPLATE_VERSION_NOT_FOUND',
      );
      await expectError(
        await request(seeded.cookie, 'POST', seeded.southUrl, {
          name: 'Stolen',
          code: 'S',
          sourceTemplateId: created.id,
        }),
        404,
        code,
      );
    });

    it('keeps tenants apart', async () => {
      const seeded = await seed();
      const created = await createTemplate(seeded, 'INV');
      const rival = await seed({ slug: 'rival' });

      await expectError(
        await request(rival.cookie, 'GET', `${seeded.url}/${created.id}`),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await request(rival.cookie, 'GET', `${rival.url}/${created.id}`),
        404,
        'INVOICE_TEMPLATE_NOT_FOUND',
      );
    });

    it('asks each route for its own permission', async () => {
      const seeded = await seed();
      const created = await createTemplate(seeded, 'INV');
      const one = `${seeded.url}/${created.id}`;
      const reader = await seedMember(seeded, 'reader', ['office.invoice_template.read']);
      const routes: [string, Method, string, unknown][] = [
        ['create', 'POST', seeded.url, { name: 'New', code: 'NEW' }],
        ['layout', 'PATCH', one, { name: 'Renamed' }],
        ['publish', 'POST', `${one}/publish`, { lockVersion: 0 }],
        ['numbering', 'PUT', `${one}/numbering`, created.numbering],
        ['numbering', 'GET', `${one}/numbering/preview`, undefined],
        ['archive', 'POST', `${one}/archive`, undefined],
        ['archive', 'POST', `${one}/restore`, undefined],
      ];
      for (const [index, [key, method, path, body]] of routes.entries()) {
        await expectError(await request(reader, method, path, body), 403, 'FORBIDDEN');
        const holder = await seedMember(seeded, `holder_${index}`, [
          `office.invoice_template.${key}`,
        ]);
        const allowed = await request(holder, method, path, body);
        expect([method, path, allowed.ok]).toEqual([method, path, true]);
      }
    });

    it('refuses other kinds, and template work when the module is off', async () => {
      const seeded = await seed();
      await expectError(
        await request(seeded.cookie, 'POST', seeded.url, { name: 'F', code: 'F', kind: 'order' }),
        422,
        'VALIDATION_ERROR',
      );
      await harness.resetDatabase();
      const off = await seed({ enableTemplates: false });
      // Invoice staff still pick from the list; managing templates needs the module.
      expect((await request(off.cookie, 'GET', off.url)).status).toBe(200);
      await expectError(
        await request(off.cookie, 'POST', off.url, { name: 'F', code: 'F', kind: 'general' }),
        403,
        'MODULE_DISABLED',
      );
    });
  });
});
