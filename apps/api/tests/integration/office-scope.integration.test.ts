import { createHmac } from 'node:crypto';
import { ACTIVE_OFFICE_MODULE_KEYS } from '@qrew/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEMO_ACCOUNTS, seedDemoAccounts } from '../../src/cli/seed-demo-data.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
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
  const verifyRes = await harness.app.request('/api/auth/two-factor/verify-totp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: harness.env.WEB_PUBLIC_ORIGIN,
      cookie: jar.toHeader(),
    },
    body: JSON.stringify({ code: generateTotpCodeFromUri(totpURI) }),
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

describe('Three-Layer Scope Separation (Platform, Tenant, Office)', () => {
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

  it('enforces standalone office-scope endpoints, my-offices discovery, email assignment, delegation bounds, office custom roles, and scoped audit isolation', async () => {
    const adminPassword = 'AdminStrongPassword#2026!';
    const admin = await registerAndVerifyUser(harness, {
      name: 'Platform Admin',
      email: 'admin@qrew.test',
      password: adminPassword,
    });
    await harness.container.bootstrapSuperAdmin.execute({ email: 'admin@qrew.test' });
    await enableTotpMfa(harness, admin.jar, adminPassword);

    const owner = await registerAndVerifyUser(harness, {
      name: 'Owner Alpha',
      email: 'owner@alpha.test',
      password: 'Password#2026!',
    });
    const manager = {
      jar: new TestCookieJar(),
      name: 'Dhaka Manager',
      email: 'manager@alpha.test',
    };
    const member = { jar: new TestCookieJar(), name: 'Dhaka Member', email: 'member@alpha.test' };
    const dina = { jar: new TestCookieJar(), name: 'Dina Teammate', email: 'dina@alpha.test' };
    const outsider = await registerAndVerifyUser(harness, {
      name: 'Beta Outsider',
      email: 'outsider@beta.test',
      password: 'Password#2026!',
    });

    // Owner creates Tenant Alpha with Dhaka & Chattogram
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
    const tenantA = (await tenantARes.json()) as { id: string };

    const dhakaRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({ name: 'Dhaka HQ', slug: 'dhaka-hq' }),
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
      body: JSON.stringify({ name: 'Chattogram Branch', slug: 'chattogram-branch' }),
    });
    expect(ctgRes.status).toBe(201);
    const ctg = (await ctgRes.json()) as { id: string };
    for (const officeId of [dhaka.id, ctg.id]) {
      for (const moduleKey of ['office_config', 'members', 'roles'] as const) {
        await harness.container.officeModuleRepo.enableModule({
          tenantId: asTenantId(tenantA.id),
          officeId: asOfficeId(officeId),
          moduleKey,
          enabledBy: null,
        });
      }
    }

    // Outsider creates Tenant Beta
    const tenantBRes = await harness.app.request('/api/v1/tenants', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: outsider.jar.toHeader(),
      },
      body: JSON.stringify({ name: 'Beta Corp', slug: 'beta-corp' }),
    });
    expect(tenantBRes.status).toBe(201);

    // Owner creates minimal tenant role (`tenant.read` ONLY — lacks `office.read` & `tenant.member.read`)
    const minimalRoleRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/roles`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: owner.jar.toHeader(),
      },
      body: JSON.stringify({
        key: 'minimal-member',
        name: 'Minimal Member',
        scopeType: 'tenant',
        permissions: ['tenant.read'],
      }),
    });
    expect(minimalRoleRes.status).toBe(201);
    const minimalRole = (await minimalRoleRes.json()) as { id: string };

    const rolesRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/roles`, {
      headers: { cookie: owner.jar.toHeader() },
    });
    const allRoles = (await rolesRes.json()) as Array<{ id: string; key: string }>;
    const ownerMembership = await harness.container.tenancyRepo.findMembershipByTenantAndEmail(
      asTenantId(tenantA.id),
      'owner@alpha.test',
    );
    if (ownerMembership) {
      for (const officeItem of [dhaka, ctg]) {
        await harness.container.tenancyRepo.insertOfficeAssignment({
          tenantId: asTenantId(tenantA.id),
          officeId: asOfficeId(officeItem.id),
          membershipId: ownerMembership.id,
          roleId: allRoles.find((r) => r.key === 'office_owner')!.id,
        });
      }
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
        'office.member.remove',
        'office.role.read',
        'office.role.create',
        'office.role.update',
        'office.role.delete',
        'shared.audit.event.read',
      ],
    });
    const officeMemberRole = await harness.container.authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantA.id),
      officeId: asOfficeId(dhaka.id),
      scopeType: 'office',
      key: 'office-member',
      name: 'Office Member',
      permissions: ['office.profile.read'],
    });

    // Owner creates a privileged custom office role in Dhaka + a custom office role in Chattogram
    const dhakaSuperRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/roles`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({
          key: 'dhaka-super',
          name: 'Dhaka Super',
          permissions: [
            'office.profile.read',
            'office.role.read',
            'office.role.create',
            'office.role.update',
            'office.role.delete',
            'office.role.grant_permission',
            'office.client.read',
          ],
        }),
      },
    );
    expect(dhakaSuperRes.status).toBe(201);
    const dhakaSuperRole = (await dhakaSuperRes.json()) as { id: string };

    const ctgRoleRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${ctg.id}/roles`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({
          key: 'ctg-only-role',
          name: 'Chattogram Only',
          permissions: ['office.profile.read'],
        }),
      },
    );
    expect(ctgRoleRes.status).toBe(201);
    const ctgOnlyRole = (await ctgRoleRes.json()) as { id: string };

    // Invite manager (Dhaka office_manager), member (Dhaka office_member), and dina (no office yet)
    const inviteAndAccept = async (
      target: { jar: TestCookieJar; name: string },
      email: string,
      officeId?: string,
      officeRoleId?: string,
    ) => {
      harness.emailSpy.clear();
      const invRes = await harness.app.request(`/api/v1/tenants/${tenantA.id}/invitations`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({
          email,
          roleId: minimalRole.id,
          ...(officeId ? { officeId, officeRoleId } : {}),
        }),
      });
      expect(invRes.status).toBe(201);
      const token = extractTokenFromInviteEmail(harness.emailSpy.sent[0]!.text);
      const acceptRes = await harness.app.request('/api/v1/t/alpha-corp/invitations/accept', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
        },
        body: JSON.stringify({
          token,
          name: target.name,
          password: 'Password#2026!',
        }),
      });
      expect(acceptRes.status).toBe(200);
      target.jar.ingest(acceptRes);
      return (await acceptRes.json()) as {
        membershipId: string;
        officeAssignmentId: string | null;
      };
    };

    await inviteAndAccept(manager, 'manager@alpha.test', dhaka.id, officeManagerRole.id);
    const memberAccept = await inviteAndAccept(
      member,
      'member@alpha.test',
      dhaka.id,
      officeMemberRole.id,
    );
    await inviteAndAccept(dina, 'dina@alpha.test');

    // 1. Unauthenticated -> 401
    expect((await harness.app.request(`/api/v1/tenants/${tenantA.id}/my-offices`)).status).toBe(
      401,
    );
    expect(
      (await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}`)).status,
    ).toBe(401);

    // 2. Platform Admin blocked from office scope -> 403 PLATFORM_ADMIN_CUSTOMER_ACCESS_DENIED
    const adminOfficeRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}`,
      { headers: { cookie: admin.jar.toHeader() } },
    );
    expect(adminOfficeRes.status).toBe(403);
    expect((await adminOfficeRes.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'PLATFORM_ADMIN_CUSTOMER_ACCESS_DENIED' },
    });

    // 3. my-offices discovery: manager/member lack tenant-wide `office.read` (GET /offices -> 403)
    // yet my-offices returns ONLY their assigned Dhaka office (hiding Chattogram)
    const managerTenantOffices = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices`,
      { headers: { cookie: manager.jar.toHeader() } },
    );
    expect(managerTenantOffices.status).toBe(403);

    const managerMyOfficesRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/my-offices`,
      { headers: { cookie: manager.jar.toHeader() } },
    );
    expect(managerMyOfficesRes.status).toBe(200);
    const managerMyOffices = (await managerMyOfficesRes.json()) as Array<{
      id: string;
      effectiveRoleKey: string;
    }>;
    expect(managerMyOffices).toHaveLength(1);
    expect(managerMyOffices[0]?.id).toBe(dhaka.id);
    expect(managerMyOffices[0]?.effectiveRoleKey).toBe('dhaka-manager');

    const dinaMyOffices = await harness.app.request(`/api/v1/tenants/${tenantA.id}/my-offices`, {
      headers: { cookie: dina.jar.toHeader() },
    });
    expect(dinaMyOffices.status).toBe(200);
    expect(await dinaMyOffices.json()).toEqual([]);

    // Owner sees both offices in my-offices
    const ownerMyOffices = await harness.app.request(`/api/v1/tenants/${tenantA.id}/my-offices`, {
      headers: { cookie: owner.jar.toHeader() },
    });
    expect(ownerMyOffices.status).toBe(200);
    expect((await ownerMyOffices.json()) as unknown[]).toHaveLength(2);

    // 4. Office Detail cross-office and cross-tenant isolation
    const memberDhakaDetail = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}`,
      { headers: { cookie: member.jar.toHeader() } },
    );
    expect(memberDhakaDetail.status).toBe(200);
    expect(await memberDhakaDetail.json()).toMatchObject({
      id: dhaka.id,
      effectiveRoleKey: 'office-member',
      officeRoleKey: 'office-member',
    });

    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices/${ctg.id}`, {
          headers: { cookie: member.jar.toHeader() },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}`, {
          headers: { cookie: outsider.jar.toHeader() },
        })
      ).status,
    ).toBe(403);

    // 5. PATCH office settings (office_manager can edit name/slug, cannot archive, cannot edit Chattogram)
    const managerUpdateDhaka = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: manager.jar.toHeader(),
        },
        body: JSON.stringify({ name: 'Dhaka Central', slug: 'dhaka-central' }),
      },
    );
    expect(managerUpdateDhaka.status).toBe(200);
    expect(await managerUpdateDhaka.json()).toMatchObject({
      name: 'Dhaka Central',
      slug: 'dhaka-central',
    });

    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}`, {
          method: 'PATCH',
          headers: {
            'content-type': 'application/json',
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: manager.jar.toHeader(),
          },
          body: JSON.stringify({ status: 'archived' }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}`, {
          method: 'PATCH',
          headers: {
            'content-type': 'application/json',
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: manager.jar.toHeader(),
          },
          body: JSON.stringify({ slug: 'chattogram-branch' }),
        })
      ).status,
    ).toBe(409);

    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}`, {
          method: 'PATCH',
          headers: {
            'content-type': 'application/json',
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: member.jar.toHeader(),
          },
          body: JSON.stringify({ name: 'Hacked' }),
        })
      ).status,
    ).toBe(403);

    // 6. Office manager (without tenant.member.read) assigns Dina by email + delegation guard prevents escalation
    const assignDinaRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/members`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: manager.jar.toHeader(),
        },
        body: JSON.stringify({
          email: 'dina@alpha.test',
          roleId: officeMemberRole.id,
        }),
      },
    );
    expect(assignDinaRes.status).toBe(201);
    const dinaAssignment = (await assignDinaRes.json()) as { id: string };

    // Cannot assign outsider from Tenant B by email
    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/members`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: harness.env.WEB_PUBLIC_ORIGIN,
            cookie: manager.jar.toHeader(),
          },
          body: JSON.stringify({
            email: 'outsider@beta.test',
            roleId: officeMemberRole.id,
          }),
        })
      ).status,
    ).toBe(404);

    // Manager CANNOT escalate Dina to `dhaka-super` (contains permissions manager does not hold)
    const escalateAssign = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/members/${dinaAssignment.id}`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: manager.jar.toHeader(),
        },
        body: JSON.stringify({ roleId: dhakaSuperRole.id }),
      },
    );
    expect(escalateAssign.status).toBe(403);

    // 7. Office-scoped role listing, creation, update, deletion, and isolation
    const managerRolesRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/roles`,
      { headers: { cookie: manager.jar.toHeader() } },
    );
    expect(managerRolesRes.status).toBe(200);
    const managerVisibleRoles = (await managerRolesRes.json()) as Array<{
      id: string;
      key: string;
      scopeType: string;
    }>;
    expect(managerVisibleRoles.every((r) => r.scopeType === 'office')).toBe(true);
    expect(managerVisibleRoles.some((r) => r.key === 'minimal-member')).toBe(false);
    expect(managerVisibleRoles.some((r) => r.id === ctgOnlyRole.id)).toBe(false);
    expect(managerVisibleRoles.some((r) => r.id === dhakaSuperRole.id)).toBe(true);

    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/roles`, {
          headers: { cookie: member.jar.toHeader() },
        })
      ).status,
    ).toBe(403);

    // Owner promotes Dina to `dhaka-super`; Dina creates/updates/deletes a custom office role using ONLY her office role authority
    const promoteDinaRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/members/${dinaAssignment.id}`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: owner.jar.toHeader(),
        },
        body: JSON.stringify({ roleId: dhakaSuperRole.id }),
      },
    );
    expect(promoteDinaRes.status).toBe(200);

    const dinaCreateRoleRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/roles`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: dina.jar.toHeader(),
        },
        body: JSON.stringify({
          key: 'crm-viewer',
          name: 'CRM Viewer',
          permissions: ['office.profile.read', 'office.client.read'],
        }),
      },
    );
    expect(dinaCreateRoleRes.status).toBe(201);
    const crmViewerRole = (await dinaCreateRoleRes.json()) as { id: string };

    // Dina cannot delete or edit Chattogram's custom role from Dhaka's endpoint -> 404
    expect(
      (
        await harness.app.request(
          `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/roles/${ctgOnlyRole.id}`,
          {
            method: 'DELETE',
            headers: {
              origin: harness.env.WEB_PUBLIC_ORIGIN,
              cookie: dina.jar.toHeader(),
            },
          },
        )
      ).status,
    ).toBe(404);

    // Dina updates and deletes her own office's custom role
    expect(
      (
        await harness.app.request(
          `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/roles/${crmViewerRole.id}`,
          {
            method: 'PATCH',
            headers: {
              'content-type': 'application/json',
              origin: harness.env.WEB_PUBLIC_ORIGIN,
              cookie: dina.jar.toHeader(),
            },
            body: JSON.stringify({ name: 'CRM Reader' }),
          },
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await harness.app.request(
          `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/roles/${crmViewerRole.id}`,
          {
            method: 'DELETE',
            headers: {
              origin: harness.env.WEB_PUBLIC_ORIGIN,
              cookie: dina.jar.toHeader(),
            },
          },
        )
      ).status,
    ).toBe(200);

    // 8. Office-scoped audit logs
    const dhakaAuditRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/audit-logs`,
      { headers: { cookie: manager.jar.toHeader() } },
    );
    expect(dhakaAuditRes.status).toBe(200);
    const dhakaAudit = (await dhakaAuditRes.json()) as Array<{
      scopeType: string;
      officeId: string | null;
      action: string;
    }>;
    expect(dhakaAudit.length).toBeGreaterThan(0);
    expect(dhakaAudit.every((l) => l.scopeType === 'office' && l.officeId === dhaka.id)).toBe(true);
    expect(dhakaAudit.some((l) => l.action === 'office.updated')).toBe(true);
    expect(dhakaAudit.some((l) => l.action === 'office_assignment.created')).toBe(true);

    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices/${ctg.id}/audit-logs`, {
          headers: { cookie: manager.jar.toHeader() },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/audit-logs`, {
          headers: { cookie: member.jar.toHeader() },
        })
      ).status,
    ).toBe(403);

    // 9. Revoking office assignment immediately blocks office detail without touching /api/v1/me
    const revokeMemberRes = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}/members/${memberAccept.officeAssignmentId}`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: manager.jar.toHeader(),
        },
        body: JSON.stringify({ status: 'revoked' }),
      },
    );
    expect(revokeMemberRes.status).toBe(200);

    expect(
      (
        await harness.app.request(`/api/v1/tenants/${tenantA.id}/offices/${dhaka.id}`, {
          headers: { cookie: member.jar.toHeader() },
        })
      ).status,
    ).toBe(403);

    const memberMyOfficesAfter = await harness.app.request(
      `/api/v1/tenants/${tenantA.id}/my-offices`,
      { headers: { cookie: member.jar.toHeader() } },
    );
    expect(memberMyOfficesAfter.status).toBe(200);
    expect(await memberMyOfficesAfter.json()).toEqual([]);

    expect(
      (
        await harness.app.request('/api/v1/me', {
          headers: { cookie: member.jar.toHeader() },
        })
      ).status,
    ).toBe(401);

    // 10. Three-layer access contexts: main platform for admin/owner, tenant portal for tenant-local manager
    const adminCtx = (await (
      await harness.app.request('/api/v1/access-context', {
        headers: { cookie: admin.jar.toHeader() },
      })
    ).json()) as Record<string, unknown>;
    expect(adminCtx).toMatchObject({
      principalType: 'admin',
      entryScope: 'platform',
      defaultRedirectPath: '/admin',
    });

    const ownerCtx = (await (
      await harness.app.request('/api/v1/access-context', {
        headers: { cookie: owner.jar.toHeader() },
      })
    ).json()) as Record<string, unknown>;
    expect(ownerCtx).toMatchObject({
      principalType: 'user',
      entryScope: 'tenant',
      defaultTenantId: tenantA.id,
      defaultOfficeId: null,
      defaultRedirectPath: '/dashboard',
    });

    const managerPortalCtx = (await (
      await harness.app.request('/api/v1/t/alpha-corp/access-context', {
        headers: { cookie: manager.jar.toHeader() },
      })
    ).json()) as Record<string, unknown>;
    expect(managerPortalCtx).toMatchObject({
      actorKind: 'tenant_member',
      canReturnToUniversalHub: false,
      entryScope: 'office',
      defaultOfficeId: dhaka.id,
      defaultRedirectPath: `/t/alpha-corp/offices/${dhaka.id}`,
    });
  });

  it('seeds idempotent demo credentials (universal platform/owners + tenant-local sub-platform members) and resolves each on sign-in', async () => {
    const first = await seedDemoAccounts(harness.container);
    const second = await seedDemoAccounts(harness.container);
    expect(second).toEqual(first);

    for (const [tenantId, officeId] of [
      [first.tenantId, first.dhakaOfficeId],
      [first.tenantId, first.chattogramOfficeId],
      [first.betaTenantId, first.sylhetOfficeId],
    ] as const) {
      const config = await harness.container.officeModuleRepo.findOfficeModuleConfig({
        tenantId: asTenantId(tenantId),
        officeId: asOfficeId(officeId),
      });
      expect([...(config?.enabled ?? [])].sort()).toEqual([...ACTIVE_OFFICE_MODULE_KEYS].sort());
    }

    const signInUniversalAndCheckContext = async (email: string, password: string) => {
      const res = await harness.app.request('/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
        },
        body: JSON.stringify({ email, password }),
      });
      expect(res.status).toBe(200);
      const jar = new TestCookieJar();
      jar.ingest(res);
      const ctxRes = await harness.app.request('/api/v1/access-context', {
        headers: { cookie: jar.toHeader() },
      });
      expect(ctxRes.status).toBe(200);
      return (await ctxRes.json()) as Record<string, unknown>;
    };

    const signInMemberAndCheckContext = async (
      tenantSlug: string,
      email: string,
      password: string,
    ) => {
      const res = await harness.app.request(`/api/v1/t/${tenantSlug}/auth/login`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
        },
        body: JSON.stringify({ email, password }),
      });
      expect(res.status).toBe(200);
      const jar = new TestCookieJar();
      jar.ingest(res);
      const ctxRes = await harness.app.request(`/api/v1/t/${tenantSlug}/access-context`, {
        headers: { cookie: jar.toHeader() },
      });
      expect(ctxRes.status).toBe(200);
      return (await ctxRes.json()) as Record<string, unknown>;
    };

    expect(
      await signInUniversalAndCheckContext(
        DEMO_ACCOUNTS.platform.email,
        DEMO_ACCOUNTS.platform.password,
      ),
    ).toMatchObject({
      principalType: 'admin',
      platformRoleKey: 'super_admin',
      entryScope: 'platform',
      defaultRedirectPath: '/admin',
    });

    expect(
      await signInUniversalAndCheckContext(
        DEMO_ACCOUNTS.platformAdmin.email,
        DEMO_ACCOUNTS.platformAdmin.password,
      ),
    ).toMatchObject({
      principalType: 'admin',
      platformRoleKey: 'platform_admin',
      entryScope: 'platform',
      defaultRedirectPath: '/admin',
    });

    expect(
      await signInUniversalAndCheckContext(
        DEMO_ACCOUNTS.tenant.email,
        DEMO_ACCOUNTS.tenant.password,
      ),
    ).toMatchObject({
      principalType: 'user',
      entryScope: 'tenant',
      defaultTenantId: first.tenantId,
      defaultRedirectPath: '/dashboard',
    });

    expect(
      await signInUniversalAndCheckContext(
        DEMO_ACCOUNTS.betaTenant.email,
        DEMO_ACCOUNTS.betaTenant.password,
      ),
    ).toMatchObject({
      principalType: 'user',
      entryScope: 'tenant',
      defaultTenantId: first.betaTenantId,
      defaultRedirectPath: '/dashboard',
    });

    // Tenant-local demo members have ZERO rows in universal `user` table!
    expect(
      await harness.container.userDirectory.findByEmail(DEMO_ACCOUNTS.tenantAdmin.email),
    ).toBeNull();
    expect(
      await harness.container.userDirectory.findByEmail(DEMO_ACCOUNTS.office.email),
    ).toBeNull();
    expect(
      await harness.container.userDirectory.findByEmail(DEMO_ACCOUNTS.officeMember.email),
    ).toBeNull();

    expect(
      await signInMemberAndCheckContext(
        'acme-global',
        DEMO_ACCOUNTS.tenantAdmin.email,
        DEMO_ACCOUNTS.tenantAdmin.password,
      ),
    ).toMatchObject({
      actorKind: 'tenant_member',
      canReturnToUniversalHub: false,
      entryScope: 'tenant',
      defaultRedirectPath: '/t/acme-global/dashboard',
    });

    expect(
      await signInMemberAndCheckContext(
        'acme-global',
        DEMO_ACCOUNTS.office.email,
        DEMO_ACCOUNTS.office.password,
      ),
    ).toMatchObject({
      actorKind: 'tenant_member',
      entryScope: 'office',
      defaultOfficeId: first.dhakaOfficeId,
      defaultRedirectPath: `/t/acme-global/offices/${first.dhakaOfficeId}`,
    });

    expect(
      await signInMemberAndCheckContext(
        'acme-global',
        DEMO_ACCOUNTS.officeMember.email,
        DEMO_ACCOUNTS.officeMember.password,
      ),
    ).toMatchObject({
      actorKind: 'tenant_member',
      entryScope: 'office',
      defaultOfficeId: first.dhakaOfficeId,
      defaultRedirectPath: `/t/acme-global/offices/${first.dhakaOfficeId}`,
    });

    expect(
      await signInMemberAndCheckContext(
        'acme-global',
        DEMO_ACCOUNTS.chattogramOffice.email,
        DEMO_ACCOUNTS.chattogramOffice.password,
      ),
    ).toMatchObject({
      actorKind: 'tenant_member',
      entryScope: 'office',
      defaultOfficeId: first.chattogramOfficeId,
      defaultRedirectPath: `/t/acme-global/offices/${first.chattogramOfficeId}`,
    });

    expect(
      await signInMemberAndCheckContext(
        'beta-ventures',
        DEMO_ACCOUNTS.betaOffice.email,
        DEMO_ACCOUNTS.betaOffice.password,
      ),
    ).toMatchObject({
      actorKind: 'tenant_member',
      entryScope: 'office',
      defaultOfficeId: first.sylhetOfficeId,
      defaultRedirectPath: `/t/beta-ventures/offices/${first.sylhetOfficeId}`,
    });
  });
});
