import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asOfficeId, asTenantId, PERMISSIONS } from '../../src/modules/authz/index.js';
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
    for (const moduleKey of ['office_config', 'members', 'roles'] as const) {
      await harness.container.officeModuleRepo.enableModule({
        tenantId: asTenantId(tenantId),
        officeId: asOfficeId(officeId),
        moduleKey,
        enabledBy: null,
      });
    }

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
    // Carries a permission the Tenant Admin custom role does not hold.
    const financeRoleId = await createRole('audit-exporter', ['shared.audit.event.export']);
    const readerRoleId = await createRole('reader', ['tenant.member.read']);

    const rolesRes = await send(`${base}/roles`, 'GET', owner);
    const roles = (await rolesRes.json()) as Array<{ id: string; key: string }>;
    const systemRole = (key: string) => roles.find((r) => r.key === key)!.id;

    const ownerMembership = await harness.container.tenancyRepo.findMembershipByTenantAndEmail(
      asTenantId(tenantId),
      'owner@delegation.test',
    );
    if (ownerMembership) {
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId: asTenantId(tenantId),
        officeId: asOfficeId(officeId),
        membershipId: ownerMembership.id,
        roleId: systemRole('office_owner'),
      });
    }

    const adminRole = await harness.container.authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantId),
      officeId: null,
      scopeType: 'tenant',
      key: 'tenant-admin',
      name: 'Tenant Admin',
      permissions: [
        PERMISSIONS.TENANT_READ,
        PERMISSIONS.TENANT_MEMBER_READ,
        PERMISSIONS.TENANT_MEMBER_INVITE,
        PERMISSIONS.TENANT_MEMBER_ASSIGN_ROLE,
        PERMISSIONS.TENANT_MEMBER_REMOVE,
        PERMISSIONS.OFFICE_CREATE,
        PERMISSIONS.OFFICE_READ,
      ],
    });
    const officeMemberRole = await harness.container.authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantId),
      officeId: asOfficeId(officeId),
      scopeType: 'office',
      key: 'office-member',
      name: 'Office Member',
      permissions: [PERMISSIONS.OFFICE_PROFILE_READ],
    });

    const officeManagerRole = await harness.container.authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantId),
      officeId: asOfficeId(officeId),
      scopeType: 'office',
      key: 'office-manager',
      name: 'Office Manager',
      permissions: [
        PERMISSIONS.OFFICE_PROFILE_READ,
        PERMISSIONS.OFFICE_PROFILE_UPDATE,
        PERMISSIONS.OFFICE_MEMBER_READ,
        PERMISSIONS.OFFICE_MEMBER_ADD,
        PERMISSIONS.OFFICE_MEMBER_UPDATE,
        PERMISSIONS.OFFICE_MEMBER_REMOVE,
      ],
    });

    return {
      owner,
      tenantId,
      officeId,
      base,
      inviterRoleId,
      financeRoleId,
      readerRoleId,
      adminRoleId: adminRole.id,
      officeMemberRoleId: officeMemberRole.id,
      officeManagerRoleId: officeManagerRole.id,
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

      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId: ctx.tenantId as ReturnType<typeof asTenantId>,
        officeId: ctx.officeId as ReturnType<typeof asOfficeId>,
        membershipId: admin.membershipId,
        roleId: ctx.officeMemberRoleId,
      });

      const adminInvite = await send(`${ctx.base}/invitations`, 'POST', admin.jar, {
        email: 'reader@delegation.test',
        roleId: ctx.readerRoleId,
        officeId: ctx.officeId,
        officeRoleId: ctx.officeMemberRoleId,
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
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId: asTenantId(ctx.tenantId),
        officeId: asOfficeId(ctx.officeId),
        membershipId: inviter.membershipId,
        roleId: ctx.officeMemberRoleId,
      });

      await expectRefused(
        await send(`${ctx.base}/invitations`, 'POST', inviter.jar, {
          email: 'second@delegation.test',
          roleId: ctx.readerRoleId,
          officeId: ctx.officeId,
          officeRoleId: ctx.officeManagerRoleId,
        }),
      );

      expect(await invitationRows('second@delegation.test')).toHaveLength(0);
      expect(await auditRows(ctx, 'invitation.created')).toHaveLength(createdBefore.length);
      expect(await auditRows(ctx, 'membership.role_updated')).toHaveLength(0);
    });
  });

  describe('reactivation', () => {
    async function createRole(ctx: Ctx, key: string, permissions: string[], officeId?: string) {
      const res = await send(`${ctx.base}/roles`, 'POST', ctx.owner, {
        key,
        name: key,
        scopeType: officeId ? 'office' : 'tenant',
        officeId,
        permissions,
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    }

    const members = (ctx: Ctx) => `${ctx.base}/offices/${ctx.officeId}/members`;

    async function assign(ctx: Ctx, membershipId: string, roleId: string): Promise<string> {
      const res = await send(members(ctx), 'POST', ctx.owner, { membershipId, roleId });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    }

    async function setStatus(ctx: Ctx, path: string, status: string, jar = ctx.owner) {
      return send(path, 'PATCH', jar, { status });
    }

    const memberStatus = (ctx: Ctx, membershipId: string) =>
      `${ctx.base}/members/${membershipId}/status`;

    /** A member who may manage office assignments and holds nothing above `office-member`. */
    async function joinOfficeHelper(ctx: Ctx) {
      const officeHelperRoleId = await createRole(
        ctx,
        'office-helper',
        ['office.profile.read', 'office.member.read', 'office.member.add', 'office.member.update'],
        ctx.officeId,
      );
      const helper = await join(ctx, 'helper@delegation.test', ctx.readerRoleId);
      await assign(ctx, helper.membershipId, officeHelperRoleId);
      return helper;
    }

    async function revokedAssignment(ctx: Ctx, roleId: string, customRoleId?: string) {
      const target = await join(ctx, 'target@delegation.test', ctx.readerRoleId);
      const assignmentId = await assign(ctx, target.membershipId, roleId);
      const path = `${members(ctx)}/${assignmentId}`;
      if (customRoleId) {
        const attached = await send(`${path}/custom-roles`, 'POST', ctx.owner, {
          roleId: customRoleId,
        });
        expect(attached.status).toBe(200);
      }
      expect((await setStatus(ctx, path, 'revoked')).status).toBe(200);
      return { ...target, path };
    }

    it('lets a limited member restore an assignment within their own permissions', async () => {
      const ctx = await setup();
      const helper = await joinOfficeHelper(ctx);
      const target = await revokedAssignment(ctx, ctx.officeMemberRoleId);

      expect((await setStatus(ctx, target.path, 'active', helper.jar)).status).toBe(200);
      expect((await setStatus(ctx, target.path, 'revoked')).status).toBe(200);
      const reassigned = await send(members(ctx), 'POST', helper.jar, {
        membershipId: target.membershipId,
        roleId: ctx.officeMemberRoleId,
      });
      expect(reassigned.status).toBe(201);
    });

    it('refuses to restore a higher primary office role, but lets an owner do it', async () => {
      const ctx = await setup();
      const helper = await joinOfficeHelper(ctx);
      const target = await revokedAssignment(ctx, ctx.officeManagerRoleId);

      await expectRefused(await setStatus(ctx, target.path, 'active', helper.jar));
      expect((await setStatus(ctx, target.path, 'active')).status).toBe(200);
    });

    it('refuses to bring back an attached custom role by status change or re-assignment', async () => {
      const ctx = await setup();
      const helper = await joinOfficeHelper(ctx);
      const walletRoleId = await createRole(
        ctx,
        'office-wallet',
        ['office.finance.wallet.read'],
        ctx.officeId,
      );
      const target = await revokedAssignment(ctx, ctx.officeMemberRoleId, walletRoleId);
      const updatesBefore = await auditRows(ctx, 'office_assignment.updated');
      const createsBefore = await auditRows(ctx, 'office_assignment.created');

      await expectRefused(await setStatus(ctx, target.path, 'active', helper.jar));
      await expectRefused(
        await send(members(ctx), 'POST', helper.jar, {
          membershipId: target.membershipId,
          roleId: ctx.officeMemberRoleId,
        }),
      );

      expect(await auditRows(ctx, 'office_assignment.updated')).toHaveLength(updatesBefore.length);
      expect(await auditRows(ctx, 'office_assignment.created')).toHaveLength(createsBefore.length);
    });

    it('refuses to reactivate a member whose tenant roles exceed the actor', async () => {
      const ctx = await setup();
      const admin = await join(ctx, 'admin@delegation.test', ctx.adminRoleId);
      const primary = await join(ctx, 'primary@delegation.test', ctx.financeRoleId);
      const attached = await join(ctx, 'attached@delegation.test', ctx.readerRoleId);
      const added = await send(
        `${ctx.base}/members/${attached.membershipId}/custom-roles`,
        'POST',
        ctx.owner,
        { roleId: ctx.financeRoleId },
      );
      expect(added.status).toBe(200);

      for (const { membershipId } of [primary, attached]) {
        const path = memberStatus(ctx, membershipId);
        expect((await setStatus(ctx, path, 'suspended')).status).toBe(200);
        await expectRefused(await setStatus(ctx, path, 'active', admin.jar));
        expect(await auditRows(ctx, 'membership.status_updated', membershipId)).toHaveLength(1);
        expect((await setStatus(ctx, path, 'active')).status).toBe(200);
      }
    });

    it('lets only the Tenant Owner un-archive an office and restore its roles', async () => {
      const ctx = await setup();
      const openerRoleId = await createRole(ctx, 'opener', ['office.read', 'office.create']);
      const opener = await join(ctx, 'opener@delegation.test', openerRoleId);
      const openerOfficeRoleId = await createRole(
        ctx,
        'opener-office',
        ['office.profile.read', 'office.profile.update'],
        ctx.officeId,
      );
      await assign(ctx, opener.membershipId, openerOfficeRoleId);
      const target = await join(ctx, 'target@delegation.test', ctx.readerRoleId);
      await assign(ctx, target.membershipId, ctx.officeManagerRoleId);
      const path = `${ctx.base}/offices/${ctx.officeId}`;
      expect((await setStatus(ctx, path, 'archived')).status).toBe(200);
      const updatesBefore = await auditRows(ctx, 'office.updated');

      expect((await setStatus(ctx, path, 'active', opener.jar)).status).toBe(403);
      expect(await auditRows(ctx, 'office.updated')).toHaveLength(updatesBefore.length);
      expect((await setStatus(ctx, path, 'active')).status).toBe(200);
    });

    it('checks the office roles a reactivated member gets back', async () => {
      const ctx = await setup();
      const removerRoleId = await createRole(ctx, 'remover', [
        'tenant.member.read',
        'tenant.member.remove',
      ]);
      const remover = await join(ctx, 'remover@delegation.test', removerRoleId);
      await assign(ctx, remover.membershipId, ctx.officeMemberRoleId);
      const plain = await join(ctx, 'plain@delegation.test', ctx.readerRoleId);
      const assigned = await join(ctx, 'assigned@delegation.test', ctx.readerRoleId);
      await assign(ctx, assigned.membershipId, ctx.officeManagerRoleId);

      for (const { membershipId } of [plain, assigned]) {
        expect((await setStatus(ctx, memberStatus(ctx, membershipId), 'revoked')).status).toBe(200);
      }

      expect(
        (await setStatus(ctx, memberStatus(ctx, plain.membershipId), 'active', remover.jar)).status,
      ).toBe(200);
      await expectRefused(
        await setStatus(ctx, memberStatus(ctx, assigned.membershipId), 'active', remover.jar),
      );
      // An Office Owner may restore any office role.
      const admin = await join(ctx, 'admin@delegation.test', ctx.adminRoleId);
      await assign(ctx, admin.membershipId, ctx.officeManagerRoleId);
      expect(
        (await setStatus(ctx, memberStatus(ctx, assigned.membershipId), 'active', admin.jar))
          .status,
      ).toBe(200);
    });
  });
});
