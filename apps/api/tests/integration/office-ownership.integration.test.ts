import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  asOfficeId,
  asTenantId,
  isPermissionEligibleForCustomRole,
  type OfficeId,
  PERMISSION_CATALOG,
  type TenantId,
} from '../../src/modules/authz/index.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

interface Person {
  readonly membershipId: string;
  readonly cookie: string;
  readonly email: string;
}

describe('Office ownership (ADR-0011 section 3)', () => {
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

  async function signedInUser(email: string) {
    const { userDirectory, passwordHasher } = harness.container;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name: email,
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    const res = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: harness.env.WEB_PUBLIC_ORIGIN },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(res);
    return { userId: user.id, cookie: jar.toHeader() };
  }

  async function join(
    tenantId: TenantId,
    email: string,
    roleId: string | null = null,
  ): Promise<Person> {
    const user = await signedInUser(email);
    const membership = await harness.container.tenancyRepo.insertMembership({
      tenantId,
      userId: user.userId as never,
      email,
      name: email,
      roleId,
      status: 'active',
    });
    return { membershipId: membership.id, cookie: user.cookie, email };
  }

  function send(person: Person, method: string, path: string, body?: unknown) {
    return harness.app.request(path, {
      method,
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: person.cookie,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  async function expectError(res: Response, status: number, code: string): Promise<void> {
    const body = (await res.json()) as { error?: { code?: string }; code?: string };
    expect([res.status, body.error?.code ?? body.code]).toEqual([status, code]);
  }

  async function setup() {
    const { authzRepo, tenancyRepo } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: 'Own Co', slug: 'own-co' });
    const tenantId = asTenantId(tenant.id);
    const boss = await join(tenantId, 'boss@own.test', roles.tenant_owner);
    const base = `/api/v1/tenants/${tenantId}`;

    const createOffice = async (slug: string): Promise<OfficeId> => {
      const res = await send(boss, 'POST', `${base}/offices`, { name: slug, slug });
      expect(res.status).toBe(201);
      return asOfficeId(((await res.json()) as { id: string }).id);
    };
    const officeId = await createOffice('main');
    const office = `${base}/offices/${officeId}`;
    // Managing members from inside the office needs the members module.
    await harness.container.officeModuleRepo.enableModule({
      tenantId,
      officeId,
      moduleKey: 'members',
      enabledBy: null,
    });

    const customRole = async (
      scopeType: 'tenant' | 'office',
      key: string,
      permissions: readonly string[],
    ) =>
      (
        await authzRepo.insertCustomRole({
          tenantId,
          officeId: scopeType === 'office' ? officeId : null,
          scopeType,
          key,
          name: key,
          permissions: permissions as never,
        })
      ).id;

    const staffRoleId = await customRole('office', 'staff', ['office.profile.read']);

    const assignOwner = (actor: Person, membershipId: string, at = office) =>
      send(actor, 'PUT', `${at}/owner`, { membershipId });
    const transfer = (actor: Person, targetMembershipId: string) =>
      send(actor, 'POST', `${office}/ownership/transfer`, { targetMembershipId });
    const addFromTenant = (actor: Person, membershipId: string, roleId = staffRoleId) =>
      send(actor, 'POST', `${office}/tenant-members`, { membershipId, roleId });

    return {
      roles,
      tenantId,
      boss,
      base,
      office,
      officeId,
      createOffice,
      customRole,
      staffRoleId,
      assignOwner,
      transfer,
      addFromTenant,
    };
  }

  /** An office with an owner and one more member, both without any tenant role. */
  async function setupOwned() {
    const ctx = await setup();
    const owner = await join(ctx.tenantId, 'owner@own.test');
    const member = await join(ctx.tenantId, 'member@own.test');
    expect((await ctx.assignOwner(ctx.boss, owner.membershipId)).status).toBe(200);
    expect((await ctx.addFromTenant(ctx.boss, member.membershipId)).status).toBe(201);
    return { ...ctx, owner, member };
  }

  async function ownerRows(officeId: OfficeId) {
    const result = await harness.container.db.execute(
      sql`SELECT membership_id FROM office_assignments
          WHERE office_id = ${officeId} AND is_owner AND status = 'active'`,
    );
    return result.rows.map((row) => row.membership_id);
  }

  async function auditActions(targetId: string) {
    const result = await harness.container.db.execute(
      sql`SELECT action FROM audit_logs WHERE target_id = ${targetId} ORDER BY created_at, id`,
    );
    return result.rows.map((row) => row.action);
  }

  async function assignmentOf(tenantId: TenantId, officeId: OfficeId, person: Person) {
    const assignment =
      await harness.container.tenancyRepo.findOfficeAssignmentByOfficeAndMembership(
        tenantId,
        officeId,
        person.membershipId,
      );
    if (!assignment) throw new Error('Expected an assignment');
    return assignment;
  }

  describe('happy paths', () => {
    it('starts a new office without an owner; the Tenant Owner assigns self and can open it', async () => {
      const ctx = await setup();
      const before = await send(ctx.boss, 'GET', `${ctx.base}/offices`);
      expect(await before.json()).toMatchObject([{ id: ctx.officeId, owner: null }]);
      expect((await send(ctx.boss, 'GET', ctx.office)).status).toBe(403);

      const res = await ctx.assignOwner(ctx.boss, ctx.boss.membershipId);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ previousOwnerMembershipId: null });

      const owner = { membershipId: ctx.boss.membershipId, email: ctx.boss.email };
      const detail = await send(ctx.boss, 'GET', ctx.office);
      expect(detail.status).toBe(200);
      expect(await detail.json()).toMatchObject({ officeRoleKey: 'office_owner', owner });
      const list = await send(ctx.boss, 'GET', `${ctx.base}/offices`);
      expect(await list.json()).toMatchObject([{ owner }]);
      expect(await auditActions(ctx.officeId)).toContain('office.owner_assigned');
    });

    it('lets the Office Owner transfer to a member, changing access for both', async () => {
      const ctx = await setupOwned();
      expect((await send(ctx.member, 'GET', ctx.office)).status).toBe(200);
      const { id: previousAssignmentId } = await assignmentOf(
        ctx.tenantId,
        ctx.officeId,
        ctx.owner,
      );
      await harness.container.tenancyRepo.attachOfficeAssignmentCustomRole({
        tenantId: ctx.tenantId,
        officeId: ctx.officeId,
        assignmentId: previousAssignmentId,
        roleId: ctx.staffRoleId,
      });

      const res = await ctx.transfer(ctx.owner, ctx.member.membershipId);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        owner: { membershipId: ctx.member.membershipId },
        previousOwnerMembershipId: ctx.owner.membershipId,
      });

      // The old owner stays a member with no role at all.
      expect(await assignmentOf(ctx.tenantId, ctx.officeId, ctx.owner)).toMatchObject({
        status: 'active',
        roleId: null,
        isOwner: false,
      });
      expect((await send(ctx.owner, 'GET', ctx.office)).status).toBe(403);
      const detail = await send(ctx.member, 'GET', ctx.office);
      expect(await detail.json()).toMatchObject({ officeRoleKey: 'office_owner' });
      const audit = await harness.container.db.execute(
        sql`SELECT metadata FROM audit_logs WHERE action = 'office.ownership_transferred'`,
      );
      expect(audit.rows[0]?.metadata).toMatchObject({
        previousOwnerMembershipId: ctx.owner.membershipId,
        newOwnerMembershipId: ctx.member.membershipId,
        previousOwnerRemovedCustomRoleIds: [ctx.staffRoleId],
      });
    });

    it('lets a custom tenant role with the key add a member and itself to an office', async () => {
      const ctx = await setup();
      const adderRoleId = await ctx.customRole('tenant', 'adder', ['tenant.office.member.assign']);
      const adder = await join(ctx.tenantId, 'adder@own.test', adderRoleId);
      const person = await join(ctx.tenantId, 'person@own.test');

      expect((await ctx.addFromTenant(adder, person.membershipId)).status).toBe(201);
      const self = await ctx.addFromTenant(adder, adder.membershipId);
      expect(self.status).toBe(201);
      expect(await self.json()).toMatchObject({ roleKey: 'staff', userEmail: adder.email });
      expect((await send(adder, 'GET', ctx.office)).status).toBe(200);

      const added = await assignmentOf(ctx.tenantId, ctx.officeId, person);
      expect(await auditActions(added.id)).toEqual(['office_assignment.added_by_tenant']);
    });
  });

  describe('edge cases', () => {
    it('lets one person own the tenant and several offices', async () => {
      const ctx = await setup();
      const second = await ctx.createOffice('second');
      expect((await ctx.assignOwner(ctx.boss, ctx.boss.membershipId)).status).toBe(200);
      const res = await ctx.assignOwner(
        ctx.boss,
        ctx.boss.membershipId,
        `${ctx.base}/offices/${second}`,
      );
      expect(res.status).toBe(200);
      expect(await ownerRows(ctx.officeId)).toEqual([ctx.boss.membershipId]);
      expect(await ownerRows(second)).toEqual([ctx.boss.membershipId]);
    });

    it('changes nothing when the current owner is assigned again', async () => {
      const ctx = await setupOwned();
      const before = await auditActions(ctx.officeId);
      expect((await ctx.assignOwner(ctx.boss, ctx.owner.membershipId)).status).toBe(200);
      expect((await ctx.transfer(ctx.owner, ctx.owner.membershipId)).status).toBe(200);
      expect(await auditActions(ctx.officeId)).toEqual(before);
      expect(await ownerRows(ctx.officeId)).toEqual([ctx.owner.membershipId]);
    });

    it('leaves exactly one owner after two transfers at the same moment', async () => {
      const ctx = await setupOwned();
      const other = await join(ctx.tenantId, 'other@own.test');
      expect((await ctx.addFromTenant(ctx.boss, other.membershipId)).status).toBe(201);

      const results = await Promise.all([
        ctx.transfer(ctx.owner, ctx.member.membershipId),
        ctx.transfer(ctx.owner, other.membershipId),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
      expect(await ownerRows(ctx.officeId)).toHaveLength(1);

      const assigned = await Promise.all([
        ctx.assignOwner(ctx.boss, ctx.member.membershipId),
        ctx.assignOwner(ctx.boss, other.membershipId),
      ]);
      expect(assigned.map((r) => r.status)).toEqual([200, 200]);
      expect(await ownerRows(ctx.officeId)).toHaveLength(1);
    });

    it('lets the Tenant Owner transfer, then move ownership of the archived office', async () => {
      const ctx = await setupOwned();
      expect((await ctx.transfer(ctx.boss, ctx.member.membershipId)).status).toBe(200);

      expect((await send(ctx.boss, 'PATCH', ctx.office, { status: 'archived' })).status).toBe(200);
      expect((await ctx.assignOwner(ctx.boss, ctx.boss.membershipId)).status).toBe(200);
      expect((await send(ctx.boss, 'PATCH', ctx.office, { status: 'active' })).status).toBe(200);
      expect(await ownerRows(ctx.officeId)).toEqual([ctx.boss.membershipId]);
    });

    it('leaves the old Tenant Owner without a tenant role after a tenant transfer', async () => {
      const ctx = await setupOwned();
      const res = await send(ctx.boss, 'POST', `${ctx.base}/ownership/transfer`, {
        targetMembershipId: ctx.member.membershipId,
      });
      expect(res.status).toBe(200);
      const previous = await harness.container.tenancyRepo.findMembershipById(
        ctx.tenantId,
        ctx.boss.membershipId,
      );
      expect(previous?.roleId).toBeNull();
      expect(await ownerRows(ctx.officeId)).toEqual([ctx.owner.membershipId]);
    });
  });

  describe('assignable office roles', () => {
    const listRoles = (actor: Person, office: string) =>
      send(actor, 'GET', `${office}/assignable-roles`);

    it('names the roles of the office for the key holder, without Office Owner', async () => {
      const ctx = await setup();
      const { authzRepo } = harness.container;
      const adderRoleId = await ctx.customRole('tenant', 'adder', ['tenant.office.member.assign']);
      const adder = await join(ctx.tenantId, 'adder@own.test', adderRoleId);
      const tenantWide = await authzRepo.insertCustomRole({
        tenantId: ctx.tenantId,
        officeId: null,
        scopeType: 'office',
        key: 'auditor',
        name: 'auditor',
        permissions: ['office.profile.read'],
      });
      const secondOfficeId = await ctx.createOffice('second');
      await authzRepo.insertCustomRole({
        tenantId: ctx.tenantId,
        officeId: secondOfficeId,
        scopeType: 'office',
        key: 'elsewhere',
        name: 'elsewhere',
        permissions: ['office.profile.read'],
      });

      const res = await listRoles(adder, ctx.office);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([
        { id: tenantWide.id, key: 'auditor', name: 'auditor' },
        { id: ctx.staffRoleId, key: 'staff', name: 'staff' },
      ]);
    });

    it('refuses a missing key, an archived office and another tenant', async () => {
      const ctx = await setup();
      const readerRoleId = await ctx.customRole('tenant', 'reader', ['tenant.office.read']);
      const reader = await join(ctx.tenantId, 'reader@own.test', readerRoleId);
      expect((await listRoles(reader, ctx.office)).status).toBe(403);

      const { tenancyRepo } = harness.container;
      const otherTenant = await tenancyRepo.insertTenant({ name: 'Else', slug: 'else-co' });
      const foreignOffice = await tenancyRepo.insertOffice({
        tenantId: asTenantId(otherTenant.id),
        name: 'Foreign',
        slug: 'foreign',
      });
      await expectError(
        await listRoles(ctx.boss, `${ctx.base}/offices/${foreignOffice.id}`),
        404,
        'OFFICE_NOT_FOUND',
      );

      expect((await send(ctx.boss, 'PATCH', ctx.office, { status: 'archived' })).status).toBe(200);
      await expectError(await listRoles(ctx.boss, ctx.office), 404, 'OFFICE_NOT_FOUND');
    });
  });

  describe('error cases', () => {
    it('never lets a custom role assign or transfer, whatever grantable keys it holds', async () => {
      const ctx = await setupOwned();
      const grantable = (scope: 'tenant' | 'office') =>
        PERMISSION_CATALOG.map((entry) => entry.key).filter((key) =>
          isPermissionEligibleForCustomRole(key, scope),
        );
      const tenantRoleId = await ctx.customRole('tenant', 'everything', grantable('tenant'));
      const officeRoleId = await ctx.customRole('office', 'all-office', grantable('office'));
      const almost = await join(ctx.tenantId, 'almost@own.test', tenantRoleId);
      expect((await ctx.addFromTenant(ctx.boss, almost.membershipId, officeRoleId)).status).toBe(
        201,
      );

      expect((await ctx.assignOwner(almost, almost.membershipId)).status).toBe(403);
      expect((await ctx.transfer(almost, almost.membershipId)).status).toBe(403);
      expect(await ownerRows(ctx.officeId)).toEqual([ctx.owner.membershipId]);
    });

    it('refuses a suspended target, another tenant and a non-member of the office', async () => {
      const ctx = await setupOwned();
      const { tenancyRepo } = harness.container;
      const otherTenant = await tenancyRepo.insertTenant({ name: 'Else', slug: 'else-co' });
      const stranger = await join(asTenantId(otherTenant.id), 'stranger@else.test');
      const outsider = await join(ctx.tenantId, 'outsider@own.test');

      await expectError(
        await ctx.transfer(ctx.owner, stranger.membershipId),
        404,
        'MEMBERSHIP_NOT_FOUND',
      );
      await expectError(
        await ctx.assignOwner(ctx.boss, stranger.membershipId),
        404,
        'MEMBERSHIP_NOT_FOUND',
      );
      await expectError(
        await ctx.transfer(ctx.owner, outsider.membershipId),
        404,
        'OFFICE_ASSIGNMENT_NOT_FOUND',
      );
      await tenancyRepo.updateMembershipStatus({
        tenantId: ctx.tenantId,
        membershipId: ctx.member.membershipId,
        status: 'suspended',
      });
      await expectError(
        await ctx.transfer(ctx.owner, ctx.member.membershipId),
        403,
        'TENANT_MEMBERSHIP_INACTIVE',
      );
      await expectError(
        await ctx.assignOwner(ctx.boss, ctx.member.membershipId),
        403,
        'TENANT_MEMBERSHIP_INACTIVE',
      );
      expect(await ownerRows(ctx.officeId)).toEqual([ctx.owner.membershipId]);
    });

    it('protects the owner from suspension, removal and role changes until ownership moved', async () => {
      const ctx = await setupOwned();
      const { id } = await assignmentOf(ctx.tenantId, ctx.officeId, ctx.owner);
      const membership = `${ctx.base}/members/${ctx.owner.membershipId}`;
      const assignment = `${ctx.office}/members/${id}`;

      const refused = [
        () => send(ctx.boss, 'PATCH', `${membership}/status`, { status: 'suspended' }),
        () => send(ctx.boss, 'PATCH', `${membership}/status`, { status: 'revoked' }),
        () => send(ctx.boss, 'DELETE', membership),
        () => send(ctx.owner, 'PATCH', assignment, { status: 'revoked' }),
        () => send(ctx.owner, 'PATCH', assignment, { roleId: ctx.staffRoleId }),
        () => send(ctx.owner, 'PATCH', assignment, { roleId: null }),
        () =>
          send(ctx.owner, 'POST', `${ctx.office}/members`, {
            membershipId: ctx.owner.membershipId,
            roleId: ctx.staffRoleId,
          }),
      ];
      for (const attempt of refused) {
        await expectError(await attempt(), 409, 'OFFICE_OWNER_PROTECTED');
      }
      expect(await ownerRows(ctx.officeId)).toEqual([ctx.owner.membershipId]);

      expect((await ctx.transfer(ctx.owner, ctx.member.membershipId)).status).toBe(200);
      const suspended = await send(ctx.boss, 'PATCH', `${membership}/status`, {
        status: 'suspended',
      });
      expect(suspended.status).toBe(200);
    });

    it('refuses the Office Owner role, a missing key and an existing member when adding', async () => {
      const ctx = await setupOwned();
      const person = await join(ctx.tenantId, 'person@own.test');
      const readerRoleId = await ctx.customRole('tenant', 'reader', ['tenant.office.read']);
      const reader = await join(ctx.tenantId, 'reader@own.test', readerRoleId);

      expect((await ctx.addFromTenant(reader, person.membershipId)).status).toBe(403);
      await expectError(
        await ctx.addFromTenant(ctx.boss, person.membershipId, ctx.roles.office_owner),
        403,
        'OWNER_ROLE_ASSIGNMENT_FORBIDDEN',
      );
      await expectError(
        await ctx.addFromTenant(ctx.boss, ctx.owner.membershipId),
        409,
        'OFFICE_MEMBER_ALREADY_EXISTS',
      );
    });

    it("refuses another tenant's office, another tenant's member and another office's role", async () => {
      const ctx = await setupOwned();
      const { tenancyRepo, authzRepo } = harness.container;
      const otherTenant = await tenancyRepo.insertTenant({ name: 'Else', slug: 'else-co' });
      const otherTenantId = asTenantId(otherTenant.id);
      const stranger = await join(otherTenantId, 'stranger@else.test');
      const foreignOffice = await tenancyRepo.insertOffice({
        tenantId: otherTenantId,
        name: 'Foreign',
        slug: 'foreign',
      });
      const at = `${ctx.base}/offices/${foreignOffice.id}`;

      await expectError(
        await ctx.assignOwner(ctx.boss, ctx.boss.membershipId, at),
        404,
        'OFFICE_NOT_FOUND',
      );
      await expectError(
        await send(ctx.boss, 'POST', `${at}/ownership/transfer`, {
          targetMembershipId: ctx.member.membershipId,
        }),
        404,
        'OFFICE_NOT_FOUND',
      );
      await expectError(
        await send(ctx.boss, 'POST', `${at}/tenant-members`, {
          membershipId: ctx.member.membershipId,
          roleId: ctx.staffRoleId,
        }),
        404,
        'OFFICE_NOT_FOUND',
      );
      await expectError(
        await ctx.addFromTenant(ctx.boss, stranger.membershipId),
        404,
        'MEMBERSHIP_NOT_FOUND',
      );

      const secondOfficeId = await ctx.createOffice('second');
      const elsewhere = await authzRepo.insertCustomRole({
        tenantId: ctx.tenantId,
        officeId: secondOfficeId,
        scopeType: 'office',
        key: 'elsewhere',
        name: 'Elsewhere',
        permissions: ['office.profile.read'],
      });
      const person = await join(ctx.tenantId, 'person@own.test');
      await expectError(
        await ctx.addFromTenant(ctx.boss, person.membershipId, elsewhere.id),
        403,
        'CROSS_OFFICE_ROLE_DENIED',
      );
    });

    it('keeps archiving for the Tenant Owner only', async () => {
      const ctx = await setup();
      const roleId = await ctx.customRole('tenant', 'opener', ['office.create', 'office.read']);
      const opener = await join(ctx.tenantId, 'opener@own.test', roleId);

      await expectError(
        await send(opener, 'PATCH', ctx.office, { status: 'archived' }),
        403,
        'OFFICE_ARCHIVE_OWNER_ONLY',
      );
    });

    it('lets the database refuse a second active owner', async () => {
      const ctx = await setupOwned();
      await expect(
        harness.container.tenancyRepo.insertOfficeAssignment({
          tenantId: ctx.tenantId,
          officeId: ctx.officeId,
          membershipId: ctx.member.membershipId,
          roleId: ctx.roles.office_owner,
        }),
      ).rejects.toThrow();
    });
  });
});
