import { createHmac } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
import {
  tenantInvitations,
  tenantMemberships,
} from '../../src/modules/tenancy/infrastructure/schema.js';
import {
  createTestHarness,
  extractFirstUrl,
  TestCookieJar,
  type TestHarness,
} from '../helpers/test-harness.js';

function generateTotpCodeFromUri(totpUri: string): string {
  const url = new URL(totpUri);
  const secretBase32 = url.searchParams.get('secret');
  if (!secretBase32) {
    throw new Error(`Missing secret in TOTP URI: ${totpUri}`);
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of secretBase32.toUpperCase().replace(/=+$/, '')) {
    const val = alphabet.indexOf(char);
    if (val >= 0) bits += val.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  }
  const key = Buffer.from(bytes);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', key).update(msg).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const code =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    (((hmac[offset + 1] ?? 0) & 0xff) << 16) |
    (((hmac[offset + 2] ?? 0) & 0xff) << 8) |
    ((hmac[offset + 3] ?? 0) & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

async function enableTotpMfa(
  harness: TestHarness,
  jar: TestCookieJar,
  password: string,
): Promise<void> {
  const remainingSeconds = 30 - (Math.floor(Date.now() / 1000) % 30);
  if (remainingSeconds < 3) {
    await new Promise((resolve) => setTimeout(resolve, (remainingSeconds + 1) * 1000));
  }
  const enableRes = await harness.app.request('/api/auth/two-factor/enable', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: harness.env.WEB_PUBLIC_ORIGIN,
      cookie: jar.toHeader(),
    },
    body: JSON.stringify({ password }),
  });
  expect(enableRes.status).toBe(200);
  const { totpURI } = (await enableRes.json()) as { totpURI: string };
  const code = generateTotpCodeFromUri(totpURI);
  const verifyRes = await harness.app.request('/api/auth/two-factor/verify-totp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: harness.env.WEB_PUBLIC_ORIGIN,
      cookie: jar.toHeader(),
    },
    body: JSON.stringify({ code }),
  });
  expect(verifyRes.status).toBe(200);
  jar.ingest(verifyRes);
}

async function registerAndVerifyUser(
  harness: TestHarness,
  params: { name: string; email: string; password: string },
): Promise<{ jar: TestCookieJar; userId: string }> {
  harness.emailSpy.clear();
  const signUpRes = await harness.app.request('/api/auth/sign-up/email', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: harness.env.WEB_PUBLIC_ORIGIN,
    },
    body: JSON.stringify(params),
  });
  expect(signUpRes.status).toBe(200);
  const signUpJson = (await signUpRes.json()) as { user: { id: string } };

  const verifyUrl = new URL(extractFirstUrl(harness.emailSpy.sent[0]!.text));
  const jar = new TestCookieJar();
  const verifyRes = await harness.app.request(`${verifyUrl.pathname}${verifyUrl.search}`, {
    method: 'GET',
    headers: { origin: harness.env.WEB_PUBLIC_ORIGIN },
  });
  expect([200, 302]).toContain(verifyRes.status);
  jar.ingest(verifyRes);
  return { jar, userId: signUpJson.user.id };
}

function extractTokenFromInviteEmail(emailText: string): string {
  const url = new URL(extractFirstUrl(emailText));
  const token = url.searchParams.get('token');
  if (!token) {
    throw new Error(`Missing token param in invitation email: ${emailText}`);
  }
  return token;
}

describe('Authz, Tenancy Invitations, Memberships, Custom Roles & Platform Oversight', () => {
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

  it('handles tenant-local member onboarding (zero universal user), sub-platform login/password reset, duplicate-invite & permanent delete guards, ownership promotion to universal user, custom roles, and audit logs', async () => {
    const owner = await registerAndVerifyUser(harness, {
      name: 'Owner One',
      email: 'owner@alpha.test',
      password: 'StrongPassword#2026!',
    });
    const bob = await registerAndVerifyUser(harness, {
      name: 'Bob Outsider',
      email: 'bob@beta.test',
      password: 'StrongPassword#2026!',
    });

    // Owner creates Tenant A ("alpha-corp") with two offices (Dhaka, Chattogram) and also creates Tenant A2 ("alpha-two")
    const tenantARes = await harness.app.request('/api/v1/tenants', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({ name: 'Alpha Corp', slug: 'alpha-corp' }),
    });
    expect(tenantARes.status).toBe(201);
    const tenantA = (await tenantARes.json()) as { id: string; slug: string };

    const tenantA2Res = await harness.app.request('/api/v1/tenants', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({ name: 'Alpha Two', slug: 'alpha-two' }),
    });
    expect(tenantA2Res.status).toBe(201);

    const ownerTenantsRes = await harness.app.request('/api/v1/tenants', {
      headers: { cookie: owner.jar.toHeader() },
    });
    expect(ownerTenantsRes.status).toBe(200);
    expect((await ownerTenantsRes.json()) as unknown[]).toHaveLength(2);

    const dhakaRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({ name: 'Dhaka', slug: 'dhaka' }),
    });
    expect(dhakaRes.status).toBe(201);
    const dhaka = (await dhakaRes.json()) as { id: string };

    const ctgRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({ name: 'Chattogram', slug: 'chattogram' }),
    });
    expect(ctgRes.status).toBe(201);
    const ctg = (await ctgRes.json()) as { id: string };
    for (const moduleKey of ['office_config', 'members', 'roles'] as const) {
      await harness.container.officeModuleRepo.enableModule({
        tenantId: asTenantId(tenantA.id),
        officeId: asOfficeId(dhaka.id),
        moduleKey,
        enabledBy: null,
      });
    }

    // Bob creates Tenant B
    const tenantBRes = await harness.app.request('/api/v1/tenants', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: bob.jar.toHeader(),
      },
      body: JSON.stringify({ name: 'Beta Corp', slug: 'beta-corp' }),
    });
    expect(tenantBRes.status).toBe(201);
    const tenantB = (await tenantBRes.json()) as { id: string };

    // List permissions and roles for Tenant A
    const permsRes = await harness.app.request('/api/v1/permissions', {
      method: 'GET',
      headers: { cookie: owner.jar.toHeader() },
    });
    expect(permsRes.status).toBe(200);
    const perms = (await permsRes.json()) as Array<{ key: string }>;
    expect(perms.some((p) => p.key === 'office.client.read')).toBe(true);
    expect(perms.some((p) => p.key === 'platform.legacy.crud')).toBe(false);

    const rolesRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/roles`, {
      method: 'GET',
      headers: { cookie: owner.jar.toHeader() },
    });
    expect(rolesRes.status).toBe(200);
    const roles = (await rolesRes.json()) as Array<{
      id: string;
      key: string;
      scopeType: string;
      isSystem: boolean;
    }>;
    const tenantOwnerRole = roles.find((r) => r.key === 'tenant_owner')!;
    const officeOwnerRole = roles.find((r) => r.key === 'office_owner')!;
    const seededOwnerMembership =
      await harness.container.tenancyRepo.findMembershipByTenantAndEmail(
        asTenantId(tenantA.id),
        'owner@alpha.test',
      );
    if (seededOwnerMembership) {
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId: asTenantId(tenantA.id),
        officeId: asOfficeId(dhaka.id),
        membershipId: seededOwnerMembership.id,
        roleId: officeOwnerRole.id,
      });
    }
    const officeManagerRole = await harness.container.authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantA.id),
      officeId: asOfficeId(dhaka.id),
      scopeType: 'office',
      key: 'dhaka-manager',
      name: 'Dhaka Manager',
      permissions: [
        'office.profile.read',
        'office.profile.update',
        'office.member.read',
        'office.member.add',
        'office.member.update',
      ],
    });
    const tenantAdminRole = await harness.container.authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantA.id),
      officeId: null,
      scopeType: 'tenant',
      key: 'tenant-admin',
      name: 'Tenant Admin',
      permissions: ['tenant.read', 'tenant.member.read', 'office.create', 'office.read'],
    });
    const officeMemberRole = await harness.container.authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantA.id),
      officeId: asOfficeId(dhaka.id),
      scopeType: 'office',
      key: 'office-member',
      name: 'Office Member',
      permissions: ['office.profile.read', 'office.member.read'],
    });

    // Cannot invite directly as tenant_owner
    const ownerInviteDenied = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/invitations`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ email: 'direct-owner@alpha.test', roleId: tenantOwnerRole.id }),
      },
    );
    expect(ownerInviteDenied.status).toBe(403);

    // Custom Role security guards
    const badReservedRoleRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/roles`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({
        key: 'tenant_owner',
        name: 'Fake Owner',
        scopeType: 'tenant',
        permissions: ['tenant.member.read'],
      }),
    });
    expect(badReservedRoleRes.status).toBe(409);

    const badLegacyHoldRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/roles`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({
        key: 'legacy-role',
        name: 'Legacy Hold',
        scopeType: 'tenant',
        permissions: ['platform.legacy.crud'],
      }),
    });
    expect(badLegacyHoldRes.status).toBe(403);

    const badScopePermRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/roles`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({
        key: 'bad-office-role',
        name: 'Bad Office Role',
        scopeType: 'office',
        officeId: dhaka.id,
        permissions: ['tenant.member.invite'],
      }),
    });
    expect(badScopePermRes.status).toBe(403);

    // Owner creates custom tenant role ("member-viewer") and custom office role ("dhaka-lead")
    const customTenantRoleRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/roles`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({
        key: 'member-viewer',
        name: 'Member Viewer',
        scopeType: 'tenant',
        permissions: ['tenant.read', 'office.read', 'tenant.member.read'],
      }),
    });
    expect(customTenantRoleRes.status).toBe(201);
    const customTenantRole = (await customTenantRoleRes.json()) as { id: string; key: string };

    const customOfficeRoleRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/roles`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({
        key: 'dhaka-lead',
        name: 'Dhaka Lead',
        scopeType: 'office',
        officeId: dhaka.id,
        permissions: ['office.profile.read', 'office.member.read', 'office.member.add'],
      }),
    });
    expect(customOfficeRoleRes.status).toBe(201);
    const customOfficeRole = (await customOfficeRoleRes.json()) as { id: string };

    // System role is immutable
    const patchSystemRoleRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/roles/${tenantOwnerRole.id}`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ name: 'Hacked Admin' }),
      },
    );
    expect(patchSystemRoleRes.status).toBe(403);

    // Owner invites Alice with customTenantRole + Dhaka office assignment
    harness.emailSpy.clear();
    const inviteAliceRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/invitations`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({
        email: 'alice@alpha.test',
        roleId: customTenantRole.id,
        officeId: dhaka.id,
        officeRoleId: officeMemberRole.id,
      }),
    });
    expect(inviteAliceRes.status).toBe(201);
    const aliceInvite = (await inviteAliceRes.json()) as { id: string };
    expect(harness.emailSpy.sent).toHaveLength(1);
    const aliceInviteUrl = extractFirstUrl(harness.emailSpy.sent[0]!.text);
    expect(aliceInviteUrl).toContain('/t/alpha-corp/invitations/accept?token=');
    const aliceToken = extractTokenFromInviteEmail(harness.emailSpy.sent[0]!.text);

    // Raw token is NEVER stored in DB
    const storedInvites = await harness.container.db
      .select()
      .from(tenantInvitations)
      .where(eq(tenantInvitations.id, aliceInvite.id));
    expect(storedInvites[0]?.tokenHash).not.toBe(aliceToken);

    // Duplicate pending invitation is rejected (409)
    const dupInviteRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/invitations`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({
        email: 'alice@alpha.test',
        roleId: customTenantRole.id,
      }),
    });
    expect(dupInviteRes.status).toBe(409);

    // Invitation preview works on alpha-corp sub-platform and rejects wrong tenant slug
    const previewWrongTenant = await harness.app.request(
      `/api/v1/t/beta-corp/invitations/preview?token=${encodeURIComponent(aliceToken)}`,
    );
    expect(previewWrongTenant.status).toBe(404);

    const previewRes = await harness.app.request(
      `/api/v1/t/alpha-corp/invitations/preview?token=${encodeURIComponent(aliceToken)}`,
    );
    expect(previewRes.status).toBe(200);
    expect(await previewRes.json()).toMatchObject({
      email: 'alice@alpha.test',
      tenantSlug: 'alpha-corp',
      status: 'pending',
    });

    // Bob cannot read or revoke Tenant A's invitations -> 403
    const crossTenantInvites = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/invitations`,
      {
        method: 'GET',
        headers: { cookie: bob.jar.toHeader() },
      },
    );
    expect(crossTenantInvites.status).toBe(403);

    // Alice clicks invite link and creates a tenant-local account (ZERO row in platform user table!)
    const alicePassword = 'AliceMemberPassword#2026!';
    const aliceJar = new TestCookieJar();
    const aliceAcceptRes = await harness.app.request('/api/v1/t/alpha-corp/invitations/accept', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        token: aliceToken,
        name: 'Alice Member',
        password: alicePassword,
      }),
    });
    expect(aliceAcceptRes.status).toBe(200);
    aliceJar.ingest(aliceAcceptRes);
    const aliceAccepted = (await aliceAcceptRes.json()) as {
      membershipId: string;
      officeAssignmentId: string;
      roleKey: string;
      accountType: string;
    };
    expect(aliceAccepted.roleKey).toBe('member-viewer');
    expect(aliceAccepted.accountType).toBe('tenant_local');
    expect(aliceAccepted.officeAssignmentId).toBeTruthy();

    // Verify ZERO universal user row was created for alice@alpha.test
    const aliceUsers = await harness.container.db
      .select()
      .from(authUsers)
      .where(eq(authUsers.email, 'alice@alpha.test'));
    expect(aliceUsers).toHaveLength(0);

    // Tenant-local member CANNOT access universal /api/v1/me, /api/v1/tenants, or Tenant B
    expect(
      (await harness.app.request('/api/v1/me', { headers: { cookie: aliceJar.toHeader() } }))
        .status,
    ).toBe(401);
    expect(
      (await harness.app.request('/api/v1/tenants', { headers: { cookie: aliceJar.toHeader() } }))
        .status,
    ).toBe(401);
    expect(
      (
        await harness.app.request('/api/v1/tenants', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: aliceJar.toHeader(),
          },
          body: JSON.stringify({ name: 'Rogue Tenant', slug: 'rogue-tenant' }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantB.id}/offices`, {
          headers: { cookie: aliceJar.toHeader() },
        })
      ).status,
    ).toBe(403);

    // Alice can sign out, log in on /t/alpha-corp/auth/login, and reset password via forgot/reset
    await harness.app.request('/api/v1/t/alpha-corp/auth/logout', {
      method: 'POST',
      headers: { origin: harness.env.WEB_PUBLIC_ORIGIN, cookie: aliceJar.toHeader() },
    });
    const aliceLoginRes = await harness.app.request('/api/v1/t/alpha-corp/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: harness.env.WEB_PUBLIC_ORIGIN },
      body: JSON.stringify({ email: 'alice@alpha.test', password: alicePassword }),
    });
    expect(aliceLoginRes.status).toBe(200);
    const staleAliceJar = new TestCookieJar();
    staleAliceJar.ingest(aliceLoginRes);

    harness.emailSpy.clear();
    const forgotRes = await harness.app.request('/api/v1/t/alpha-corp/auth/forgot-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: harness.env.WEB_PUBLIC_ORIGIN },
      body: JSON.stringify({ email: 'alice@alpha.test' }),
    });
    expect(forgotRes.status).toBe(200);
    await harness.container.backgroundTasks.idle();
    expect(harness.emailSpy.sent).toHaveLength(1);
    const resetToken = extractTokenFromInviteEmail(harness.emailSpy.sent[0]!.text);

    const newAlicePassword = 'AliceResetPassword#2026!';
    const resetRes = await harness.app.request('/api/v1/t/alpha-corp/auth/reset-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: harness.env.WEB_PUBLIC_ORIGIN },
      body: JSON.stringify({ token: resetToken, password: newAlicePassword }),
    });
    expect(resetRes.status).toBe(200);

    // Prior session was invalidated on password reset
    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/members`, {
          headers: { cookie: staleAliceJar.toHeader() },
        })
      ).status,
    ).toBe(401);

    const aliceReLogin = await harness.app.request('/api/v1/t/alpha-corp/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: harness.env.WEB_PUBLIC_ORIGIN },
      body: JSON.stringify({ email: 'alice@alpha.test', password: newAlicePassword }),
    });
    expect(aliceReLogin.status).toBe(200);
    aliceJar.clear();
    aliceJar.ingest(aliceReLogin);

    // Deleting an in-use custom role is blocked (409)
    const deleteUsedRoleRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/roles/${customTenantRole.id}`,
      {
        method: 'DELETE',
        headers: {
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
      },
    );
    expect(deleteUsedRoleRes.status).toBe(409);

    // Alice has Dhaka office access (office_member -> OFFICE_MEMBER_READ), but NOT Chattogram -> 403
    const aliceDhakaRead = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/members`,
      {
        method: 'GET',
        headers: { cookie: aliceJar.toHeader() },
      },
    );
    expect(aliceDhakaRead.status).toBe(200);

    const aliceCtgRead = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${ctg.id}/members`,
      {
        method: 'GET',
        headers: { cookie: aliceJar.toHeader() },
      },
    );
    expect(aliceCtgRead.status).toBe(403);

    // Alice cannot invite others (`member-viewer` lacks `tenant.member.invite`)
    const aliceInviteDenied = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/invitations`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: aliceJar.toHeader(),
        },
        body: JSON.stringify({ email: 'someone@alpha.test', roleId: customTenantRole.id }),
      },
    );
    expect(aliceInviteDenied.status).toBe(403);

    // Owner updates Alice's Dhaka assignment to office_manager
    const patchOfficeAssign = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/members/${aliceAccepted.officeAssignmentId}`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ roleId: officeManagerRole.id }),
      },
    );
    expect(patchOfficeAssign.status).toBe(200);

    // Cross-office role isolation: assigning Chattogram with Dhaka's customOfficeRole fails -> 403
    const crossOfficeRoleAssign = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${ctg.id}/members`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({
          membershipId: aliceAccepted.membershipId,
          roleId: customOfficeRole.id,
        }),
      },
    );
    expect(crossOfficeRoleAssign.status).toBe(403);

    // Owner lists members
    const membersRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/members`, {
      method: 'GET',
      headers: { cookie: owner.jar.toHeader() },
    });
    expect(membersRes.status).toBe(200);
    const members = (await membersRes.json()) as Array<{
      id: string;
      userId: string | null;
      accountType: string;
      roleKey: string;
      officeAssignments: Array<{ id: string }>;
    }>;
    expect(members).toHaveLength(2);
    const ownerMembership = members.find((m) => m.userId === owner.userId)!;
    const aliceMemberRow = members.find((m) => m.id === aliceAccepted.membershipId)!;
    expect(aliceMemberRow.userId).toBeNull();
    expect(aliceMemberRow.accountType).toBe('tenant_local');

    // Last-owner protection: owner cannot demote or suspend themselves while sole active owner
    const lastOwnerDemote = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/members/${ownerMembership.id}/role`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ roleId: tenantAdminRole.id }),
      },
    );
    expect(lastOwnerDemote.status).toBe(409);

    const lastOwnerSuspend = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/members/${ownerMembership.id}/status`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ status: 'suspended' }),
      },
    );
    expect(lastOwnerSuspend.status).toBe(409);

    // Owner suspends Alice -> Alice immediately gets 403 on Tenant A, AND cannot be re-invited while suspended (409)
    const suspendAlice = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/members/${aliceAccepted.membershipId}/status`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ status: 'suspended' }),
      },
    );
    expect(suspendAlice.status).toBe(200);

    const aliceAfterSuspend = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/members`,
      {
        method: 'GET',
        headers: { cookie: aliceJar.toHeader() },
      },
    );
    expect(aliceAfterSuspend.status).toBe(403);

    const reinviteSuspendedRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/invitations`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ email: 'alice@alpha.test', roleId: tenantAdminRole.id }),
      },
    );
    expect(reinviteSuspendedRes.status).toBe(409);

    // Owner reactivates Alice, then transfers ownership -> Alice is promoted to a universal user on main platform!
    const reactivateAlice = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/members/${aliceAccepted.membershipId}/status`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ status: 'active' }),
      },
    );
    expect(reactivateAlice.status).toBe(200);

    harness.emailSpy.clear();
    const transferRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/ownership/transfer`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ targetMembershipId: aliceAccepted.membershipId }),
      },
    );
    expect(transferRes.status).toBe(200);
    expect(await transferRes.json()).toMatchObject({
      promotedMembershipId: aliceAccepted.membershipId,
      promotedToUniversalUser: true,
    });

    // Alice now has a verified universal user row and can sign in on the main platform!
    const alicePromotedUsers = await harness.container.db
      .select()
      .from(authUsers)
      .where(eq(authUsers.email, 'alice@alpha.test'));
    expect(alicePromotedUsers).toHaveLength(1);
    expect(alicePromotedUsers[0]?.emailVerified).toBe(true);

    // Old tenant-local session was revoked upon promotion
    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantA.id}/members`, {
          headers: { cookie: aliceJar.toHeader() },
        })
      ).status,
    ).toBe(401);

    const aliceUniversalSignIn = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ email: 'alice@alpha.test', password: newAlicePassword }),
    });
    expect(aliceUniversalSignIn.status).toBe(200);
    const aliceUniversalJar = new TestCookieJar();
    aliceUniversalJar.ingest(aliceUniversalSignIn);

    const aliceUniversalTenants = await harness.app.request('/api/v1/tenants', {
      headers: { cookie: aliceUniversalJar.toHeader() },
    });
    expect(aliceUniversalTenants.status).toBe(200);
    expect((await aliceUniversalTenants.json()) as Array<{ id: string; roleKey: string }>).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: tenantA.id, roleKey: 'tenant_owner' }),
      ]),
    );

    // Now Alice can delete the unused `customTenantRole` (since neither member uses it now!)
    const deleteUnusedRoleRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/roles/${customTenantRole.id}`,
      {
        method: 'DELETE',
        headers: {
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: aliceUniversalJar.toHeader(),
        },
      },
    );
    expect(deleteUnusedRoleRes.status).toBe(200);

    // Same email can exist independently in Tenant A and Tenant B; permanent deletion unlocks re-invitation
    harness.emailSpy.clear();
    const inviteSharedARes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/invitations`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: aliceUniversalJar.toHeader(),
        },
        body: JSON.stringify({ email: 'shared@multi.test', roleId: tenantAdminRole.id }),
      },
    );
    expect(inviteSharedARes.status).toBe(201);
    const sharedAToken = extractTokenFromInviteEmail(harness.emailSpy.sent[0]!.text);
    const acceptSharedARes = await harness.app.request('/api/v1/t/alpha-corp/invitations/accept', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: harness.env.WEB_PUBLIC_ORIGIN },
      body: JSON.stringify({
        token: sharedAToken,
        name: 'Shared Alpha',
        password: 'SharedPasswordA#2026!',
      }),
    });
    expect(acceptSharedARes.status).toBe(200);
    const sharedAcceptedA = (await acceptSharedARes.json()) as { membershipId: string };

    harness.emailSpy.clear();
    const betaRole = await harness.container.authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantB.id),
      officeId: null,
      scopeType: 'tenant',
      key: 'beta-viewer',
      name: 'Beta Viewer',
      permissions: ['tenant.read'],
    });
    const inviteSharedBRes = await harness.app.request(
      `/api/v1/tenants/${tenantB.id}/invitations`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: bob.jar.toHeader(),
        },
        body: JSON.stringify({ email: 'shared@multi.test', roleId: betaRole.id }),
      },
    );
    expect(inviteSharedBRes.status).toBe(201);
    const sharedBToken = extractTokenFromInviteEmail(harness.emailSpy.sent[0]!.text);
    const acceptSharedBRes = await harness.app.request('/api/v1/t/beta-corp/invitations/accept', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: harness.env.WEB_PUBLIC_ORIGIN },
      body: JSON.stringify({
        token: sharedBToken,
        name: 'Shared Beta',
        password: 'SharedPasswordB#2026!',
      }),
    });
    expect(acceptSharedBRes.status).toBe(200);

    // Still zero universal user rows for shared@multi.test
    expect(
      await harness.container.db
        .select()
        .from(authUsers)
        .where(eq(authUsers.email, 'shared@multi.test')),
    ).toHaveLength(0);

    // Revoking does NOT allow re-invitation, only permanent deletion does!
    expect(
      (
        await harness.app.request(
          `/api/v1/tenants/${tenantA.id}/members/${sharedAcceptedA.membershipId}/status`,
          {
            method: 'PATCH',
            headers: {
              'content-type': 'application/json',
              origin: harness.env.WEB_PUBLIC_ORIGIN,
              cookie: aliceUniversalJar.toHeader(),
            },
            body: JSON.stringify({ status: 'revoked' }),
          },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantA.id}/invitations`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: aliceUniversalJar.toHeader(),
          },
          body: JSON.stringify({ email: 'shared@multi.test', roleId: tenantAdminRole.id }),
        })
      ).status,
    ).toBe(409);

    const permanentDeleteRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/members/${sharedAcceptedA.membershipId}`,
      {
        method: 'DELETE',
        headers: {
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: aliceUniversalJar.toHeader(),
        },
      },
    );
    expect(permanentDeleteRes.status).toBe(200);

    // Now re-inviting shared@multi.test into Tenant A succeeds!
    const reinviteAfterDelete = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/invitations`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: aliceUniversalJar.toHeader(),
        },
        body: JSON.stringify({ email: 'shared@multi.test', roleId: tenantAdminRole.id }),
      },
    );
    expect(reinviteAfterDelete.status).toBe(201);

    // Create & revoke an invitation, ensure revoked invite cannot be accepted
    harness.emailSpy.clear();
    const revokeTargetRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/invitations`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: aliceUniversalJar.toHeader(),
      },
      body: JSON.stringify({ email: 'charlie@alpha.test', roleId: tenantAdminRole.id }),
    });
    expect(revokeTargetRes.status).toBe(201);
    const charlieInvite = (await revokeTargetRes.json()) as { id: string };
    const charlieToken = extractTokenFromInviteEmail(harness.emailSpy.sent[0]!.text);

    const revokeRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/invitations/${charlieInvite.id}`,
      {
        method: 'DELETE',
        headers: {
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: aliceUniversalJar.toHeader(),
        },
      },
    );
    expect(revokeRes.status).toBe(200);

    const acceptRevokedRes = await harness.app.request('/api/v1/t/alpha-corp/invitations/accept', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        token: charlieToken,
        name: 'Charlie',
        password: 'StrongPassword#2026!',
      }),
    });
    expect(acceptRevokedRes.status).toBe(409);

    // Cross-tenant isolation check: Bob (Tenant B owner) cannot read/modify Tenant A members or roles
    const crossMembers = await harness.app.request(`/api/v1/tenants/${tenantA.id}/members`, {
      method: 'GET',
      headers: { cookie: bob.jar.toHeader() },
    });
    expect(crossMembers.status).toBe(403);

    const crossRoleDelete = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/roles/${customOfficeRole.id}`,
      {
        method: 'DELETE',
        headers: {
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: bob.jar.toHeader(),
        },
      },
    );
    expect(crossRoleDelete.status).toBe(403);

    // Cross-tenant office check: Bob cannot assign member in Tenant B to Tenant A's office
    const crossAssignOffice = await harness.app.request(
      `/api/v1/tenants/${tenantB.id}/offices/${dhaka.id}/members`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: bob.jar.toHeader(),
        },
        body: JSON.stringify({
          membershipId: aliceAccepted.membershipId,
          roleId: officeMemberRole.id,
        }),
      },
    );
    expect(crossAssignOffice.status).toBe(403);

    // Verify immutable audit log trail for all operations
    const logs = await harness.container.db.select().from(auditLogs);
    const actions = new Set(logs.map((l) => l.action));
    expect(actions.has('invitation.created')).toBe(true);
    expect(actions.has('invitation.accepted')).toBe(true);
    expect(actions.has('invitation.revoked')).toBe(true);
    expect(actions.has('membership.status_updated')).toBe(true);
    expect(actions.has('membership.permanently_deleted')).toBe(true);
    expect(actions.has('member.password_reset')).toBe(true);
    expect(actions.has('tenant.ownership_transferred')).toBe(true);
    expect(actions.has('office_assignment.updated')).toBe(true);
    expect(actions.has('role.created')).toBe(true);
    expect(actions.has('role.deleted')).toBe(true);

    // Tenant audit-log monitoring API returns ONLY Tenant A events and rejects Tenant B
    const tenantAAuditRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/audit-logs`, {
      method: 'GET',
      headers: { cookie: aliceUniversalJar.toHeader() },
    });
    expect(tenantAAuditRes.status).toBe(200);
    const tenantAAudit = (await tenantAAuditRes.json()) as Array<{
      tenantId: string | null;
      action: string;
    }>;
    expect(tenantAAudit.length).toBeGreaterThan(0);
    expect(tenantAAudit.every((item) => item.tenantId === tenantA.id)).toBe(true);

    const crossTenantAudit = await harness.app.request(`/api/v1/tenants/${tenantA.id}/audit-logs`, {
      method: 'GET',
      headers: { cookie: bob.jar.toHeader() },
    });
    expect(crossTenantAudit.status).toBe(403);

    // Confirm remaining tenant_memberships rows for alpha-corp match expectations
    const alphaMemberships = await harness.container.db
      .select()
      .from(tenantMemberships)
      .where(eq(tenantMemberships.tenantId, tenantA.id));
    expect(alphaMemberships).toHaveLength(2);
  });

  it('enforces platform-admin tenant suspension/reactivation and platform-admin revocation', async () => {
    const founderPassword = 'SuperAdminPassword#2026!';
    const supportPassword = 'SupportPassword#2026!';
    const founder = await registerAndVerifyUser(harness, {
      name: 'Founder',
      email: 'founder@qrew.test',
      password: founderPassword,
    });
    const subAdmin = await registerAndVerifyUser(harness, {
      name: 'Support Admin',
      email: 'support@qrew.test',
      password: supportPassword,
    });
    const customer = await registerAndVerifyUser(harness, {
      name: 'Customer',
      email: 'customer@acme.test',
      password: 'CustomerPassword#2026!',
    });

    await harness.container.bootstrapSuperAdmin.execute({ email: 'founder@qrew.test' });
    await enableTotpMfa(harness, founder.jar, founderPassword);
    await enableTotpMfa(harness, subAdmin.jar, supportPassword);

    // Customer creates a tenant
    const tenantRes = await harness.app.request('/api/v1/tenants', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: customer.jar.toHeader(),
      },
      body: JSON.stringify({ name: 'Acme Corp', slug: 'acme-corp' }),
    });
    expect(tenantRes.status).toBe(201);
    const tenant = (await tenantRes.json()) as { id: string };

    // Provision sub-admin via super_admin
    const provisionRes = await harness.app.request('/api/v1/platform/admins', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: founder.jar.toHeader(),
      },
      body: JSON.stringify({ email: 'support@qrew.test', roleKey: 'platform_admin' }),
    });
    expect(provisionRes.status).toBe(201);
    const subAssignment = (await provisionRes.json()) as { id: string };

    // Platform admin lists tenants
    const listTenantsRes = await harness.app.request('/api/v1/platform/tenants', {
      method: 'GET',
      headers: { cookie: subAdmin.jar.toHeader() },
    });
    expect(listTenantsRes.status).toBe(200);
    const tenantsList = (await listTenantsRes.json()) as {
      items: Array<{ id: string; status: string }>;
      meta: { page: number; pageSize: number; totalItems: number; totalPages: number };
    };
    expect(tenantsList.items.some((t) => t.id === tenant.id && t.status === 'active')).toBe(true);

    // Platform admin suspends Acme Corp -> customer immediately gets 403 on tenant operations
    const suspendRes = await harness.app.request(`/api/v1/platform/tenants/${tenant.id}/status`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: subAdmin.jar.toHeader(),
      },
      body: JSON.stringify({ status: 'suspended', reason: 'Billing compliance review' }),
    });
    expect(suspendRes.status).toBe(200);

    const customerBlocked = await harness.app.request(`/api/v1/tenants/${tenant.id}/offices`, {
      method: 'GET',
      headers: { cookie: customer.jar.toHeader() },
    });
    expect(customerBlocked.status).toBe(403);

    // Platform admin reactivates Acme Corp -> customer access restored
    const reactivateRes = await harness.app.request(
      `/api/v1/platform/tenants/${tenant.id}/status`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: subAdmin.jar.toHeader(),
        },
        body: JSON.stringify({ status: 'active' }),
      },
    );
    expect(reactivateRes.status).toBe(200);

    const customerRestored = await harness.app.request(`/api/v1/tenants/${tenant.id}/offices`, {
      method: 'GET',
      headers: { cookie: customer.jar.toHeader() },
    });
    expect(customerRestored.status).toBe(200);

    // Sub-admin CANNOT revoke another admin (403); Super Admin CAN revoke sub-admin
    const subRevokeForbidden = await harness.app.request(
      `/api/v1/platform/admins/${subAssignment.id}/status`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: subAdmin.jar.toHeader(),
        },
        body: JSON.stringify({ status: 'revoked' }),
      },
    );
    expect(subRevokeForbidden.status).toBe(403);

    const revokeAdminRes = await harness.app.request(
      `/api/v1/platform/admins/${subAssignment.id}/status`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: founder.jar.toHeader(),
        },
        body: JSON.stringify({ status: 'revoked' }),
      },
    );
    expect(revokeAdminRes.status).toBe(200);

    // Revoked platform admin is immediately blocked from /api/v1/platform/tenants
    const subBlocked = await harness.app.request('/api/v1/platform/tenants', {
      method: 'GET',
      headers: { cookie: subAdmin.jar.toHeader() },
    });
    expect(subBlocked.status).toBe(403);

    // Super admin can read platform-wide audit logs; customer user gets 403
    const platformAuditRes = await harness.app.request('/api/v1/platform/audit-logs', {
      method: 'GET',
      headers: { cookie: founder.jar.toHeader() },
    });
    expect(platformAuditRes.status).toBe(200);
    const platformAudit = (await platformAuditRes.json()) as Array<{ action: string }>;
    expect(platformAudit.some((e) => e.action === 'platform.tenant_status_updated')).toBe(true);
    expect(platformAudit.some((e) => e.action === 'platform.admin_status_updated')).toBe(true);

    const customerPlatformAudit = await harness.app.request('/api/v1/platform/audit-logs', {
      method: 'GET',
      headers: { cookie: customer.jar.toHeader() },
    });
    expect(customerPlatformAudit.status).toBe(403);
  });

  it('supports adding and removing multiple custom roles on tenant members and office assignments with union authorization and delegation guards', async () => {
    const owner = await registerAndVerifyUser(harness, {
      name: 'Multi Role Owner',
      email: 'multirole-owner@qrew.test',
      password: 'OwnerStrongPassword#2026!',
    });

    const tenantRes = await harness.app.request('/api/v1/tenants', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({ name: 'MultiRole Co', slug: 'multirole-co' }),
    });
    expect(tenantRes.status).toBe(201);
    const tenant = (await tenantRes.json()) as { id: string; slug: string };

    const office1Res = await harness.app.request(`/api/v1/tenants/${tenant.id}/offices`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({ name: 'Dhaka', slug: 'dhaka' }),
    });
    expect(office1Res.status).toBe(201);
    const dhakaOffice = (await office1Res.clone().json()) as { id: string };
    for (const moduleKey of ['office_config', 'members', 'roles'] as const) {
      await harness.container.officeModuleRepo.enableModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(dhakaOffice.id),
        moduleKey,
        enabledBy: null,
      });
    }
    const dhaka = (await office1Res.json()) as { id: string };

    const office2Res = await harness.app.request(`/api/v1/tenants/${tenant.id}/offices`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({ name: 'Sylhet', slug: 'sylhet' }),
    });
    expect(office2Res.status).toBe(201);
    const sylhet = (await office2Res.json()) as { id: string };
    for (const moduleKey of ['office_config', 'members', 'roles'] as const) {
      await harness.container.officeModuleRepo.enableModule({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(sylhet.id),
        moduleKey,
        enabledBy: null,
      });
    }

    const createRole = async (body: Record<string, unknown>) => {
      const res = await harness.app.request(`/api/v1/tenants/${tenant.id}/roles`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { id: string; key: string };
    };

    // Base tenant role holds only `tenant.read`
    const baseRole = await createRole({
      key: 'base-staff',
      name: 'Base Staff',
      scopeType: 'tenant',
      permissions: ['tenant.read'],
    });
    // Supplemental tenant custom role #1 grants office listing
    const officeViewerRole = await createRole({
      key: 'office-viewer',
      name: 'Office Viewer',
      scopeType: 'tenant',
      permissions: ['office.read'],
    });
    // Supplemental tenant custom role #2 grants member read + assign role (without create_office)
    const memberHelperRole = await createRole({
      key: 'member-helper',
      name: 'Member Helper',
      scopeType: 'tenant',
      permissions: ['tenant.member.read', 'tenant.member.assign_role'],
    });
    // Higher privilege tenant role holding `office.create`
    const officeCreatorRole = await createRole({
      key: 'office-creator',
      name: 'Office Creator',
      scopeType: 'tenant',
      permissions: ['office.create'],
    });

    const rolesListRes = await harness.app.request(`/api/v1/tenants/${tenant.id}/roles`, {
      headers: { cookie: owner.jar.toHeader() },
    });
    const allRoles = (await rolesListRes.json()) as Array<{ id: string; key: string }>;
    const officeOwnerRole = allRoles.find((r) => r.key === 'office_owner')!;
    const tenantAdminRole = allRoles.find((r) => r.key === 'tenant_owner')!;
    const ownerMembership2 = await harness.container.tenancyRepo.findMembershipByTenantAndEmail(
      asTenantId(tenant.id),
      'multirole-owner@qrew.test',
    );
    if (ownerMembership2) {
      for (const officeItem of [dhaka, sylhet]) {
        await harness.container.tenancyRepo.insertOfficeAssignment({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(officeItem.id),
          membershipId: ownerMembership2.id,
          roleId: officeOwnerRole.id,
        });
      }
    }
    const officeMemberRole = await harness.container.authzRepo.insertCustomRole({
      tenantId: asTenantId(tenant.id),
      officeId: asOfficeId(dhaka.id),
      scopeType: 'office',
      key: 'office-member',
      name: 'Office Member',
      permissions: ['office.profile.read'],
    });

    // Supplemental office custom roles
    const dhakaRoleReader = await createRole({
      key: 'dhaka-role-reader',
      name: 'Dhaka Role Reader',
      scopeType: 'office',
      officeId: dhaka.id,
      permissions: ['office.profile.read', 'office.role.read'],
    });
    const sylhetOnlyRole = await createRole({
      key: 'sylhet-only',
      name: 'Sylhet Only',
      scopeType: 'office',
      officeId: sylhet.id,
      permissions: ['office.profile.read'],
    });

    // Invite & accept Sam with baseRole + officeMemberRole at Dhaka
    harness.emailSpy.clear();
    const inviteRes = await harness.app.request(`/api/v1/tenants/${tenant.id}/invitations`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({
        email: 'sam@multirole.test',
        roleId: baseRole.id,
        officeId: dhaka.id,
        officeRoleId: officeMemberRole.id,
      }),
    });
    expect(inviteRes.status).toBe(201);
    const samToken = extractTokenFromInviteEmail(harness.emailSpy.sent[0]!.text);

    const samAcceptRes = await harness.app.request('/api/v1/t/multirole-co/invitations/accept', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        token: samToken,
        name: 'Sam Staff',
        password: 'SamStrongPassword#2026!',
      }),
    });
    expect(samAcceptRes.status).toBe(200);
    const samAccepted = (await samAcceptRes.json()) as {
      membershipId: string;
      officeAssignmentId: string;
    };
    const samJar = new TestCookieJar();
    samJar.ingest(samAcceptRes);

    // Initially Sam lacks `office.read` (`GET /offices`) and `office.role.read` in Dhaka
    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenant.id}/offices`, {
          headers: { cookie: samJar.toHeader() },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenant.id}/offices/${dhaka.id}/roles`, {
          headers: { cookie: samJar.toHeader() },
        })
      ).status,
    ).toBe(403);

    // Cannot attach system role via /custom-roles (must reject 422)
    expect(
      (
        await harness.app.request(
          `/api/v1/tenants/${tenant.id}/members/${samAccepted.membershipId}/custom-roles`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin: harness.env.WEB_PUBLIC_ORIGIN,
              cookie: owner.jar.toHeader(),
            },
            body: JSON.stringify({ roleId: tenantAdminRole.id }),
          },
        )
      ).status,
    ).toBe(422);

    // Owner adds TWO custom tenant roles to Sam without changing primary base-staff role
    const attachTenant1 = await harness.app.request(
      `/api/v1/tenants/${tenant.id}/members/${samAccepted.membershipId}/custom-roles`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ roleId: officeViewerRole.id }),
      },
    );
    expect(attachTenant1.status).toBe(200);

    const attachTenant2 = await harness.app.request(
      `/api/v1/tenants/${tenant.id}/members/${samAccepted.membershipId}/custom-roles`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ roleId: memberHelperRole.id }),
      },
    );
    expect(attachTenant2.status).toBe(200);
    const attachTenant2Json = (await attachTenant2.json()) as {
      customRoles: Array<{ id: string; key: string }>;
    };
    expect(attachTenant2Json.customRoles.map((r) => r.key).sort()).toEqual([
      'member-helper',
      'office-viewer',
    ]);

    // Sam STILL has primary role base-staff AND now holds union of permissions (`office.read` + `tenant.member.read`)
    const samContextRes = await harness.app.request('/api/v1/t/multirole-co/access-context', {
      headers: { cookie: samJar.toHeader() },
    });
    expect(samContextRes.status).toBe(200);
    const samCtx = (await samContextRes.json()) as {
      entryScope: string;
      membership: { roleKey: string; customRoles: Array<{ key: string }>; permissions: string[] };
    };
    expect(samCtx.entryScope).toBe('tenant');
    expect(samCtx.membership.roleKey).toBe('base-staff');
    expect(samCtx.membership.customRoles.map((r) => r.key).sort()).toEqual([
      'member-helper',
      'office-viewer',
    ]);
    expect(samCtx.membership.permissions).toContain('office.read');
    expect(samCtx.membership.permissions).toContain('tenant.member.read');

    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenant.id}/offices`, {
          headers: { cookie: samJar.toHeader() },
        })
      ).status,
    ).toBe(200);

    // Delegation guard: Sam holds `tenant.member.assign_role`, NOT `office.create` -> attaching `office-creator` fails 403
    const samEscalateRes = await harness.app.request(
      `/api/v1/tenants/${tenant.id}/members/${samAccepted.membershipId}/custom-roles`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: samJar.toHeader(),
        },
        body: JSON.stringify({ roleId: officeCreatorRole.id }),
      },
    );
    expect(samEscalateRes.status).toBe(403);

    // Cross-office guard: cannot attach Sylhet custom role onto Dhaka office assignment (403)
    const crossOfficeAttach = await harness.app.request(
      `/api/v1/tenants/${tenant.id}/offices/${dhaka.id}/members/${samAccepted.officeAssignmentId}/custom-roles`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ roleId: sylhetOnlyRole.id }),
      },
    );
    expect(crossOfficeAttach.status).toBe(403);

    // Owner attaches Dhaka custom office role to Sam's Dhaka assignment
    const attachOfficeRes = await harness.app.request(
      `/api/v1/tenants/${tenant.id}/offices/${dhaka.id}/members/${samAccepted.officeAssignmentId}/custom-roles`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ roleId: dhakaRoleReader.id }),
      },
    );
    expect(attachOfficeRes.status).toBe(200);

    // Sam now passes `office.role.read` in Dhaka
    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenant.id}/offices/${dhaka.id}/roles`, {
          headers: { cookie: samJar.toHeader() },
        })
      ).status,
    ).toBe(200);

    // Role-in-use guard: cannot delete custom roles while attached to Sam
    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenant.id}/roles/${officeViewerRole.id}`, {
          method: 'DELETE',
          headers: { origin: harness.env.WEB_PUBLIC_ORIGIN, cookie: owner.jar.toHeader() },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await harness.app.request(
          `/api/v1/tenants/${tenant.id}/offices/${dhaka.id}/roles/${dhakaRoleReader.id}`,
          {
            method: 'DELETE',
            headers: { origin: harness.env.WEB_PUBLIC_ORIGIN, cookie: owner.jar.toHeader() },
          },
        )
      ).status,
    ).toBe(409);

    // Detaching immediately revokes the granted permissions AND frees roles for deletion
    expect(
      (
        await harness.app.request(
          `/api/v1/tenants/${tenant.id}/members/${samAccepted.membershipId}/custom-roles/${officeViewerRole.id}`,
          {
            method: 'DELETE',
            headers: { origin: harness.env.WEB_PUBLIC_ORIGIN, cookie: owner.jar.toHeader() },
          },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenant.id}/offices`, {
          headers: { cookie: samJar.toHeader() },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await harness.app.request(
          `/api/v1/tenants/${tenant.id}/offices/${dhaka.id}/members/${samAccepted.officeAssignmentId}/custom-roles/${dhakaRoleReader.id}`,
          {
            method: 'DELETE',
            headers: { origin: harness.env.WEB_PUBLIC_ORIGIN, cookie: owner.jar.toHeader() },
          },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenant.id}/offices/${dhaka.id}/roles`, {
          headers: { cookie: samJar.toHeader() },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenant.id}/roles/${officeViewerRole.id}`, {
          method: 'DELETE',
          headers: { origin: harness.env.WEB_PUBLIC_ORIGIN, cookie: owner.jar.toHeader() },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await harness.app.request(
          `/api/v1/tenants/${tenant.id}/offices/${dhaka.id}/roles/${dhakaRoleReader.id}`,
          {
            method: 'DELETE',
            headers: { origin: harness.env.WEB_PUBLIC_ORIGIN, cookie: owner.jar.toHeader() },
          },
        )
      ).status,
    ).toBe(200);

    const logs = await harness.container.db.select().from(auditLogs);
    const actions = new Set(logs.map((l) => l.action));
    expect(actions.has('membership.custom_role_added')).toBe(true);
    expect(actions.has('membership.custom_role_removed')).toBe(true);
    expect(actions.has('office_assignment.custom_role_added')).toBe(true);
    expect(actions.has('office_assignment.custom_role_removed')).toBe(true);
  });
});
