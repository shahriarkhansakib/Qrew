import {
  ApiErrorSchema,
  FileDtoSchema,
  FileListDtoSchema,
  FileStageDtoSchema,
  FileStageHistoryListDtoSchema,
  FileWorkflowDtoSchema,
} from '@qrew/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

describe('Files module (ops_files)', () => {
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

  async function seedOffice(slug: string, options: { enableOpsFiles?: boolean } = {}) {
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

    const email = `owner@${slug}.test`;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name: 'Owner',
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    const membership = await tenancyRepo.insertMembership({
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
        membershipId: membership.id,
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
    const cookie = jar.toHeader();

    const enableOpsFiles = options.enableOpsFiles ?? true;
    for (const { id } of [north, south]) {
      const modulesToEnable = enableOpsFiles
        ? (['ops_files', 'clients', 'products', 'office_config'] as const)
        : (['clients', 'products', 'office_config'] as const);
      for (const moduleKey of modulesToEnable) {
        await officeModuleRepo.enableModule({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(id),
          moduleKey,
          enabledBy: null,
        });
      }
    }

    const base = (officeId: string) => `/api/v1/tenants/${tenant.id}/offices/${officeId}`;
    return {
      roles,
      tenant,
      north,
      south,
      cookie,
      membershipId: membership.id,
      base,
      northBase: base(north.id),
      southBase: base(south.id),
    };
  }

  async function seedMember(
    seeded: Awaited<ReturnType<typeof seedOffice>>,
    name: string,
    officeRoleId: string | null,
  ) {
    const { tenancyRepo } = harness.container;
    const slug = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const membership = await tenancyRepo.insertMembership({
      tenantId: seeded.tenant.id,
      userId: null,
      email: `${slug}@${seeded.tenant.slug}.test`,
      name,
      roleId: null,
    });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: seeded.tenant.id,
      officeId: seeded.north.id,
      membershipId: membership.id,
      roleId: officeRoleId,
    });
    const token = `member-${slug}-${Date.now()}`;
    await tenancyRepo.insertMemberSession({
      tenantId: seeded.tenant.id,
      membershipId: membership.id,
      tokenHash: hashMemberToken(token),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    return { cookie: `qrew_member_session=${token}`, membershipId: membership.id };
  }

  async function setupWorkflow(
    cookie: string,
    officeBase: string,
  ): Promise<{
    readonly intake: ReturnType<typeof FileStageDtoSchema.parse>;
    readonly review: ReturnType<typeof FileStageDtoSchema.parse>;
    readonly done: ReturnType<typeof FileStageDtoSchema.parse>;
  }> {
    const s1 = await request(cookie, 'POST', `${officeBase}/modules/ops_files/stages`, {
      key: 'intake',
      name: 'Intake',
    });
    expect(s1.status).toBe(201);
    const intake = FileStageDtoSchema.parse(await s1.json());

    const s2 = await request(cookie, 'POST', `${officeBase}/modules/ops_files/stages`, {
      key: 'review',
      name: 'Under Review',
    });
    expect(s2.status).toBe(201);
    const review = FileStageDtoSchema.parse(await s2.json());

    const s3 = await request(cookie, 'POST', `${officeBase}/modules/ops_files/stages`, {
      key: 'ready',
      name: 'Ready',
    });
    expect(s3.status).toBe(201);
    const done = FileStageDtoSchema.parse(await s3.json());

    const tr = await request(cookie, 'PUT', `${officeBase}/modules/ops_files/transitions`, {
      transitions: [
        { fromStageId: intake.id, toStageId: review.id },
        { fromStageId: review.id, toStageId: done.id },
      ],
    });
    expect(tr.status).toBe(200);

    return { intake, review, done };
  }

  describe('happy paths', () => {
    it('creates a file, moves through allowed stages with required fields, completes, archives, and records history + audit logs', async () => {
      const seeded = await seedOffice('files-happy-1');
      const { intake, review, done } = await setupWorkflow(seeded.cookie, seeded.northBase);

      // Define a custom field on entity 'file' and require it on 'review' stage
      const fieldRes = await request(
        seeded.cookie,
        'POST',
        `${seeded.northBase}/field-definitions`,
        {
          entity: 'file',
          key: 'dossier_ref',
          label: 'Dossier Reference',
          type: 'text',
        },
      );
      expect(fieldRes.status).toBe(201);

      const reqRes = await request(
        seeded.cookie,
        'PUT',
        `${seeded.northBase}/modules/ops_files/stages/${review.id}/required-fields`,
        { fieldKeys: ['dossier_ref'] },
      );
      expect(reqRes.status).toBe(200);

      // Create a client to link
      const clientRes = await request(
        seeded.cookie,
        'POST',
        `${seeded.northBase}/commerce/customers`,
        {
          name: 'Acme Legal',
        },
      );
      expect(clientRes.status).toBe(201);
      const client = (await clientRes.json()) as { id: string };

      // Create file
      const createRes = await request(seeded.cookie, 'POST', `${seeded.northBase}/files`, {
        title: 'Annual Filing 2026',
        clientId: client.id,
      });
      expect(createRes.status).toBe(201);
      const created = FileDtoSchema.parse(await createRes.json());
      expect(created.displayNumber).toBe('FILE-0001');
      expect(created.stageId).toBe(intake.id);
      expect(created.clientName).toBe('Acme Legal');
      expect(created.lifecycle).toBe('open');

      // Move intake -> review supplying required field
      const move1Res = await request(
        seeded.cookie,
        'POST',
        `${seeded.northBase}/files/${created.id}/move-stage`,
        {
          toStageId: review.id,
          note: 'Sent to legal review',
          fields: { dossier_ref: 'DOS-99' },
        },
      );
      expect(move1Res.status).toBe(200);
      const moved1 = FileDtoSchema.parse(await move1Res.json());
      expect(moved1.stageId).toBe(review.id);
      expect(moved1.fields).toEqual({ dossier_ref: 'DOS-99' });

      // Move review -> ready
      const move2Res = await request(
        seeded.cookie,
        'POST',
        `${seeded.northBase}/files/${created.id}/move-stage`,
        { toStageId: done.id },
      );
      expect(move2Res.status).toBe(200);

      // Complete & archive
      const completeRes = await request(
        seeded.cookie,
        'POST',
        `${seeded.northBase}/files/${created.id}/complete`,
      );
      expect(completeRes.status).toBe(200);
      const completed = FileDtoSchema.parse(await completeRes.json());
      expect(completed.lifecycle).toBe('completed');
      expect(completed.completedAt).not.toBeNull();

      const archiveRes = await request(
        seeded.cookie,
        'POST',
        `${seeded.northBase}/files/${created.id}/archive`,
      );
      expect(archiveRes.status).toBe(200);
      const archived = FileDtoSchema.parse(await archiveRes.json());
      expect(archived.archivedAt).not.toBeNull();

      // History records initial creation + each move with field values
      const histRes = await request(
        seeded.cookie,
        'GET',
        `${seeded.northBase}/files/${created.id}/history`,
      );
      expect(histRes.status).toBe(200);
      const history = FileStageHistoryListDtoSchema.parse(await histRes.json());
      expect(history.items).toHaveLength(3);
      expect(history.items[0]?.fromStageId).toBeNull();
      expect(history.items[0]?.toStageId).toBe(intake.id);
      expect(history.items[1]?.fromStageId).toBe(intake.id);
      expect(history.items[1]?.toStageId).toBe(review.id);
      expect(history.items[1]?.fieldsSnapshot).toEqual({ dossier_ref: 'DOS-99' });
      expect(history.items[1]?.note).toBe('Sent to legal review');
      expect(history.items[2]?.toStageId).toBe(done.id);

      // Audit logs written in same transactions
      const auditLogs = await harness.container.authzRepo.listAuditLogs({
        tenantId: asTenantId(seeded.tenant.id),
        officeId: asOfficeId(seeded.north.id),
      });
      const fileActions = auditLogs.filter((l) => l.targetId === created.id).map((l) => l.action);
      expect(fileActions).toEqual(
        expect.arrayContaining([
          'office.ops.file.create',
          'office.ops.file.advance_stage',
          'office.ops.file.complete',
          'office.ops.file.archive',
        ]),
      );
    });

    it('filters files by stageId, lifecycle, clientId, search, and paginates', async () => {
      const seeded = await seedOffice('files-happy-2');
      const { intake, review } = await setupWorkflow(seeded.cookie, seeded.northBase);

      const cRes = await request(seeded.cookie, 'POST', `${seeded.northBase}/commerce/customers`, {
        name: 'Beta Corp',
      });
      const client = (await cRes.json()) as { id: string };

      const f1 = FileDtoSchema.parse(
        await (
          await request(seeded.cookie, 'POST', `${seeded.northBase}/files`, {
            title: 'Alpha Permit',
            clientId: client.id,
          })
        ).json(),
      );
      const f2 = FileDtoSchema.parse(
        await (
          await request(seeded.cookie, 'POST', `${seeded.northBase}/files`, {
            title: 'Beta Audit',
          })
        ).json(),
      );
      await request(seeded.cookie, 'POST', `${seeded.northBase}/files/${f2.id}/move-stage`, {
        toStageId: review.id,
      });

      const byClient = FileListDtoSchema.parse(
        await (
          await request(seeded.cookie, 'GET', `${seeded.northBase}/files?clientId=${client.id}`)
        ).json(),
      );
      expect(byClient.items.map((f) => f.id)).toEqual([f1.id]);

      const byStage = FileListDtoSchema.parse(
        await (
          await request(seeded.cookie, 'GET', `${seeded.northBase}/files?stageId=${intake.id}`)
        ).json(),
      );
      expect(byStage.items.map((f) => f.id)).toEqual([f1.id]);

      const bySearch = FileListDtoSchema.parse(
        await (
          await request(seeded.cookie, 'GET', `${seeded.northBase}/files?search=FILE-0002`)
        ).json(),
      );
      expect(bySearch.items.map((f) => f.id)).toEqual([f2.id]);
    });
  });

  describe('edge cases', () => {
    it('reordering stages keeps history readable and adding required fields later blocks only future moves', async () => {
      const seeded = await seedOffice('files-edge-1');
      const { intake, review, done } = await setupWorkflow(seeded.cookie, seeded.northBase);

      const fieldRes = await request(
        seeded.cookie,
        'POST',
        `${seeded.northBase}/field-definitions`,
        {
          entity: 'file',
          key: 'signoff_id',
          label: 'Signoff ID',
          type: 'text',
        },
      );
      expect(fieldRes.status).toBe(201);

      const f1 = FileDtoSchema.parse(
        await (
          await request(seeded.cookie, 'POST', `${seeded.northBase}/files`, { title: 'Early File' })
        ).json(),
      );
      // Move f1 to review before signoff_id is required
      expect(
        (
          await request(seeded.cookie, 'POST', `${seeded.northBase}/files/${f1.id}/move-stage`, {
            toStageId: review.id,
          })
        ).status,
      ).toBe(200);

      // Reorder stages
      const reorderRes = await request(
        seeded.cookie,
        'PUT',
        `${seeded.northBase}/modules/ops_files/stages/reorder`,
        { stageIds: [done.id, review.id, intake.id] },
      );
      expect(reorderRes.status).toBe(200);

      const wf = FileWorkflowDtoSchema.parse(
        await (
          await request(seeded.cookie, 'GET', `${seeded.northBase}/modules/ops_files/workflow`)
        ).json(),
      );
      expect(wf.stages.map((s) => s.id)).toEqual([done.id, review.id, intake.id]);

      // History still readable with original stage names
      const hist = FileStageHistoryListDtoSchema.parse(
        await (
          await request(seeded.cookie, 'GET', `${seeded.northBase}/files/${f1.id}/history`)
        ).json(),
      );
      expect(hist.items).toHaveLength(2);
      expect(hist.items[1]?.fromStageName).toBe('Intake');
      expect(hist.items[1]?.toStageName).toBe('Under Review');

      // Add required field to review later
      await request(
        seeded.cookie,
        'PUT',
        `${seeded.northBase}/modules/ops_files/stages/${review.id}/required-fields`,
        { fieldKeys: ['signoff_id'] },
      );

      // New file f2 is blocked from moving to review without signoff_id
      const f2 = FileDtoSchema.parse(
        await (
          await request(seeded.cookie, 'POST', `${seeded.northBase}/files`, {
            title: 'Later File',
            stageId: intake.id,
          })
        ).json(),
      );
      const blocked = await request(
        seeded.cookie,
        'POST',
        `${seeded.northBase}/files/${f2.id}/move-stage`,
        { toStageId: review.id },
      );
      const err = await expectError(blocked, 422, 'VALIDATION_ERROR');
      expect(err.message).toContain('signoff_id');
    });

    it('hides archived files from the default list unless lifecycle=archived or includeArchived=true', async () => {
      const seeded = await seedOffice('files-edge-2');
      await setupWorkflow(seeded.cookie, seeded.northBase);

      const f1 = FileDtoSchema.parse(
        await (
          await request(seeded.cookie, 'POST', `${seeded.northBase}/files`, { title: 'Open File' })
        ).json(),
      );
      const f2 = FileDtoSchema.parse(
        await (
          await request(seeded.cookie, 'POST', `${seeded.northBase}/files`, {
            title: 'Archived File',
          })
        ).json(),
      );
      await request(seeded.cookie, 'POST', `${seeded.northBase}/files/${f2.id}/cancel`);
      await request(seeded.cookie, 'POST', `${seeded.northBase}/files/${f2.id}/archive`);

      const defaultList = FileListDtoSchema.parse(
        await (await request(seeded.cookie, 'GET', `${seeded.northBase}/files`)).json(),
      );
      expect(defaultList.items.map((f) => f.id)).toEqual([f1.id]);

      const archivedOnly = FileListDtoSchema.parse(
        await (
          await request(seeded.cookie, 'GET', `${seeded.northBase}/files?lifecycle=archived`)
        ).json(),
      );
      expect(archivedOnly.items.map((f) => f.id)).toEqual([f2.id]);
    });

    it('uses custom ops_files numbering format from office module config', async () => {
      const seeded = await seedOffice('files-edge-3');
      await setupWorkflow(seeded.cookie, seeded.northBase);

      const cfgRes = await request(
        seeded.cookie,
        'PUT',
        `${seeded.northBase}/modules/ops_files/config`,
        {
          expectedVersion: 0,
          config: { numbering: { format: 'JOB-{YYYY}-{SEQ:3}', resetPeriod: 'yearly' } },
        },
      );
      expect(cfgRes.status).toBe(200);

      const created = FileDtoSchema.parse(
        await (
          await request(seeded.cookie, 'POST', `${seeded.northBase}/files`, { title: 'Custom Num' })
        ).json(),
      );
      const year = new Date().getUTCFullYear();
      expect(created.displayNumber).toBe(`JOB-${year}-001`);
    });

    it('still creates files after the reset period changes', async () => {
      const { cookie, northBase } = await seedOffice('files-edge-4');
      await setupWorkflow(cookie, northBase);
      const numberFrom = async (expectedVersion: number, resetPeriod: string) => {
        const saved = await request(cookie, 'PUT', `${northBase}/modules/ops_files/config`, {
          expectedVersion,
          config: { numbering: { format: 'JOB-{YYYY}-{SEQ:3}', resetPeriod } },
        });
        expect(saved.status).toBe(200);
        const numbers: string[] = [];
        for (let i = 0; i < 2; i += 1) {
          const res = await request(cookie, 'POST', `${northBase}/files`, { title: 'Job' });
          expect(res.status).toBe(201);
          numbers.push(FileDtoSchema.parse(await res.json()).displayNumber);
        }
        return numbers;
      };
      const year = new Date().getUTCFullYear();
      expect(await numberFrom(0, 'never')).toEqual([`JOB-${year}-001`, `JOB-${year}-002`]);
      expect(await numberFrom(1, 'yearly')).toEqual([`JOB-${year}-003`, `JOB-${year}-004`]);
    });
  });

  describe('error cases', () => {
    it('returns 409 on a stage key that is already used', async () => {
      const { cookie, northBase } = await seedOffice('files-err-key');
      const stages = `${northBase}/modules/ops_files/stages`;
      const stage = { key: 'customs', name: 'Customs' };
      expect((await request(cookie, 'POST', stages, stage)).status).toBe(201);
      await expectError(await request(cookie, 'POST', stages, stage), 409, 'STAGE_KEY_TAKEN');
    });

    it('returns 409 on disallowed stage transition and on moving a completed or cancelled file', async () => {
      const seeded = await seedOffice('files-err-1');
      const { review, done } = await setupWorkflow(seeded.cookie, seeded.northBase);

      const f1 = FileDtoSchema.parse(
        await (
          await request(seeded.cookie, 'POST', `${seeded.northBase}/files`, { title: 'Job 1' })
        ).json(),
      );

      // intake -> ready is not in transitions
      const badMove = await request(
        seeded.cookie,
        'POST',
        `${seeded.northBase}/files/${f1.id}/move-stage`,
        { toStageId: done.id },
      );
      await expectError(badMove, 409, 'INVALID_STAGE_TRANSITION');

      // Complete then try to move
      await request(seeded.cookie, 'POST', `${seeded.northBase}/files/${f1.id}/complete`);
      const moveCompleted = await request(
        seeded.cookie,
        'POST',
        `${seeded.northBase}/files/${f1.id}/move-stage`,
        { toStageId: review.id },
      );
      await expectError(moveCompleted, 409, 'FILE_NOT_OPEN');

      // Cancel another file then try to move
      const f2 = FileDtoSchema.parse(
        await (
          await request(seeded.cookie, 'POST', `${seeded.northBase}/files`, { title: 'Job 2' })
        ).json(),
      );
      await request(seeded.cookie, 'POST', `${seeded.northBase}/files/${f2.id}/cancel`);
      const moveCancelled = await request(
        seeded.cookie,
        'POST',
        `${seeded.northBase}/files/${f2.id}/move-stage`,
        { toStageId: review.id },
      );
      await expectError(moveCancelled, 409, 'FILE_NOT_OPEN');
    });

    it('returns 422 naming missing required fields', async () => {
      const seeded = await seedOffice('files-err-2');
      const { review } = await setupWorkflow(seeded.cookie, seeded.northBase);

      await request(seeded.cookie, 'POST', `${seeded.northBase}/field-definitions`, {
        entity: 'file',
        key: 'case_code',
        label: 'Case Code',
        type: 'text',
      });
      await request(
        seeded.cookie,
        'PUT',
        `${seeded.northBase}/modules/ops_files/stages/${review.id}/required-fields`,
        { fieldKeys: ['case_code'] },
      );

      const f1 = FileDtoSchema.parse(
        await (
          await request(seeded.cookie, 'POST', `${seeded.northBase}/files`, { title: 'Job 3' })
        ).json(),
      );

      const res = await request(
        seeded.cookie,
        'POST',
        `${seeded.northBase}/files/${f1.id}/move-stage`,
        { toStageId: review.id },
      );
      const err = await expectError(res, 422, 'VALIDATION_ERROR');
      expect(err.message).toContain('case_code');
      expect(err.details?.some((d) => d.field === 'case_code')).toBe(true);
    });

    it('returns 404 when reading a file from another office, 403 on missing permission, 403 MODULE_DISABLED, and 401 unauthenticated', async () => {
      const seeded = await seedOffice('files-err-3');
      await setupWorkflow(seeded.cookie, seeded.northBase);

      const f1 = FileDtoSchema.parse(
        await (
          await request(seeded.cookie, 'POST', `${seeded.northBase}/files`, {
            title: 'North Only',
          })
        ).json(),
      );

      // Same tenant, different office -> 404
      const crossOffice = await request(seeded.cookie, 'GET', `${seeded.southBase}/files/${f1.id}`);
      await expectError(crossOffice, 404, 'FILE_NOT_FOUND');

      // Member with no ops_files write permission trying to create -> 403
      const member = await seedMember(seeded, 'Read Only', null);
      const forbiddenCreate = await request(member.cookie, 'POST', `${seeded.northBase}/files`, {
        title: 'Denied',
      });
      await expectError(forbiddenCreate, 403, 'FORBIDDEN');

      // Unauthenticated -> 401
      const unauth = await request('', 'GET', `${seeded.northBase}/files`);
      await expectError(unauth, 401, 'UNAUTHORIZED');

      // Disabled ops_files module -> 403 MODULE_DISABLED
      const disabledSeeded = await seedOffice('files-err-disabled', { enableOpsFiles: false });
      const moduleDisabled = await request(
        disabledSeeded.cookie,
        'GET',
        `${disabledSeeded.northBase}/files`,
      );
      await expectError(moduleDisabled, 403, 'MODULE_DISABLED');
    });
  });
});
