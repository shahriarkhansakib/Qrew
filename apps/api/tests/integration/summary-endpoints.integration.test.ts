import { createHmac } from 'node:crypto';
import {
  ApiErrorSchema,
  CustomerDetailDtoSchema,
  OfficeSummaryDtoSchema,
  OrderDetailDtoSchema,
  PlatformSummaryDtoSchema,
  ProductDetailDtoSchema,
  TenantSummaryDtoSchema,
} from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asUserId } from '../../src/modules/authn/index.js';
import { asOfficeId, asTenantId, PERMISSIONS } from '../../src/modules/authz/index.js';
import {
  officeSettings,
  orders,
  productVariants,
} from '../../src/modules/commerce/infrastructure/schema.js';
import { hashMemberToken } from '../../src/modules/tenancy/infrastructure/member-session.js';
import { tenantInvitations, tenants } from '../../src/modules/tenancy/infrastructure/schema.js';
import { getDayBoundsUtc } from '../../src/shared/timezone.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

function generateTotpCode(totpUri: string): string {
  const secretBase32 = new URL(totpUri).searchParams.get('secret');
  if (!secretBase32) throw new Error(`Missing secret in TOTP URI: ${totpUri}`);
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
  const counter = Math.floor(Date.now() / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', Buffer.from(bytes)).update(msg).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const code =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    (((hmac[offset + 1] ?? 0) & 0xff) << 16) |
    (((hmac[offset + 2] ?? 0) & 0xff) << 8) |
    ((hmac[offset + 3] ?? 0) & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

describe('Summary endpoints', () => {
  let harness: TestHarness;
  let keys = 0;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  beforeEach(async () => {
    await harness.resetDatabase();
    keys = 0;
  });

  afterAll(async () => {
    await harness.close();
  });

  async function request(
    cookie: string,
    method: Method,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    return harness.app.request(path, {
      method,
      headers: {
        cookie,
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function expectError(res: Response, status: number, code: string) {
    const { error } = ApiErrorSchema.parse(await res.json());
    expect({ status: res.status, code: error.code }).toEqual({ status, code });
  }

  async function createVerifiedSignedInUser(email: string, name = email) {
    const { userDirectory, passwordHasher } = harness.container;
    const user = await userDirectory.provisionVerifiedCredentialUser({
      email,
      name,
      passwordHash: await passwordHasher.hash(PASSWORD),
    });
    const signIn = await request('', 'POST', '/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    expect(signIn.status).toBe(200);
    const jar = new TestCookieJar();
    jar.ingest(signIn);
    return { userId: user.id, jar, cookie: jar.toHeader() };
  }

  async function createSuperAdminCookie(email = 'super@qrew.test'): Promise<string> {
    const { jar } = await createVerifiedSignedInUser(email, 'Super Admin');
    await harness.container.bootstrapSuperAdmin.execute({ email });

    const remaining = 30 - (Math.floor(Date.now() / 1000) % 30);
    if (remaining < 3) {
      await new Promise((resolve) => setTimeout(resolve, (remaining + 1) * 1000));
    }
    const enableRes = await request(jar.toHeader(), 'POST', '/api/auth/two-factor/enable', {
      password: PASSWORD,
    });
    expect(enableRes.status).toBe(200);
    const { totpURI } = (await enableRes.json()) as { totpURI: string };
    const verifyRes = await request(jar.toHeader(), 'POST', '/api/auth/two-factor/verify-totp', {
      code: generateTotpCode(totpURI),
    });
    expect(verifyRes.status).toBe(200);
    jar.ingest(verifyRes);
    return jar.toHeader();
  }

  async function seedShop(slug: string) {
    const { authzRepo, tenancyRepo } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();
    const tenant = await tenancyRepo.insertTenant({ name: slug, slug });
    const [north, south] = await Promise.all(
      ['north', 'south'].map((office) =>
        tenancyRepo.insertOffice({ tenantId: tenant.id, name: office, slug: office }),
      ),
    );
    if (!north || !south) throw new Error('Offices were not seeded');
    await harness.container.db.insert(officeSettings).values([
      { tenantId: tenant.id, officeId: north.id, currency: 'BDT' },
      { tenantId: tenant.id, officeId: south.id, currency: 'BDT' },
    ]);

    const owner = await createVerifiedSignedInUser(`owner@${slug}.test`, 'Owner');
    const membership = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: asUserId(owner.userId),
      email: `owner@${slug}.test`,
      name: 'Owner',
      roleId: roles.tenant_owner,
    });
    for (const office of [north, south]) {
      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: office.id,
        membershipId: membership.id,
        roleId: roles.office_owner,
      });
    }

    for (const office of [north, south]) {
      for (const moduleKey of [
        'products',
        'inventory',
        'orders',
        'clients',
        'members',
        'roles',
      ] as const) {
        await harness.container.officeModuleRepo.enableModule({
          tenantId: asTenantId(tenant.id),
          officeId: asOfficeId(office.id),
          moduleKey,
          enabledBy: null,
        });
      }
    }

    return { roles, tenant, north, south, ownerCookie: owner.cookie };
  }

  async function seedOrderFixture(
    cookie: string,
    tenantId: string,
    officeId: string,
    opts: { skuPrefix: string; stock?: number; lowStockThreshold?: number },
  ) {
    const base = `/api/v1/tenants/${tenantId}/offices/${officeId}/commerce`;
    const prodRes = await request(cookie, 'POST', `${base}/products`, {
      name: `Product ${opts.skuPrefix}`,
      optionNames: [],
      variants: [
        {
          sku: `${opts.skuPrefix}-V1`,
          options: {},
          priceMinor: 500,
          initialStock: opts.stock ?? 20,
          lowStockThreshold: opts.lowStockThreshold ?? 5,
        },
      ],
    });
    expect(prodRes.status).toBe(201);
    const product = ProductDetailDtoSchema.parse(await prodRes.json());
    const variantId = product.variants[0]!.id;

    const custRes = await request(cookie, 'POST', `${base}/customers`, {
      name: `Customer ${opts.skuPrefix}`,
      phone: `+8801700${String(++keys).padStart(6, '0')}`,
    });
    expect(custRes.status).toBe(201);
    const customer = CustomerDetailDtoSchema.parse(await custRes.json());

    return { productId: product.id, variantId, customerId: customer.id };
  }

  async function createAdminOrder(
    cookie: string,
    tenantId: string,
    officeId: string,
    customerId: string,
    variantId: string,
    status?: 'confirmed' | 'shipped' | 'delivered' | 'cancelled',
  ) {
    const base = `/api/v1/tenants/${tenantId}/offices/${officeId}/commerce`;
    const res = await request(
      cookie,
      'POST',
      `${base}/orders`,
      { customerId, items: [{ variantId, quantity: 1 }] },
      { 'Idempotency-Key': `key-${++keys}` },
    );
    expect(res.status).toBe(201);
    const order = OrderDetailDtoSchema.parse(await res.json());

    if (status === 'cancelled') {
      const cancelRes = await request(cookie, 'POST', `${base}/orders/${order.id}/cancel`, {
        reason: 'Test cancel',
      });
      expect(cancelRes.status).toBe(200);
    } else if (status === 'confirmed' || status === 'shipped' || status === 'delivered') {
      const steps: ('confirmed' | 'shipped' | 'delivered')[] =
        status === 'confirmed'
          ? ['confirmed']
          : status === 'shipped'
            ? ['confirmed', 'shipped']
            : ['confirmed', 'shipped', 'delivered'];
      for (const nextStatus of steps) {
        const stepRes = await request(cookie, 'POST', `${base}/orders/${order.id}/status`, {
          status: nextStatus,
        });
        expect(stepRes.status).toBe(200);
      }
    }

    return order.id;
  }

  async function createCustomRole(
    tenantId: string,
    officeId: string | null,
    key: string,
    permissions: readonly string[],
  ): Promise<string> {
    const role = await harness.container.authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantId),
      officeId: officeId ? asOfficeId(officeId) : null,
      scopeType: officeId ? 'office' : 'tenant',
      key,
      name: key,
      permissions,
    });
    return role.id;
  }

  async function createMemberWithCookie(input: {
    tenantId: string;
    email: string;
    tenantRoleId: string;
    officeAssignments?: readonly { officeId: string; roleId: string }[];
  }) {
    const membership = await harness.container.tenancyRepo.insertMembership({
      tenantId: asTenantId(input.tenantId),
      userId: null,
      email: input.email,
      name: input.email,
      roleId: input.tenantRoleId,
    });
    for (const assignment of input.officeAssignments ?? []) {
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId: asTenantId(input.tenantId),
        officeId: asOfficeId(assignment.officeId),
        membershipId: membership.id,
        roleId: assignment.roleId,
      });
    }
    const token = `member-token-${membership.id}`;
    await harness.container.tenancyRepo.insertMemberSession({
      tenantId: asTenantId(input.tenantId),
      membershipId: membership.id,
      tokenHash: hashMemberToken(token),
      expiresAt: new Date(Date.now() + 60_000),
    });
    return { membershipId: membership.id, cookie: `qrew_member_session=${token}` };
  }

  describe('happy paths', () => {
    it('returns platform tenant counts by status, active office count, and 5 most recent tenants', async () => {
      const adminCookie = await createSuperAdminCookie();
      const createdIds: string[] = [];

      for (let i = 1; i <= 7; i += 1) {
        const t = await harness.container.tenancyRepo.insertTenant({
          name: `Tenant ${i}`,
          slug: `tenant-${i}`,
        });
        // Space createdAt deterministically so recentTenants order is unambiguous
        await harness.container.db
          .update(tenants)
          .set({ createdAt: new Date(Date.UTC(2026, 0, i)) })
          .where(eq(tenants.id, t.id));
        createdIds.push(t.id);

        await harness.container.tenancyRepo.insertOffice({
          tenantId: t.id,
          name: `Active ${i}`,
          slug: `active-${i}`,
        });
      }

      // Suspend 2 tenants and add 1 archived office
      await harness.container.tenancyRepo.updateTenantStatus({
        tenantId: asTenantId(createdIds[0]!),
        status: 'suspended',
      });
      await harness.container.tenancyRepo.updateTenantStatus({
        tenantId: asTenantId(createdIds[1]!),
        status: 'suspended',
      });
      const archived = await harness.container.tenancyRepo.insertOffice({
        tenantId: asTenantId(createdIds[2]!),
        name: 'Archived Office',
        slug: 'archived-office',
      });
      await harness.container.tenancyRepo.updateOffice({
        tenantId: asTenantId(createdIds[2]!),
        officeId: archived.id,
        status: 'archived',
      });

      const res = await request(adminCookie, 'GET', '/api/v1/platform/summary');
      expect(res.status).toBe(200);
      const summary = PlatformSummaryDtoSchema.parse(await res.json());

      expect(summary.tenants).toEqual({ total: 7, active: 5, suspended: 2 });
      expect(summary.officeCount).toBe(7);
      expect(summary.recentTenants.map((t) => t.slug)).toEqual([
        'tenant-7',
        'tenant-6',
        'tenant-5',
        'tenant-4',
        'tenant-3',
      ]);
    });

    it('returns tenant summary counts isolated to the tenant and scoped for office-level members', async () => {
      const alpha = await seedShop('alpha');
      const beta = await seedShop('beta');

      // Seed orders in Alpha North (2), Alpha South (1), and Beta North (3)
      const alphaNorthFix = await seedOrderFixture(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.north.id,
        { skuPrefix: 'AN' },
      );
      const alphaSouthFix = await seedOrderFixture(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.south.id,
        { skuPrefix: 'AS' },
      );
      const betaNorthFix = await seedOrderFixture(beta.ownerCookie, beta.tenant.id, beta.north.id, {
        skuPrefix: 'BN',
      });

      await createAdminOrder(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.north.id,
        alphaNorthFix.customerId,
        alphaNorthFix.variantId,
      );
      await createAdminOrder(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.north.id,
        alphaNorthFix.customerId,
        alphaNorthFix.variantId,
        'confirmed',
      );
      await createAdminOrder(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.south.id,
        alphaSouthFix.customerId,
        alphaSouthFix.variantId,
      );
      await createAdminOrder(
        beta.ownerCookie,
        beta.tenant.id,
        beta.north.id,
        betaNorthFix.customerId,
        betaNorthFix.variantId,
      );

      // Seed active member + pending invitation in Alpha, and extra member + invitation in Beta
      await harness.container.tenancyRepo.insertInvitation({
        tenantId: alpha.tenant.id,
        email: 'invite1@alpha.test',
        roleId: null,
        officeId: null,
        officeRoleId: null,
        tokenHash: 'hash-alpha-1',
        invitedByUserId: null,
        invitedByMembershipId: null,
        expiresAt: new Date(Date.now() + 3600_000),
      });
      await harness.container.tenancyRepo.insertInvitation({
        tenantId: beta.tenant.id,
        email: 'invite1@beta.test',
        roleId: null,
        officeId: null,
        officeRoleId: null,
        tokenHash: 'hash-beta-1',
        invitedByUserId: null,
        invitedByMembershipId: null,
        expiresAt: new Date(Date.now() + 3600_000),
      });

      const emptyTenantRoleId = await createCustomRole(alpha.tenant.id, null, 'no-tenant', []);
      const northMember = await createMemberWithCookie({
        tenantId: alpha.tenant.id,
        email: 'north@alpha.test',
        tenantRoleId: emptyTenantRoleId,
        officeAssignments: [
          {
            officeId: alpha.north.id,
            roleId: await createCustomRole(alpha.tenant.id, alpha.north.id, 'north-staff', [
              'office.profile.read',
            ]),
          },
        ],
      });

      // Owner sees all 4 counts isolated to Alpha
      const ownerRes = await request(
        alpha.ownerCookie,
        'GET',
        `/api/v1/tenants/${alpha.tenant.id}/summary`,
      );
      expect(ownerRes.status).toBe(200);
      expect(TenantSummaryDtoSchema.parse(await ownerRes.json())).toEqual({
        timeZone: 'Asia/Dhaka',
        officeCount: 2,
        memberCount: 2,
        pendingInvitations: 1,
      });

      // Office-scoped member in North sees no tenant counts and no office numbers
      const memberRes = await request(
        northMember.cookie,
        'GET',
        `/api/v1/tenants/${alpha.tenant.id}/summary`,
      );
      expect(memberRes.status).toBe(200);
      const memberJson = (await memberRes.json()) as Record<string, unknown>;
      expect(TenantSummaryDtoSchema.parse(memberJson)).toEqual({
        timeZone: 'Asia/Dhaka',
      });
      expect('officeCount' in memberJson).toBe(false);
      expect('memberCount' in memberJson).toBe(false);
      expect('pendingInvitations' in memberJson).toBe(false);
      expect('todayOrders' in memberJson).toBe(false);
    });

    it('returns office summary with today status breakdown, pending backlog, web vs admin, and low-stock count', async () => {
      const alpha = await seedShop('alpha');
      const beta = await seedShop('beta');

      // North: 1 low-stock variant (stock 5 == threshold 5), 1 exact 0 stock (threshold 0), 1 healthy (stock 10 > threshold 2)
      const northLow = await seedOrderFixture(alpha.ownerCookie, alpha.tenant.id, alpha.north.id, {
        skuPrefix: 'LOW1',
        stock: 10,
        lowStockThreshold: 5,
      });
      await seedOrderFixture(alpha.ownerCookie, alpha.tenant.id, alpha.north.id, {
        skuPrefix: 'LOW2',
        stock: 0,
        lowStockThreshold: 0,
      });
      await seedOrderFixture(alpha.ownerCookie, alpha.tenant.id, alpha.north.id, {
        skuPrefix: 'OK1',
        stock: 20,
        lowStockThreshold: 2,
      });

      // South & Beta low-stock variants (must NOT count for Alpha North)
      await seedOrderFixture(alpha.ownerCookie, alpha.tenant.id, alpha.south.id, {
        skuPrefix: 'SOUTH',
        stock: 0,
        lowStockThreshold: 5,
      });
      await seedOrderFixture(beta.ownerCookie, beta.tenant.id, beta.north.id, {
        skuPrefix: 'BETA',
        stock: 0,
        lowStockThreshold: 5,
      });

      // Create 5 orders in North today (4 admin across statuses + 1 web pending), dropping LOW1 stock from 10 -> 5 (low stock!)
      await createAdminOrder(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.north.id,
        northLow.customerId,
        northLow.variantId,
      ); // pending (admin)
      await createAdminOrder(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.north.id,
        northLow.customerId,
        northLow.variantId,
        'confirmed',
      );
      await createAdminOrder(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.north.id,
        northLow.customerId,
        northLow.variantId,
        'shipped',
      );
      await createAdminOrder(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.north.id,
        northLow.customerId,
        northLow.variantId,
        'delivered',
      );
      // Cancelled returns 1 stock
      await createAdminOrder(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.north.id,
        northLow.customerId,
        northLow.variantId,
        'cancelled',
      );
      // Consume 2 more so LOW1 ends at stock 5 == threshold 5 (pending web order + pending admin order)
      await createAdminOrder(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.north.id,
        northLow.customerId,
        northLow.variantId,
      );
      const webPendingId = await createAdminOrder(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.north.id,
        northLow.customerId,
        northLow.variantId,
      );
      await harness.container.db
        .update(orders)
        .set({ source: 'web' })
        .where(eq(orders.id, webPendingId));

      const res = await request(
        alpha.ownerCookie,
        'GET',
        `/api/v1/tenants/${alpha.tenant.id}/offices/${alpha.north.id}/summary`,
      );
      expect(res.status).toBe(200);
      expect(OfficeSummaryDtoSchema.parse(await res.json())).toEqual({
        timeZone: 'Asia/Dhaka',
        todayOrdersByStatus: {
          pending: 3,
          confirmed: 1,
          shipped: 1,
          delivered: 1,
          cancelled: 1,
        },
        pendingOrders: 3,
        todayOrdersBySource: {
          web: 1,
          admin: 6,
        },
        lowStockVariantCount: 2,
      });
    });
  });

  describe('edge cases', () => {
    it('omits unauthorized fields on tenant and office summary endpoints', async () => {
      const alpha = await seedShop('alpha');

      const officeListOnlyRole = await createCustomRole(alpha.tenant.id, null, 'office-list-only', [
        PERMISSIONS.OFFICE_READ,
      ]);
      const memberReadOnlyRole = await createCustomRole(alpha.tenant.id, null, 'member-read-only', [
        PERMISSIONS.TENANT_MEMBER_READ,
      ]);
      const emptyTenantRole = await createCustomRole(alpha.tenant.id, null, 'empty-tenant', []);
      const orderOnlyOfficeRole = await createCustomRole(
        alpha.tenant.id,
        alpha.north.id,
        'order-only',
        [PERMISSIONS.OFFICE_COMMERCE_ORDER_READ],
      );
      const stockOnlyOfficeRole = await createCustomRole(
        alpha.tenant.id,
        alpha.north.id,
        'stock-only',
        [PERMISSIONS.OFFICE_COMMERCE_STOCK_READ],
      );

      const officeViewer = await createMemberWithCookie({
        tenantId: alpha.tenant.id,
        email: 'office-viewer@alpha.test',
        tenantRoleId: officeListOnlyRole,
      });
      const memberViewer = await createMemberWithCookie({
        tenantId: alpha.tenant.id,
        email: 'member-viewer@alpha.test',
        tenantRoleId: memberReadOnlyRole,
      });
      const orderViewer = await createMemberWithCookie({
        tenantId: alpha.tenant.id,
        email: 'order-viewer@alpha.test',
        tenantRoleId: emptyTenantRole,
        officeAssignments: [{ officeId: alpha.north.id, roleId: orderOnlyOfficeRole }],
      });
      const stockViewer = await createMemberWithCookie({
        tenantId: alpha.tenant.id,
        email: 'stock-viewer@alpha.test',
        tenantRoleId: emptyTenantRole,
        officeAssignments: [{ officeId: alpha.north.id, roleId: stockOnlyOfficeRole }],
      });

      const t1 = (await (
        await request(officeViewer.cookie, 'GET', `/api/v1/tenants/${alpha.tenant.id}/summary`)
      ).json()) as Record<string, unknown>;
      expect(t1).toEqual({ timeZone: 'Asia/Dhaka', officeCount: 2 });
      expect('memberCount' in t1).toBe(false);
      expect('pendingInvitations' in t1).toBe(false);
      expect('todayOrders' in t1).toBe(false);

      const t2 = (await (
        await request(memberViewer.cookie, 'GET', `/api/v1/tenants/${alpha.tenant.id}/summary`)
      ).json()) as Record<string, unknown>;
      expect(t2).toEqual({
        timeZone: 'Asia/Dhaka',
        memberCount: 5,
        pendingInvitations: 0,
      });
      expect('officeCount' in t2).toBe(false);
      expect('todayOrders' in t2).toBe(false);

      const o1 = (await (
        await request(
          orderViewer.cookie,
          'GET',
          `/api/v1/tenants/${alpha.tenant.id}/offices/${alpha.north.id}/summary`,
        )
      ).json()) as Record<string, unknown>;
      expect(o1).toEqual({
        timeZone: 'Asia/Dhaka',
        todayOrdersByStatus: {
          pending: 0,
          confirmed: 0,
          shipped: 0,
          delivered: 0,
          cancelled: 0,
        },
        pendingOrders: 0,
        todayOrdersBySource: { web: 0, admin: 0 },
      });
      expect('lowStockVariantCount' in o1).toBe(false);

      const o2 = (await (
        await request(
          stockViewer.cookie,
          'GET',
          `/api/v1/tenants/${alpha.tenant.id}/offices/${alpha.north.id}/summary`,
        )
      ).json()) as Record<string, unknown>;
      expect(o2).toEqual({ timeZone: 'Asia/Dhaka', lowStockVariantCount: 0 });
      expect('todayOrdersByStatus' in o2).toBe(false);
      expect('pendingOrders' in o2).toBe(false);
      expect('todayOrdersBySource' in o2).toBe(false);
    });

    it('excludes archived offices, archived variants, expired invitations, and pre-today Dhaka orders', async () => {
      const alpha = await seedShop('alpha');

      // Seed orders in North and South, then archive South
      const northFix = await seedOrderFixture(alpha.ownerCookie, alpha.tenant.id, alpha.north.id, {
        skuPrefix: 'N1',
        stock: 10,
        lowStockThreshold: 5,
      });
      const southFix = await seedOrderFixture(alpha.ownerCookie, alpha.tenant.id, alpha.south.id, {
        skuPrefix: 'S1',
      });
      const todayNorthId = await createAdminOrder(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.north.id,
        northFix.customerId,
        northFix.variantId,
      );
      const yesterdayNorthId = await createAdminOrder(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.north.id,
        northFix.customerId,
        northFix.variantId,
      );
      await createAdminOrder(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.south.id,
        southFix.customerId,
        southFix.variantId,
      );

      // Push yesterdayNorthId just before Asia/Dhaka today start (keeps status = 'pending')
      const { start } = getDayBoundsUtc(new Date());
      await harness.container.db
        .update(orders)
        .set({ createdAt: new Date(start.getTime() - 1_000) })
        .where(eq(orders.id, yesterdayNorthId));
      expect(todayNorthId).toBeTruthy();

      // Archive South office
      await harness.container.tenancyRepo.updateOffice({
        tenantId: alpha.tenant.id,
        officeId: alpha.south.id,
        status: 'archived',
      });

      // Archived low-stock variant in North must not count
      const archivedFix = await seedOrderFixture(
        alpha.ownerCookie,
        alpha.tenant.id,
        alpha.north.id,
        { skuPrefix: 'ARCH', stock: 0, lowStockThreshold: 5 },
      );
      await harness.container.db
        .update(productVariants)
        .set({ status: 'archived' })
        .where(eq(productVariants.id, archivedFix.variantId));

      // Expired pending invitation + revoked invitation must not count
      await harness.container.tenancyRepo.insertInvitation({
        tenantId: alpha.tenant.id,
        email: 'expired@alpha.test',
        roleId: null,
        officeId: null,
        officeRoleId: null,
        tokenHash: 'hash-exp',
        invitedByUserId: null,
        invitedByMembershipId: null,
        expiresAt: new Date(Date.now() - 60_000),
      });
      const revokedInv = await harness.container.tenancyRepo.insertInvitation({
        tenantId: alpha.tenant.id,
        email: 'revoked@alpha.test',
        roleId: null,
        officeId: null,
        officeRoleId: null,
        tokenHash: 'hash-rev',
        invitedByUserId: null,
        invitedByMembershipId: null,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await harness.container.db
        .update(tenantInvitations)
        .set({ status: 'revoked' })
        .where(eq(tenantInvitations.id, revokedInv.id));

      const tenantRes = await request(
        alpha.ownerCookie,
        'GET',
        `/api/v1/tenants/${alpha.tenant.id}/summary`,
      );
      expect(tenantRes.status).toBe(200);
      expect(await tenantRes.json()).toEqual({
        timeZone: 'Asia/Dhaka',
        officeCount: 1,
        memberCount: 1,
        pendingInvitations: 0,
      });

      const officeRes = await request(
        alpha.ownerCookie,
        'GET',
        `/api/v1/tenants/${alpha.tenant.id}/offices/${alpha.north.id}/summary`,
      );
      expect(officeRes.status).toBe(200);
      expect(await officeRes.json()).toEqual({
        timeZone: 'Asia/Dhaka',
        todayOrdersByStatus: {
          pending: 1,
          confirmed: 0,
          shipped: 0,
          delivered: 0,
          cancelled: 0,
        },
        pendingOrders: 2, // yesterday's pending order still counts in pending backlog
        todayOrdersBySource: { web: 0, admin: 1 },
        lowStockVariantCount: 0,
      });

      // Archived office summary itself is forbidden
      const archivedOfficeRes = await request(
        alpha.ownerCookie,
        'GET',
        `/api/v1/tenants/${alpha.tenant.id}/offices/${alpha.south.id}/summary`,
      );
      expect(archivedOfficeRes.status).toBe(403);
    });

    it('uses constant query count regardless of office count (no N+1)', async () => {
      const alpha = await seedShop('alpha');
      const querySpy = vi.spyOn(harness.container.pool, 'query');

      await request(alpha.ownerCookie, 'GET', `/api/v1/tenants/${alpha.tenant.id}/summary`);
      const baselineQueries = querySpy.mock.calls.length;

      for (let i = 1; i <= 5; i += 1) {
        await harness.container.tenancyRepo.insertOffice({
          tenantId: alpha.tenant.id,
          name: `Extra ${i}`,
          slug: `extra-${i}`,
        });
      }

      querySpy.mockClear();
      await request(alpha.ownerCookie, 'GET', `/api/v1/tenants/${alpha.tenant.id}/summary`);
      const scaledQueries = querySpy.mock.calls.length;

      querySpy.mockRestore();
      expect(scaledQueries).toBe(baselineQueries);
    });
  });

  describe('error cases', () => {
    it('rejects unauthenticated, cross-tenant, wrong-scope, and malformed requests', async () => {
      const alpha = await seedShop('alpha');
      const beta = await seedShop('beta');
      const adminCookie = await createSuperAdminCookie();

      // 401 unauthenticated
      await expectError(await request('', 'GET', '/api/v1/platform/summary'), 401, 'UNAUTHORIZED');
      await expectError(
        await request('', 'GET', `/api/v1/tenants/${alpha.tenant.id}/summary`),
        401,
        'UNAUTHORIZED',
      );
      await expectError(
        await request(
          '',
          'GET',
          `/api/v1/tenants/${alpha.tenant.id}/offices/${alpha.north.id}/summary`,
        ),
        401,
        'UNAUTHORIZED',
      );

      // 403 customer on platform summary, platform admin on tenant/office summary
      await expectError(
        await request(alpha.ownerCookie, 'GET', '/api/v1/platform/summary'),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await request(adminCookie, 'GET', `/api/v1/tenants/${alpha.tenant.id}/summary`),
        403,
        'PLATFORM_ADMIN_CUSTOMER_ACCESS_DENIED',
      );
      await expectError(
        await request(
          adminCookie,
          'GET',
          `/api/v1/tenants/${alpha.tenant.id}/offices/${alpha.north.id}/summary`,
        ),
        403,
        'PLATFORM_ADMIN_CUSTOMER_ACCESS_DENIED',
      );

      // 403 cross-tenant and cross-office isolation
      await expectError(
        await request(beta.ownerCookie, 'GET', `/api/v1/tenants/${alpha.tenant.id}/summary`),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await request(
          alpha.ownerCookie,
          'GET',
          `/api/v1/tenants/${alpha.tenant.id}/offices/${beta.north.id}/summary`,
        ),
        403,
        'FORBIDDEN',
      );

      const emptyTenantRole = await createCustomRole(alpha.tenant.id, null, 'empty-t', []);
      const emptyOfficeRole = await createCustomRole(
        alpha.tenant.id,
        alpha.north.id,
        'empty-o',
        [],
      );
      const restricted = await createMemberWithCookie({
        tenantId: alpha.tenant.id,
        email: 'restricted@alpha.test',
        tenantRoleId: emptyTenantRole,
        officeAssignments: [{ officeId: alpha.north.id, roleId: emptyOfficeRole }],
      });
      await expectError(
        await request(
          restricted.cookie,
          'GET',
          `/api/v1/tenants/${alpha.tenant.id}/offices/${alpha.south.id}/summary`,
        ),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await request(
          restricted.cookie,
          'GET',
          `/api/v1/tenants/${alpha.tenant.id}/offices/${alpha.north.id}/summary`,
        ),
        403,
        'FORBIDDEN',
      );

      // 422 malformed UUID
      await expectError(
        await request(alpha.ownerCookie, 'GET', '/api/v1/tenants/not-a-uuid/summary'),
        422,
        'VALIDATION_ERROR',
      );
      await expectError(
        await request(
          alpha.ownerCookie,
          'GET',
          `/api/v1/tenants/${alpha.tenant.id}/offices/not-a-uuid/summary`,
        ),
        422,
        'VALIDATION_ERROR',
      );
    });
  });
});
