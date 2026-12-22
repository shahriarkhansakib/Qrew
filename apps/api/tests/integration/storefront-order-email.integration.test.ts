import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runStorefrontChannel } from '../../src/cli/storefront/run-storefront-channel.js';
import { asSessionId, asUserId } from '../../src/modules/authn/index.js';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { PERMISSIONS } from '../../src/modules/authz/index.js';
import { officeSettings } from '../../src/modules/commerce/infrastructure/schema.js';
import type { EmailMessage } from '../../src/shared/email-port.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

const ORIGIN = 'https://shop.example.com';

describe('Storefront web order staff email notification (#66)', () => {
  let harness: TestHarness;
  let seq = 0;

  beforeAll(async () => {
    harness = await createTestHarness({
      turnstile: { verify: async (token) => token === 'human' },
    });
  });

  beforeEach(async () => {
    await harness.resetDatabase();
    seq += 1;
  });

  afterAll(async () => {
    await harness.close();
  });

  async function seedOfficeShop() {
    const { authzRepo, tenancyRepo, officeModuleRepo, createProduct } = harness.container;
    const roles = await authzRepo.ensureSystemRolesSeeded();

    const ownerUser = await harness.container.db
      .insert(authUsers)
      .values({
        name: 'Shop Owner',
        email: 'owner@shop.test',
        emailVerified: true,
      })
      .returning();
    const ownerUserId = ownerUser[0]?.id as string;

    const tenant = await tenancyRepo.insertTenant({
      name: 'Dhaka Shop',
      slug: `dhaka-shop-${seq}`,
    });
    const ownerMembership = await tenancyRepo.insertMembership({
      tenantId: tenant.id,
      userId: asUserId(ownerUserId),
      email: 'owner@shop.test',
      name: 'Shop Owner',
      passwordHash: null,
      emailVerifiedAt: new Date(),
      roleId: roles.tenant_owner,
      status: 'active',
    });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'Main Office',
      slug: 'main-office',
    });
    await harness.container.db
      .insert(officeSettings)
      .values({ tenantId: tenant.id, officeId: office.id, currency: 'BDT' });
    await tenancyRepo.insertOfficeAssignment({
      tenantId: tenant.id,
      officeId: office.id,
      membershipId: ownerMembership.id,
      roleId: roles.office_owner,
    });

    for (const moduleKey of ['products', 'inventory', 'clients', 'orders', 'channels'] as const) {
      await officeModuleRepo.enableModule({
        tenantId: tenant.id,
        officeId: office.id,
        moduleKey,
        enabledBy: ownerUserId,
      });
    }

    const createdProduct = await createProduct.execute({
      decision: {
        actorKind: 'user',
        actorUserId: ownerUserId as never,
        actorMembershipId: ownerMembership.id,
        scope: { kind: 'office', tenantId: tenant.id, officeId: office.id },
        roleKey: 'tenant_owner',
        permissions: new Set([
          PERMISSIONS.OFFICE_COMMERCE_PRODUCT_CREATE,
          PERMISSIONS.OFFICE_COMMERCE_VARIANT_CREATE,
        ]),
        tenantId: tenant.id,
        officeId: office.id,
      } as never,
      product: {
        name: 'Cotton Kurta',
        optionNames: ['Size'],
        fields: {},
        variants: [
          {
            sku: `KURTA-${seq}`,
            options: { Size: 'M' },
            priceMinor: 120000,
            initialStock: 20,
            lowStockThreshold: 2,
            fields: {},
          },
        ],
      },
    });
    const variant = createdProduct.variants[0];
    if (!variant) throw new Error('Expected variant');

    const channelResult = await runStorefrontChannel(
      [
        'create',
        '--tenant-slug',
        tenant.slug,
        '--office-slug',
        office.slug,
        '--name',
        'Web',
        '--origin',
        ORIGIN,
      ],
      { container: harness.container },
    );
    const publishableKey = channelResult.channels[0]?.publishableKey as string;

    return { tenant, office, roles, ownerMembership, variant, publishableKey };
  }

  async function postCheckout(publishableKey: string, variantId: string, idempotencyKey: string) {
    return harness.app.request('/api/storefront/v1/checkout', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        'x-forwarded-for': `203.0.113.${seq}`,
        'x-qrew-storefront-key': publishableKey,
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify({
        customer: { name: 'Rina Akter', phone: '01711223344' },
        address: 'House 42, Road 7, Dhanmondi',
        district: 'Dhaka',
        lines: [{ variantId, quantity: 2 }],
        turnstileToken: 'human',
      }),
    });
  }

  describe('happy paths', () => {
    it('emails permitted active office members with order details and admin link, omitting phone and street address', async () => {
      const { tenant, office, variant, publishableKey } = await seedOfficeShop();
      const { authzRepo, tenancyRepo } = harness.container;

      const customReadRole = await authzRepo.insertCustomRole({
        tenantId: tenant.id,
        scopeType: 'office',
        officeId: office.id,
        key: 'order_watcher',
        name: 'Order Watcher',
        permissions: [PERMISSIONS.OFFICE_COMMERCE_ORDER_READ],
      });
      const watcher = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: 'watcher@shop.test',
        name: 'Order Watcher',
        passwordHash: null,
        emailVerifiedAt: new Date(),
        roleId: null,
        status: 'active',
      });
      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: office.id,
        membershipId: watcher.id,
        roleId: customReadRole.id,
      });

      const res = await postCheckout(publishableKey, variant.id, 'web-order-1');
      expect(res.status).toBe(201);
      const body = (await res.json()) as { orderNumber: number };

      await vi.waitFor(() => {
        expect(harness.emailSpy.sent.map((m) => m.to).sort()).toEqual([
          'owner@shop.test',
          'watcher@shop.test',
        ]);
      });
      const email = harness.emailSpy.sent[0] as EmailMessage;
      expect(email.subject).toContain(`#${body.orderNumber}`);
      expect(email.text).toContain('2 items');
      expect(email.text).toContain('Dhaka');
      expect(email.text).toContain(`/office/${tenant.slug}/${office.slug}/orders`);
      expect(email.text).not.toContain('01711223344');
      expect(email.text).not.toContain('House 42, Road 7');
      expect(email.html).not.toContain('01711223344');
      expect(email.html).not.toContain('House 42, Road 7');
    });

    it('matches AuthorizationEngine decisions for tenant_owner, tenant_admin, additional-role members, and non-permitted members', async () => {
      const { tenant, office, roles, variant, publishableKey } = await seedOfficeShop();
      const { authzRepo, tenancyRepo, authorizationEngine } = harness.container;

      const createUniversalMember = async (
        email: string,
        name: string,
        tenantRoleId: string,
        officeRoleId?: string,
      ) => {
        const [user] = await harness.container.db
          .insert(authUsers)
          .values({ name, email, emailVerified: true })
          .returning();
        const userId = asUserId(user?.id as string);
        const membership = await tenancyRepo.insertMembership({
          tenantId: tenant.id,
          userId,
          email,
          name,
          passwordHash: null,
          emailVerifiedAt: new Date(),
          roleId: tenantRoleId,
          status: 'active',
        });
        let assignmentId: string | null = null;
        if (officeRoleId) {
          const assignment = await tenancyRepo.insertOfficeAssignment({
            tenantId: tenant.id,
            officeId: office.id,
            membershipId: membership.id,
            roleId: officeRoleId,
          });
          assignmentId = assignment.id;
        }
        return { userId, email, name, assignmentId };
      };

      // The office already has its one owner, so other order readers hold a custom role.
      const orderReaderRole = await authzRepo.insertCustomRole({
        tenantId: tenant.id,
        scopeType: 'office',
        officeId: office.id,
        key: 'order_reader',
        name: 'Order Reader',
        permissions: [PERMISSIONS.OFFICE_COMMERCE_ORDER_READ],
      });
      const adminUser = await createUniversalMember(
        'admin@shop.test',
        'Office Owner',
        roles.tenant_owner,
        orderReaderRole.id,
      );
      const noOrderTenantRole = await authzRepo.insertCustomRole({
        tenantId: tenant.id,
        scopeType: 'tenant',
        officeId: null,
        key: 'tenant_catalog_only',
        name: 'Tenant Catalog Only',
        permissions: [PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ],
      });
      const noOrderOfficeRole = await authzRepo.insertCustomRole({
        tenantId: tenant.id,
        scopeType: 'office',
        officeId: office.id,
        key: 'office_catalog_only',
        name: 'Office Catalog Only',
        permissions: [PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ],
      });
      const extraOrderRole = await authzRepo.insertCustomRole({
        tenantId: tenant.id,
        scopeType: 'office',
        officeId: office.id,
        key: 'office_extra_order_read',
        name: 'Extra Order Read',
        permissions: [PERMISSIONS.OFFICE_COMMERCE_ORDER_READ],
      });

      const extraRoleUser = await createUniversalMember(
        'extra@shop.test',
        'Extra Role Staff',
        noOrderTenantRole.id,
        noOrderOfficeRole.id,
      );
      await tenancyRepo.attachOfficeAssignmentCustomRole({
        tenantId: tenant.id,
        officeId: office.id,
        assignmentId: extraRoleUser.assignmentId as string,
        roleId: extraOrderRole.id,
      });

      const deniedUser = await createUniversalMember(
        'denied@shop.test',
        'Denied Staff',
        noOrderTenantRole.id,
        noOrderOfficeRole.id,
      );

      const res = await postCheckout(publishableKey, variant.id, 'web-order-authz-parity');
      expect(res.status).toBe(201);

      await vi.waitFor(() => {
        expect(harness.emailSpy.sent.map((m) => m.to).sort()).toEqual([
          'admin@shop.test',
          'extra@shop.test',
          'owner@shop.test',
        ]);
      });

      const scope = { kind: 'office', tenantId: tenant.id, officeId: office.id } as const;
      for (const allowed of [adminUser, extraRoleUser]) {
        const decision = await authorizationEngine.authorize({
          identity: {
            sessionId: asSessionId('test-session'),
            userId: allowed.userId,
            email: allowed.email,
            name: allowed.name,
            emailVerified: true,
            mfaEnabled: false,
          },
          scope,
          permission: PERMISSIONS.OFFICE_COMMERCE_ORDER_READ,
        });
        expect(decision.roleKey).toBeTruthy();
      }

      await expect(
        authorizationEngine.authorize({
          identity: {
            sessionId: asSessionId('test-session'),
            userId: deniedUser.userId,
            email: deniedUser.email,
            name: deniedUser.name,
            emailVerified: true,
            mfaEnabled: false,
          },
          scope,
          permission: PERMISSIONS.OFFICE_COMMERCE_ORDER_READ,
        }),
      ).rejects.toThrow();
    });
  });

  describe('edge cases', () => {
    it('excludes suspended memberships, revoked office assignments, other offices, and non-permitted roles', async () => {
      const { tenant, office, roles, variant, publishableKey } = await seedOfficeShop();
      const { authzRepo, tenancyRepo } = harness.container;

      const noOrderRole = await authzRepo.insertCustomRole({
        tenantId: tenant.id,
        scopeType: 'office',
        officeId: office.id,
        key: 'catalog_only',
        name: 'Catalog Only',
        permissions: [PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ],
      });
      // Non-permitted active member (use a custom tenant role without order.read too)
      const tenantCatalogRole = await authzRepo.insertCustomRole({
        tenantId: tenant.id,
        scopeType: 'tenant',
        officeId: null,
        key: 'tenant_catalog_only',
        name: 'Tenant Catalog Only',
        permissions: [PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ],
      });
      const noPermMember = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: 'noperm@shop.test',
        name: 'No Perm',
        passwordHash: null,
        emailVerifiedAt: new Date(),
        roleId: tenantCatalogRole.id,
        status: 'active',
      });
      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: office.id,
        membershipId: noPermMember.id,
        roleId: noOrderRole.id,
      });

      const orderReaderRole = await authzRepo.insertCustomRole({
        tenantId: tenant.id,
        scopeType: 'office',
        officeId: office.id,
        key: 'order_reader',
        name: 'Order Reader',
        permissions: [PERMISSIONS.OFFICE_COMMERCE_ORDER_READ],
      });

      // Suspended membership
      const suspendedMember = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: 'suspended@shop.test',
        name: 'Suspended',
        passwordHash: null,
        emailVerifiedAt: new Date(),
        roleId: null,
        status: 'suspended',
      });
      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: office.id,
        membershipId: suspendedMember.id,
        roleId: orderReaderRole.id,
      });

      // Revoked office assignment
      const revokedOfficeMember = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: 'revoked@shop.test',
        name: 'Revoked',
        passwordHash: null,
        emailVerifiedAt: new Date(),
        roleId: null,
        status: 'active',
      });
      const revokedAssignment = await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: office.id,
        membershipId: revokedOfficeMember.id,
        roleId: orderReaderRole.id,
      });
      await tenancyRepo.updateOfficeAssignment({
        tenantId: tenant.id,
        officeId: office.id,
        assignmentId: revokedAssignment.id,
        status: 'revoked',
      });

      // Active office member in another office (no tenant-wide order.read)
      const otherOffice = await tenancyRepo.insertOffice({
        tenantId: tenant.id,
        name: 'Other Office',
        slug: 'other-office',
      });
      const otherMember = await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: null,
        email: 'other@shop.test',
        name: 'Other',
        passwordHash: null,
        emailVerifiedAt: new Date(),
        roleId: tenantCatalogRole.id,
        status: 'active',
      });
      await tenancyRepo.insertOfficeAssignment({
        tenantId: tenant.id,
        officeId: otherOffice.id,
        membershipId: otherMember.id,
        roleId: roles.office_owner,
      });

      const res = await postCheckout(publishableKey, variant.id, 'web-order-edge-1');
      expect(res.status).toBe(201);
      await vi.waitFor(() => {
        expect(harness.emailSpy.sent.map((m) => m.to)).toEqual(['owner@shop.test']);
      });
    });

    it('sends nothing on idempotent replay of the same Idempotency-Key', async () => {
      const { variant, publishableKey } = await seedOfficeShop();

      const first = await postCheckout(publishableKey, variant.id, 'web-replay-1');
      expect(first.status).toBe(201);
      await vi.waitFor(() => {
        expect(harness.emailSpy.sent).toHaveLength(1);
      });

      harness.emailSpy.clear();
      const replay = await postCheckout(publishableKey, variant.id, 'web-replay-1');
      expect(replay.status).toBe(201);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(harness.emailSpy.sent).toHaveLength(0);
    });

    it('sends nothing for staff-created orders', async () => {
      const { tenant, office, ownerMembership, variant } = await seedOfficeShop();
      const decision = {
        actorKind: 'user',
        actorUserId: ownerMembership.userId as never,
        actorMembershipId: ownerMembership.id,
        scope: { kind: 'office', tenantId: tenant.id, officeId: office.id },
        roleKey: 'tenant_owner',
        permissions: new Set([
          PERMISSIONS.OFFICE_CLIENT_CREATE,
          PERMISSIONS.OFFICE_COMMERCE_ORDER_CREATE,
        ]),
        tenantId: tenant.id,
        officeId: office.id,
      } as never;

      const customer = await harness.container.createCustomer.execute({
        decision,
        customer: {
          name: 'Walk-in',
          phone: '01811000000',
          email: null,
          fields: {},
        },
      });

      await harness.container.createOrder.execute({
        decision,
        idempotencyKey: 'staff-order-1',
        request: {
          customerId: customer.customer.id,
          items: [{ variantId: variant.id, quantity: 1 }],
          shippingAddress: null,
          note: null,
          discountMinor: 0,
          deliveryFeeMinor: 0,
        },
      });

      expect(harness.emailSpy.sent).toHaveLength(0);
    });
  });

  describe('error cases', () => {
    it('returns 201 without waiting on slow mail transport and logs failures', async () => {
      const { variant, publishableKey } = await seedOfficeShop();
      let rejectEmail!: (error: Error) => void;
      const sendSpy = vi.spyOn(harness.emailSpy, 'sendEmail').mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectEmail = reject;
          }),
      );
      const warnSpy = vi.spyOn(harness.container.logger, 'warn');

      const res = await postCheckout(publishableKey, variant.id, 'web-order-fail-email');
      expect(res.status).toBe(201);
      await vi.waitFor(() => {
        expect(sendSpy).toHaveBeenCalledTimes(1);
      });
      rejectEmail(new Error('Simulated SMTP outage'));
      await vi.waitFor(() => {
        expect(warnSpy).toHaveBeenCalled();
      });
      sendSpy.mockRestore();
      warnSpy.mockRestore();
    });
  });
});
