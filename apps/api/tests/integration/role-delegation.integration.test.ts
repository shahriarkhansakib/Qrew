import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
import { tenantInvitations } from '../../src/modules/tenancy/infrastructure/schema.js';
import {
  createTestHarness,
  extractFirstUrl,
  TestCookieJar,
  type TestHarness,
} from '../helpers/test-harness.js';

const PASSWORD = 'StrongPassword#2026!';

describe('role delegation on invitations and member role changes', () => {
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

  function send(path: string, method: string, jar: TestCookieJar | null, body?: unknown) {
    return harness.app.request(path, {
      method,
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(jar ? { cookie: jar.toHeader() } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function registerOwner(): Promise<TestCookieJar> {
    harness.emailSpy.clear();
    const signUp = await send('/api/auth/sign-up/email', 'POST', null, {
      name: 'Owner',
      email: 'owner@delegation.test',
      password: PASSWORD,
    });
    expect(signUp.status).toBe(200);
    const verifyUrl = new URL(extractFirstUrl(harness.emailSpy.sent[0]!.text));
    const verify = await send(`${verifyUrl.pathname}${verifyUrl.search}`, 'GET', null);
    const jar = new TestCookieJar();
    jar.ingest(verify);
    return jar;
  }

  async function setup() {
    const owner = await registerOwner();
    const tenantRes = await send('/api/v1/tenants', 'POST', owner, {
      name: 'Delegation Co',
      slug: 'delegation-co',
    });
    expect(tenantRes.status).toBe(201);
    const tenantId = ((await tenantRes.json()) as { id: string }).id;
    const base = `/api/v1/tenants/${tenantId}`;

    const officeRes = await send(`${base}/offices`, 'POST', owner, {
      name: 'Dhaka',
      slug: 'dhaka',
    });
    expect(officeRes.status).toBe(201);
    const officeId = ((await officeRes.json()) as { id: string }).id;
    await harness.container.officeModuleRepo.enableModule({
      tenantId: asTenantId(tenantId),
      officeId: asOfficeId(officeId),
      moduleKey: 'office_config',
      enabledBy: null,
    });

    const createRole = async (key: string, permissions: string[]): Promise<string> => {
      const res = await send(`${base}/roles`, 'POST', owner, {
        key,
        name: key,
        scopeType: 'tenant',
        permissions,
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    };

    const inviterRoleId = await createRole('inviter', [
      'tenant.member.read',
      'tenant.member.invite',
      'tenant.member.assign_role',
    ]);
    // Carries a permission the Tenant Administrator system role does not hold.
    const financeRoleId = await createRole('wallet-reader', ['office.finance.wallet.read']);
    const readerRoleId = await createRole('reader', ['tenant.member.read']);

    const rolesRes = await send(`${base}/roles`, 'GET', owner);
    const roles = (await rolesRes.json()) as Array<{ id: string; key: string }>;
    const systemRole = (key: string) => roles.find((r) => r.key === key)!.id;

    return {
      owner,
      tenantId,
      officeId,
      base,
      inviterRoleId,
      financeRoleId,
      readerRoleId,
      adminRoleId: systemRole('tenant_admin'),
      officeMemberRoleId: systemRole('office_member'),
      officeManagerRoleId: systemRole('office_manager'),
    };
  }

  type Ctx = Awaited<ReturnType<typeof setup>>;

  async function join(ctx: Ctx, email: string, roleId: string) {
    harness.emailSpy.clear();
    const invite = await send(`${ctx.base}/invitations`, 'POST', ctx.owner, { email, roleId });
    expect(invite.status).toBe(201);
    const token = new URL(extractFirstUrl(harness.emailSpy.sent[0]!.text)).searchParams.get(
      'token',
    );
    const accept = await send('/api/v1/t/delegation-co/invitations/accept', 'POST', null, {
      token,
      name: email,
      password: PASSWORD,
    });
    expect(accept.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(accept);
    const { membershipId } = (await accept.json()) as { membershipId: string };
    return { jar, membershipId };
  }

  const changeRole = (ctx: Ctx, jar: TestCookieJar, membershipId: string, roleId: string) =>
    send(`${ctx.base}/members/${membershipId}/role`, 'PATCH', jar, { roleId });

  const invitationRows = (email: string) =>
    harness.container.db.select().from(tenantInvitations).where(eq(tenantInvitations.email, email));

  const auditRows = (ctx: Ctx, action: string, targetId?: string) =>
    harness.container.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, ctx.tenantId),
          eq(auditLogs.action, action),
          targetId ? eq(auditLogs.targetId, targetId) : undefined,
        ),
      );

  async function expectRefused(res: Response) {
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: 'DELEGATION_LIMIT_EXCEEDED' } });
  }

  describe('happy path', () => {
    it('lets an owner grant any role and an admin grant roles within their own permissions', async () => {
      const ctx = await setup();
      const admin = await join(ctx, 'admin@delegation.test', ctx.adminRoleId);
      const target = await join(ctx, 'target@delegation.test', ctx.readerRoleId);

      const ownerInvite = await send(`${ctx.base}/invitations`, 'POST', ctx.owner, {
        email: 'finance@delegation.test',
        roleId: ctx.financeRoleId,
      });
      expect(ownerInvite.status).toBe(201);
      expect(
        (await changeRole(ctx, ctx.owner, target.membershipId, ctx.financeRoleId)).status,
      ).toBe(200);

      const adminInvite = await send(`${ctx.base}/invitations`, 'POST', admin.jar, {
        email: 'reader@delegation.test',
        roleId: ctx.readerRoleId,
        officeId: ctx.officeId,
        officeRoleId: ctx.officeManagerRoleId,
      });
      expect(adminInvite.status).toBe(201);
      expect((await changeRole(ctx, admin.jar, target.membershipId, ctx.readerRoleId)).status).toBe(
        200,
      );
    });
  });

  describe('edge cases', () => {
    it('lets an admin grant the admin role, which equals their own permissions', async () => {
      const ctx = await setup();
      const admin = await join(ctx, 'admin@delegation.test', ctx.adminRoleId);
      const target = await join(ctx, 'target@delegation.test', ctx.readerRoleId);

      const invite = await send(`${ctx.base}/invitations`, 'POST', admin.jar, {
        email: 'admin2@delegation.test',
        roleId: ctx.adminRoleId,
      });
      expect(invite.status).toBe(201);
      expect((await changeRole(ctx, admin.jar, target.membershipId, ctx.adminRoleId)).status).toBe(
        200,
      );
    });
  });

  describe('error cases', () => {
    it('refuses a custom role that holds a permission the admin lacks', async () => {
      const ctx = await setup();
      const admin = await join(ctx, 'admin@delegation.test', ctx.adminRoleId);
      const target = await join(ctx, 'target@delegation.test', ctx.readerRoleId);

      await expectRefused(
        await send(`${ctx.base}/invitations`, 'POST', admin.jar, {
          email: 'second@delegation.test',
          roleId: ctx.financeRoleId,
        }),
      );
      await expectRefused(await changeRole(ctx, admin.jar, target.membershipId, ctx.financeRoleId));

      expect(await invitationRows('second@delegation.test')).toHaveLength(0);
      expect(await auditRows(ctx, 'membership.role_updated', target.membershipId)).toHaveLength(0);
    });

    it('refuses a limited member granting tenant_admin or a higher office role', async () => {
      const ctx = await setup();
      const inviter = await join(ctx, 'inviter@delegation.test', ctx.inviterRoleId);
      const target = await join(ctx, 'target@delegation.test', ctx.readerRoleId);
      const createdBefore = await auditRows(ctx, 'invitation.created');

      await expectRefused(
        await send(`${ctx.base}/invitations`, 'POST', inviter.jar, {
          email: 'second@delegation.test',
          roleId: ctx.adminRoleId,
        }),
      );
      await expectRefused(await changeRole(ctx, inviter.jar, target.membershipId, ctx.adminRoleId));
      await expectRefused(
        await changeRole(ctx, inviter.jar, inviter.membershipId, ctx.adminRoleId),
      );
      // Allowed tenant role, but the office role (explicit, then the default) exceeds the inviter.
      for (const officeRoleId of [ctx.officeManagerRoleId, undefined]) {
        await expectRefused(
          await send(`${ctx.base}/invitations`, 'POST', inviter.jar, {
            email: 'second@delegation.test',
            roleId: ctx.readerRoleId,
            officeId: ctx.officeId,
            officeRoleId,
          }),
        );
      }

      expect(await invitationRows('second@delegation.test')).toHaveLength(0);
      expect(await auditRows(ctx, 'invitation.created')).toHaveLength(createdBefore.length);
      expect(await auditRows(ctx, 'membership.role_updated')).toHaveLength(0);
    });
  });
});
