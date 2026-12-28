import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asTenantId, PERMISSIONS } from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
import { tenantInvitations } from '../../src/modules/tenancy/infrastructure/schema.js';
import { setOfficeModule } from '../helpers/office-modules.js';
import {
  createTestHarness,
  extractFirstUrl,
  TestCookieJar,
  type TestHarness,
} from '../helpers/test-harness.js';

const PASSWORD = 'StrongPassword#2026!';
const OWNER_EMAIL = 'owner@office-inv.test';
const SLUG = 'office-inv-co';

describe('Office invitations (#140)', () => {
  let harness: TestHarness;
  let owner: TestCookieJar;
  let tenantId: string;
  let officeAId: string;
  let officeBId: string;

  beforeAll(async () => {
    harness = await createTestHarness();
  }, 60_000);

  beforeEach(async () => {
    await harness.resetDatabase();
    owner = new TestCookieJar();

    const signUp = await post('/api/auth/sign-up/email', {
      name: 'Owner One',
      email: OWNER_EMAIL,
      password: PASSWORD,
    });
    expect(signUp.status).toBe(200);
    const verified = await harness.app.request(
      extractFirstUrl(harness.emailSpy.sent[0]?.text ?? ''),
    );
    owner.ingest(verified);
    const signedIn = await post('/api/auth/sign-in/email', {
      email: OWNER_EMAIL,
      password: PASSWORD,
    });
    owner.ingest(signedIn);

    const createdTenant = await post(
      '/api/v1/tenants',
      { name: 'Office Inv Co', slug: SLUG },
      owner,
    );
    expect(createdTenant.status).toBe(201);
    tenantId = ((await createdTenant.json()) as { id: string }).id;

    const officeARes = await post(
      `/api/v1/tenants/${tenantId}/offices`,
      { name: 'Office A', slug: 'office-a' },
      owner,
    );
    expect(officeARes.status).toBe(201);
    officeAId = ((await officeARes.json()) as { id: string }).id;

    const officeBRes = await post(
      `/api/v1/tenants/${tenantId}/offices`,
      { name: 'Office B', slug: 'office-b' },
      owner,
    );
    expect(officeBRes.status).toBe(201);
    officeBId = ((await officeBRes.json()) as { id: string }).id;

    for (const officeId of [officeAId, officeBId]) {
      for (const moduleKey of ['members', 'roles'] as const) {
        await setOfficeModule(
          harness,
          `/api/v1/tenants/${tenantId}/offices/${officeId}`,
          moduleKey,
          true,
        );
      }
    }

    const ownerMembership = await harness.container.tenancyRepo.findMembershipByTenantAndEmail(
      asTenantId(tenantId),
      OWNER_EMAIL,
    );
    expect(ownerMembership).not.toBeNull();

    const assignOwnerA = await put(
      `/api/v1/tenants/${tenantId}/offices/${officeAId}/owner`,
      { membershipId: ownerMembership!.id },
      owner,
    );
    expect(assignOwnerA.status).toBe(200);
    const assignOwnerB = await put(
      `/api/v1/tenants/${tenantId}/offices/${officeBId}/owner`,
      { membershipId: ownerMembership!.id },
      owner,
    );
    expect(assignOwnerB.status).toBe(200);

    harness.emailSpy.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await harness.close();
  });

  function post(path: string, body: unknown, jar?: TestCookieJar, app = harness.app) {
    return app.request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(jar ? { cookie: jar.toHeader() } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  function put(path: string, body: unknown, jar?: TestCookieJar) {
    return harness.app.request(path, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(jar ? { cookie: jar.toHeader() } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  function get(path: string, jar?: TestCookieJar) {
    return harness.app.request(path, {
      method: 'GET',
      headers: {
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(jar ? { cookie: jar.toHeader() } : {}),
      },
    });
  }

  function del(path: string, jar?: TestCookieJar) {
    return harness.app.request(path, {
      method: 'DELETE',
      headers: {
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(jar ? { cookie: jar.toHeader() } : {}),
      },
    });
  }

  function lastToken(): string {
    const url = new URL(extractFirstUrl(harness.emailSpy.sent.at(-1)?.text ?? ''));
    return url.searchParams.get('token') ?? '';
  }

  async function createCustomRole(input: {
    scopeType: 'tenant' | 'office';
    officeId?: string;
    key: string;
    name: string;
    permissions: string[];
  }): Promise<string> {
    const res = await post(`/api/v1/tenants/${tenantId}/roles`, input, owner);
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  describe('happy paths', () => {
    it('invites a new person to an office, previews and accepts, opens that office and nothing else', async () => {
      const staffRoleId = await createCustomRole({
        scopeType: 'office',
        officeId: officeAId,
        key: 'office_a_staff',
        name: 'Office A Staff',
        permissions: [PERMISSIONS.OFFICE_MEMBER_READ],
      });

      const inviteRes = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        { email: 'alice@office-inv.test', roleId: staffRoleId },
        owner,
      );
      expect(inviteRes.status).toBe(201);
      const inviteBody = (await inviteRes.json()) as {
        id: string;
        roleId: string | null;
        officeId: string | null;
        officeRoleId: string | null;
      };
      expect(inviteBody.roleId).toBeNull();
      expect(inviteBody.officeId).toBe(officeAId);
      expect(inviteBody.officeRoleId).toBe(staffRoleId);

      const token = lastToken();
      const previewRes = await get(
        `/api/v1/t/${SLUG}/invitations/preview?token=${encodeURIComponent(token)}`,
      );
      expect(previewRes.status).toBe(200);
      expect(await previewRes.json()).toMatchObject({
        email: 'alice@office-inv.test',
        roleName: 'Office A Staff',
        officeName: 'Office A',
      });

      const aliceJar = new TestCookieJar();
      const acceptRes = await post(`/api/v1/t/${SLUG}/invitations/accept`, {
        token,
        name: 'Alice Office',
        password: PASSWORD,
      });
      expect(acceptRes.status).toBe(200);
      aliceJar.ingest(acceptRes);
      const acceptBody = (await acceptRes.json()) as {
        roleKey: string | null;
        officeId: string | null;
        defaultRedirectPath: string;
      };
      expect(acceptBody.roleKey).toBeNull();
      expect(acceptBody.officeId).toBe(officeAId);
      expect(acceptBody.defaultRedirectPath).toBe(`/t/${SLUG}/offices/${officeAId}`);

      const officeAMembers = await get(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/members`,
        aliceJar,
      );
      expect(officeAMembers.status).toBe(200);

      const officeBMembers = await get(
        `/api/v1/tenants/${tenantId}/offices/${officeBId}/members`,
        aliceJar,
      );
      expect(officeBMembers.status).toBe(403);
    });

    it('lists and revokes office invitations while tenant list sees all invitations', async () => {
      const invARes = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        { email: 'a@office-inv.test' },
        owner,
      );
      expect(invARes.status).toBe(201);
      const invAId = ((await invARes.json()) as { id: string }).id;

      const invBRes = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeBId}/invitations`,
        { email: 'b@office-inv.test' },
        owner,
      );
      expect(invBRes.status).toBe(201);

      const listARes = await get(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        owner,
      );
      expect(listARes.status).toBe(200);
      const listA = (await listARes.json()) as Array<{ id: string }>;
      expect(listA.map((i) => i.id)).toEqual([invAId]);

      const tenantListRes = await get(`/api/v1/tenants/${tenantId}/invitations`, owner);
      expect(tenantListRes.status).toBe(200);
      expect((await tenantListRes.json()) as unknown[]).toHaveLength(2);

      const revokeRes = await del(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations/${invAId}`,
        owner,
      );
      expect(revokeRes.status).toBe(200);
      expect(await revokeRes.json()).toEqual({ id: invAId, status: 'revoked' });
    });
  });

  describe('edge cases', () => {
    it('allows an existing tenant member to accept an office invitation and keep their tenant role', async () => {
      const tenantRoleId = await createCustomRole({
        scopeType: 'tenant',
        key: 'tenant_auditor',
        name: 'Tenant Auditor',
        permissions: [PERMISSIONS.OFFICE_READ],
      });
      const tenantInvite = await post(
        `/api/v1/tenants/${tenantId}/invitations`,
        { email: 'bob@office-inv.test', roleId: tenantRoleId },
        owner,
      );
      expect(tenantInvite.status).toBe(201);
      const tenantAccept = await post(`/api/v1/t/${SLUG}/invitations/accept`, {
        token: lastToken(),
        name: 'Bob Member',
        password: PASSWORD,
      });
      expect(tenantAccept.status).toBe(200);

      const officeRoleId = await createCustomRole({
        scopeType: 'office',
        officeId: officeAId,
        key: 'office_a_viewer',
        name: 'Office A Viewer',
        permissions: [PERMISSIONS.OFFICE_MEMBER_READ],
      });
      const officeInvite = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        { email: 'bob@office-inv.test', roleId: officeRoleId },
        owner,
      );
      expect(officeInvite.status).toBe(201);

      const officeAccept = await post(`/api/v1/t/${SLUG}/invitations/accept`, {
        token: lastToken(),
      });
      expect(officeAccept.status).toBe(200);
      expect(await officeAccept.json()).toMatchObject({
        roleKey: 'tenant_auditor',
        officeId: officeAId,
      });

      const bobLogin = await post(`/api/v1/t/${SLUG}/auth/login`, {
        email: 'bob@office-inv.test',
        password: PASSWORD,
      });
      expect(bobLogin.status).toBe(200);
      const bobJar = new TestCookieJar();
      bobJar.ingest(bobLogin);

      expect((await get(`/api/v1/tenants/${tenantId}/offices`, bobJar)).status).toBe(200);
      expect(
        (await get(`/api/v1/tenants/${tenantId}/offices/${officeAId}/members`, bobJar)).status,
      ).toBe(200);
    });

    it('lets two offices invite the same email concurrently and accepts both', async () => {
      const invA = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        { email: 'shared@office-inv.test' },
        owner,
      );
      expect(invA.status).toBe(201);
      const tokenA = lastToken();

      const invB = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeBId}/invitations`,
        { email: 'shared@office-inv.test' },
        owner,
      );
      expect(invB.status).toBe(201);
      const tokenB = lastToken();

      const acceptA = await post(`/api/v1/t/${SLUG}/invitations/accept`, {
        token: tokenA,
        name: 'Shared Person',
        password: PASSWORD,
      });
      expect(acceptA.status).toBe(200);

      const acceptB = await post(`/api/v1/t/${SLUG}/invitations/accept`, {
        token: tokenB,
      });
      expect(acceptB.status).toBe(200);
      const bodyA = (await acceptA.json()) as { membershipId: string; officeId: string };
      const bodyB = (await acceptB.json()) as { membershipId: string; officeId: string };
      expect(bodyB.membershipId).toBe(bodyA.membershipId);
      expect(bodyB.officeId).toBe(officeBId);
    });

    it('withdraws a failed email invitation and records office audit log', async () => {
      vi.spyOn(harness.emailSpy, 'sendEmail').mockRejectedValueOnce(new Error('SMTP refused'));
      const failed = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        { email: 'fail@office-inv.test' },
        owner,
      );
      expect(failed.status).toBe(502);

      const retry = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        { email: 'fail@office-inv.test' },
        owner,
      );
      expect(retry.status).toBe(201);

      const audits = await harness.container.db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.officeId, officeAId)));
      expect(audits.some((a) => a.action === 'invitation.revoked')).toBe(true);
    });
  });

  describe('error cases', () => {
    it('refuses expired, revoked, and already-used office invitation links', async () => {
      const invRes = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        { email: 'rev@office-inv.test' },
        owner,
      );
      expect(invRes.status).toBe(201);
      const invId = ((await invRes.json()) as { id: string }).id;
      const revToken = lastToken();

      await del(`/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations/${invId}`, owner);
      const revokedAccept = await post(`/api/v1/t/${SLUG}/invitations/accept`, {
        token: revToken,
        name: 'Rev',
        password: PASSWORD,
      });
      expect(revokedAccept.status).toBe(409);

      const inv2Res = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        { email: 'used@office-inv.test' },
        owner,
      );
      expect(inv2Res.status).toBe(201);
      const usedToken = lastToken();
      expect(
        (
          await post(`/api/v1/t/${SLUG}/invitations/accept`, {
            token: usedToken,
            name: 'Used',
            password: PASSWORD,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await post(`/api/v1/t/${SLUG}/invitations/accept`, {
            token: usedToken,
            name: 'Used',
            password: PASSWORD,
          })
        ).status,
      ).toBe(409);

      const expRes = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        { email: 'exp@office-inv.test' },
        owner,
      );
      expect(expRes.status).toBe(201);
      const expId = ((await expRes.json()) as { id: string }).id;
      const expToken = lastToken();
      await harness.container.db
        .update(tenantInvitations)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(tenantInvitations.id, expId));
      expect(
        (
          await post(`/api/v1/t/${SLUG}/invitations/accept`, {
            token: expToken,
            name: 'Exp',
            password: PASSWORD,
          })
        ).status,
      ).toBe(409);
    });

    it('refuses office_owner, cross-office roles, and roles above the inviter permissions', async () => {
      const rolesRes = await get(`/api/v1/tenants/${tenantId}/roles`, owner);
      const rolesList = (await rolesRes.json()) as Array<{ id: string; key: string }>;
      const officeOwnerRoleId = rolesList.find((r) => r.key === 'office_owner')!.id;

      const ownerInvite = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        { email: 'no-owner@office-inv.test', roleId: officeOwnerRoleId },
        owner,
      );
      expect(ownerInvite.status).toBe(403);

      const officeBRoleId = await createCustomRole({
        scopeType: 'office',
        officeId: officeBId,
        key: 'office_b_only',
        name: 'Office B Only',
        permissions: [PERMISSIONS.OFFICE_MEMBER_READ],
      });
      const crossOfficeInvite = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        { email: 'cross@office-inv.test', roleId: officeBRoleId },
        owner,
      );
      expect(crossOfficeInvite.status).toBe(403);

      const inviterRoleId = await createCustomRole({
        scopeType: 'office',
        officeId: officeAId,
        key: 'office_a_inviter',
        name: 'Office A Inviter',
        permissions: [PERMISSIONS.OFFICE_MEMBER_ADD, PERMISSIONS.OFFICE_MEMBER_READ],
      });
      const higherRoleId = await createCustomRole({
        scopeType: 'office',
        officeId: officeAId,
        key: 'office_a_higher',
        name: 'Office A Higher',
        permissions: [
          PERMISSIONS.OFFICE_MEMBER_ADD,
          PERMISSIONS.OFFICE_MEMBER_READ,
          PERMISSIONS.OFFICE_ROLE_CREATE,
        ],
      });

      const inviterInvite = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        { email: 'inviter@office-inv.test', roleId: inviterRoleId },
        owner,
      );
      expect(inviterInvite.status).toBe(201);
      const inviterJar = new TestCookieJar();
      const inviterAccept = await post(`/api/v1/t/${SLUG}/invitations/accept`, {
        token: lastToken(),
        name: 'Inviter',
        password: PASSWORD,
      });
      expect(inviterAccept.status).toBe(200);
      inviterJar.ingest(inviterAccept);

      const escalateRes = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        { email: 'escalate@office-inv.test', roleId: higherRoleId },
        inviterJar,
      );
      expect(escalateRes.status).toBe(403);

      // Office-invited member with no tenant role gets 403 on tenant routes
      expect((await get(`/api/v1/tenants/${tenantId}/offices`, inviterJar)).status).toBe(403);
      expect((await get(`/api/v1/tenants/${tenantId}/invitations`, inviterJar)).status).toBe(403);
    });

    it('prevents an office from revoking another office or tenant invitation', async () => {
      const invB = await post(
        `/api/v1/tenants/${tenantId}/offices/${officeBId}/invitations`,
        { email: 'b2@office-inv.test' },
        owner,
      );
      expect(invB.status).toBe(201);
      const invBId = ((await invB.json()) as { id: string }).id;

      const crossRevoke = await del(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations/${invBId}`,
        owner,
      );
      expect(crossRevoke.status).toBe(404);

      // A tenant invitation that also names Office A still belongs to the tenant.
      const tenantRoleId = await createCustomRole({
        scopeType: 'tenant',
        key: 'tenant_helper',
        name: 'Tenant Helper',
        permissions: [PERMISSIONS.OFFICE_READ],
      });
      const fromTenant = await post(
        `/api/v1/tenants/${tenantId}/invitations`,
        { email: 'helper@office-inv.test', roleId: tenantRoleId, officeId: officeAId },
        owner,
      );
      expect(fromTenant.status).toBe(201);
      const { id } = (await fromTenant.json()) as { id: string };

      const listed = await get(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations`,
        owner,
      );
      expect(await listed.json()).toEqual([]);
      const refused = await del(
        `/api/v1/tenants/${tenantId}/offices/${officeAId}/invitations/${id}`,
        owner,
      );
      expect(refused.status).toBe(404);
      const byTenant = await del(`/api/v1/tenants/${tenantId}/invitations/${id}`, owner);
      expect(byTenant.status).toBe(200);
    });

    it('refuses a tenant invitation without a tenant role', async () => {
      for (const body of [{}, { roleId: null }, { officeId: officeAId }]) {
        const res = await post(
          `/api/v1/tenants/${tenantId}/invitations`,
          { email: 'no-role@office-inv.test', ...body },
          owner,
        );
        expect(res.status).toBe(422);
      }
      expect(await harness.container.db.select().from(tenantInvitations)).toHaveLength(0);
    });

    it('refuses a tenant invitation once the person joined through an office, and drops nothing silently', async () => {
      const tenantRoleId = await createCustomRole({
        scopeType: 'tenant',
        key: 'tenant_helper',
        name: 'Tenant Helper',
        permissions: [PERMISSIONS.OFFICE_READ],
      });
      const fromTenant = await post(
        `/api/v1/tenants/${tenantId}/invitations`,
        { email: 'both@office-inv.test', roleId: tenantRoleId, officeId: officeAId },
        owner,
      );
      expect(fromTenant.status).toBe(201);
      const { id } = (await fromTenant.json()) as { id: string };
      const tenantToken = lastToken();
      await post(
        `/api/v1/tenants/${tenantId}/offices/${officeBId}/invitations`,
        { email: 'both@office-inv.test' },
        owner,
      );
      const joined = await post(`/api/v1/t/${SLUG}/invitations/accept`, {
        token: lastToken(),
        name: 'Both',
        password: PASSWORD,
      });
      expect(joined.status).toBe(200);

      const second = await post(`/api/v1/t/${SLUG}/invitations/accept`, { token: tenantToken });

      expect(second.status).toBe(409);
      expect(await second.json()).toMatchObject({ error: { code: 'MEMBER_ALREADY_EXISTS' } });
      const [row] = await harness.container.db
        .select()
        .from(tenantInvitations)
        .where(eq(tenantInvitations.id, id));
      expect(row?.status).toBe('pending');
    });
  });
});
