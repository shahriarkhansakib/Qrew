import {
  PaginatedPlatformTenantOfficesResponseSchema,
  PaginatedPlatformTenantsResponseSchema,
} from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { asTenantId } from '../../src/modules/authz/index.js';
import { generateId } from '../../src/shared/id.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'PlatformPassword#2026!';

async function createSignedInUser(
  harness: TestHarness,
  input: { readonly name: string; readonly email: string },
): Promise<{ readonly userId: string; readonly jar: TestCookieJar }> {
  const signUpRes = await harness.app.request('/api/auth/sign-up/email', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: harness.env.WEB_PUBLIC_ORIGIN,
    },
    body: JSON.stringify({
      name: input.name,
      email: input.email,
      password: PASSWORD,
    }),
  });
  expect(signUpRes.status).toBe(200);
  const signUpBody = (await signUpRes.json()) as { user: { id: string } };

  await harness.container.db
    .update(authUsers)
    .set({ emailVerified: true })
    .where(eq(authUsers.id, signUpBody.user.id));

  const jar = new TestCookieJar();
  const signInRes = await harness.app.request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: harness.env.WEB_PUBLIC_ORIGIN,
    },
    body: JSON.stringify({
      email: input.email,
      password: PASSWORD,
    }),
  });
  expect(signInRes.status).toBe(200);
  jar.ingest(signInRes);

  return { userId: signUpBody.user.id, jar };
}

describe('Platform tenant list and tenant offices endpoints (#9)', () => {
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

  async function seedSuperAdmin() {
    const admin = await createSignedInUser(harness, {
      name: 'Platform Owner',
      email: 'platform-owner@qrew.test',
    });
    await harness.container.db
      .update(authUsers)
      .set({ twoFactorEnabled: true })
      .where(eq(authUsers.id, admin.userId));
    await harness.container.bootstrapSuperAdmin.execute({ email: 'platform-owner@qrew.test' });
    return admin;
  }

  describe('happy paths', () => {
    it('paginates GET /api/v1/platform/tenants with ownerName, planKey, and lifecycleStatus', async () => {
      const admin = await seedSuperAdmin();
      const roles = await harness.container.authzRepo.ensureSystemRolesSeeded();
      const { tenancyRepo } = harness.container;

      for (let i = 1; i <= 3; i++) {
        const tenant = await tenancyRepo.insertTenant({
          name: `Tenant ${i}`,
          slug: `tenant-${i}`,
        });
        await tenancyRepo.insertMembership({
          tenantId: tenant.id,
          userId: null,
          email: `owner-${i}@tenant.test`,
          name: `Owner ${i}`,
          passwordHash: null,
          emailVerifiedAt: new Date(),
          roleId: roles.tenant_owner,
          status: 'active',
        });
      }

      const page1Res = await harness.app.request('/api/v1/platform/tenants?page=1&pageSize=2', {
        method: 'GET',
        headers: { cookie: admin.jar.toHeader() },
      });
      expect(page1Res.status).toBe(200);
      const page1 = PaginatedPlatformTenantsResponseSchema.parse(await page1Res.json());
      expect(page1.items).toHaveLength(2);
      expect(page1.meta).toEqual({
        page: 1,
        pageSize: 2,
        totalItems: 3,
        totalPages: 2,
      });
      for (const item of page1.items) {
        expect(item.planKey).toBe('enterprise');
        expect(item.lifecycleStatus).toBe('active');
        expect(item.ownerName).toMatch(/^Owner [123]$/);
      }

      const page2Res = await harness.app.request('/api/v1/platform/tenants?page=2&pageSize=2', {
        method: 'GET',
        headers: { cookie: admin.jar.toHeader() },
      });
      expect(page2Res.status).toBe(200);
      const page2 = PaginatedPlatformTenantsResponseSchema.parse(await page2Res.json());
      expect(page2.items).toHaveLength(1);
      expect(page2.meta).toEqual({
        page: 2,
        pageSize: 2,
        totalItems: 3,
        totalPages: 2,
      });
    });

    it('paginates GET /api/v1/platform/tenants/{tenantId}/offices with staffCount and lifecycleStatus', async () => {
      const admin = await seedSuperAdmin();
      const roles = await harness.container.authzRepo.ensureSystemRolesSeeded();
      const { tenancyRepo } = harness.container;

      const tenant = await tenancyRepo.insertTenant({ name: 'Acme', slug: 'acme' });
      const staffA = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: 'staff-a@acme.test',
        name: 'Staff A',
        passwordHash: null,
        emailVerifiedAt: new Date(),
        roleId: roles.tenant_admin,
        status: 'active',
      });
      const staffB = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: 'staff-b@acme.test',
        name: 'Staff B',
        passwordHash: null,
        emailVerifiedAt: new Date(),
        roleId: roles.tenant_admin,
        status: 'active',
      });

      const office1 = await tenancyRepo.insertOffice({
        tenantId: tenant.id,
        name: 'Dhaka HQ',
        slug: 'dhaka-hq',
      });
      const office2 = await tenancyRepo.insertOffice({
        tenantId: tenant.id,
        name: 'Chattogram Branch',
        slug: 'chattogram-branch',
      });
      await tenancyRepo.updateOffice({
        tenantId: tenant.id,
        officeId: office2.id,
        status: 'archived',
      });

      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: office1.id,
        membershipId: staffA.id,
        roleId: roles.office_member,
      });
      const assignmentB = await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: office1.id,
        membershipId: staffB.id,
        roleId: roles.office_member,
      });
      await tenancyRepo.updateOfficeAssignment({
        tenantId: tenant.id,
        officeId: office1.id,
        assignmentId: assignmentB.id,
        status: 'revoked',
      });

      const res = await harness.app.request(
        `/api/v1/platform/tenants/${tenant.id}/offices?page=1&pageSize=10`,
        {
          method: 'GET',
          headers: { cookie: admin.jar.toHeader() },
        },
      );
      expect(res.status).toBe(200);
      const body = PaginatedPlatformTenantOfficesResponseSchema.parse(await res.json());
      expect(body.meta).toEqual({
        page: 1,
        pageSize: 10,
        totalItems: 2,
        totalPages: 1,
      });

      const hq = body.items.find((o) => o.id === office1.id);
      const branch = body.items.find((o) => o.id === office2.id);
      expect(hq).toMatchObject({
        location: '',
        staffCount: 1,
        status: 'active',
        lifecycleStatus: 'active',
      });
      expect(branch).toMatchObject({
        location: '',
        staffCount: 0,
        status: 'archived',
        lifecycleStatus: 'archived',
      });
    });
  });

  describe('edge cases', () => {
    it('returns empty items for out-of-range page and tenants with no offices or owner', async () => {
      const admin = await seedSuperAdmin();
      const { tenancyRepo } = harness.container;

      const tenant = await tenancyRepo.insertTenant({
        name: 'Suspended Co',
        slug: 'suspended-co',
      });
      await tenancyRepo.updateTenantStatus({
        tenantId: asTenantId(tenant.id),
        status: 'suspended',
      });

      const tenantPageRes = await harness.app.request(
        '/api/v1/platform/tenants?page=1&pageSize=25',
        {
          method: 'GET',
          headers: { cookie: admin.jar.toHeader() },
        },
      );
      expect(tenantPageRes.status).toBe(200);
      const tenantPage = PaginatedPlatformTenantsResponseSchema.parse(await tenantPageRes.json());
      expect(tenantPage.items[0]).toMatchObject({
        id: tenant.id,
        status: 'suspended',
        lifecycleStatus: 'suspended',
        ownerName: '',
      });

      const emptyPageRes = await harness.app.request(
        '/api/v1/platform/tenants?page=5&pageSize=25',
        {
          method: 'GET',
          headers: { cookie: admin.jar.toHeader() },
        },
      );
      expect(emptyPageRes.status).toBe(200);
      const emptyPage = PaginatedPlatformTenantsResponseSchema.parse(await emptyPageRes.json());
      expect(emptyPage.items).toEqual([]);
      expect(emptyPage.meta).toEqual({
        page: 5,
        pageSize: 25,
        totalItems: 1,
        totalPages: 1,
      });

      const officesRes = await harness.app.request(
        `/api/v1/platform/tenants/${tenant.id}/offices`,
        {
          method: 'GET',
          headers: { cookie: admin.jar.toHeader() },
        },
      );
      expect(officesRes.status).toBe(200);
      const officesBody = PaginatedPlatformTenantOfficesResponseSchema.parse(
        await officesRes.json(),
      );
      expect(officesBody).toEqual({
        items: [],
        meta: { page: 1, pageSize: 25, totalItems: 0, totalPages: 0 },
      });
    });
  });

  describe('error cases', () => {
    it('returns 403 for non-admin callers, 422 for malformed tenantId, and 404 for unknown tenant', async () => {
      const admin = await seedSuperAdmin();
      const customer = await createSignedInUser(harness, {
        name: 'Regular Customer',
        email: 'customer@qrew.test',
      });

      const forbiddenTenants = await harness.app.request('/api/v1/platform/tenants', {
        method: 'GET',
        headers: { cookie: customer.jar.toHeader() },
      });
      expect(forbiddenTenants.status).toBe(403);

      const unknownId = generateId();
      const forbiddenOffices = await harness.app.request(
        `/api/v1/platform/tenants/${unknownId}/offices`,
        {
          method: 'GET',
          headers: { cookie: customer.jar.toHeader() },
        },
      );
      expect(forbiddenOffices.status).toBe(403);

      const malformedRes = await harness.app.request(
        '/api/v1/platform/tenants/not-a-uuid/offices',
        {
          method: 'GET',
          headers: { cookie: admin.jar.toHeader() },
        },
      );
      expect(malformedRes.status).toBe(422);
      const malformedBody = (await malformedRes.json()) as {
        error: { code: string; details?: Array<{ field?: string }> };
      };
      expect(malformedBody.error.code).toBe('VALIDATION_ERROR');
      expect(malformedBody.error.details?.some((d) => d.field === 'tenantId')).toBe(true);

      const notFoundRes = await harness.app.request(
        `/api/v1/platform/tenants/${unknownId}/offices`,
        {
          method: 'GET',
          headers: { cookie: admin.jar.toHeader() },
        },
      );
      expect(notFoundRes.status).toBe(404);
      const notFoundBody = (await notFoundRes.json()) as { error: { code: string } };
      expect(notFoundBody.error.code).toBe('TENANT_NOT_FOUND');
    });
  });
});
