import { ACTIVE_OFFICE_MODULE_KEYS } from '@qrew/contracts';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { customers, orders, products } from '../../src/modules/commerce/infrastructure/schema.js';
import {
  officeModuleGrants,
  officeModules,
  offices,
  tenantModuleGrants,
  tenants,
} from '../../src/modules/tenancy/infrastructure/schema.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

function postgresErrorCode(error: unknown): unknown {
  const { code, cause } = (error ?? {}) as { code?: unknown; cause?: { code?: unknown } };
  return code ?? cause?.code;
}

describe('Module grants schema, composite foreign keys and cascade', () => {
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

  async function createTenantAndOffice(slug: string) {
    const [tenant] = await harness.container.db
      .insert(tenants)
      .values({ name: `Tenant ${slug}`, slug })
      .returning();
    const [office] = await harness.container.db
      .insert(offices)
      .values({ tenantId: tenant!.id, name: `Office ${slug}`, slug: `office-${slug}` })
      .returning();
    return { tenant: tenant!, office: office! };
  }

  describe('happy paths', () => {
    it('defaults tenants.allow_module_toggle to false and stores nested module grants', async () => {
      const { tenant, office } = await createTenantAndOffice('acme');
      expect(tenant.allowModuleToggle).toBe(false);

      for (const moduleKey of ACTIVE_OFFICE_MODULE_KEYS) {
        await harness.container.db
          .insert(tenantModuleGrants)
          .values({ tenantId: tenant.id, moduleKey });
        await harness.container.db
          .insert(officeModuleGrants)
          .values({ tenantId: tenant.id, officeId: office.id, moduleKey });
        await harness.container.db
          .insert(officeModules)
          .values({ tenantId: tenant.id, officeId: office.id, moduleKey });
      }

      const listed = await harness.container.officeModuleRepo.listModules({
        tenantId: asTenantId(tenant.id),
        officeId: asOfficeId(office.id),
      });
      expect(listed.map((row) => row.moduleKey)).toEqual([...ACTIVE_OFFICE_MODULE_KEYS].sort());
    });
  });

  describe('edge cases', () => {
    it('cascades tenant_module_grants deletion to office_module_grants and office_modules while preserving domain rows', async () => {
      const { tenant, office } = await createTenantAndOffice('cascade');
      const [product] = await harness.container.db
        .insert(products)
        .values({ tenantId: tenant.id, officeId: office.id, name: 'Shirt' })
        .returning();
      const [customer] = await harness.container.db
        .insert(customers)
        .values({ tenantId: tenant.id, officeId: office.id, name: 'Amina' })
        .returning();
      const [order] = await harness.container.db
        .insert(orders)
        .values({
          tenantId: tenant.id,
          officeId: office.id,
          number: 1,
          customerId: customer!.id,
          customerName: customer!.name,
          subtotalMinor: 1000,
          discountMinor: 0,
          deliveryFeeMinor: 0,
          totalMinor: 1000,
          currency: 'BDT',
        })
        .returning();

      for (const moduleKey of ['products', 'customers', 'orders'] as const) {
        await harness.container.db
          .insert(tenantModuleGrants)
          .values({ tenantId: tenant.id, moduleKey });
        await harness.container.db
          .insert(officeModuleGrants)
          .values({ tenantId: tenant.id, officeId: office.id, moduleKey });
        await harness.container.db
          .insert(officeModules)
          .values({ tenantId: tenant.id, officeId: office.id, moduleKey });
      }

      await harness.container.db
        .delete(tenantModuleGrants)
        .where(
          and(
            eq(tenantModuleGrants.tenantId, tenant.id),
            eq(tenantModuleGrants.moduleKey, 'orders'),
          ),
        );

      expect(
        await harness.container.db
          .select()
          .from(officeModuleGrants)
          .where(eq(officeModuleGrants.officeId, office.id)),
      ).toHaveLength(2);
      expect(
        await harness.container.db
          .select()
          .from(officeModules)
          .where(eq(officeModules.officeId, office.id)),
      ).toHaveLength(2);
      expect(
        await harness.container.db
          .select({ id: products.id })
          .from(products)
          .where(eq(products.id, product!.id)),
      ).toHaveLength(1);
      expect(
        await harness.container.db
          .select({ id: customers.id })
          .from(customers)
          .where(eq(customers.id, customer!.id)),
      ).toHaveLength(1);
      expect(
        await harness.container.db
          .select({ id: orders.id })
          .from(orders)
          .where(eq(orders.id, order!.id)),
      ).toHaveLength(1);
    });
  });

  describe('error cases', () => {
    it('rejects office_module_grants without a matching tenant_module_grants row', async () => {
      const { tenant, office } = await createTenantAndOffice('no-tenant-grant');

      let caught: unknown;
      try {
        await harness.container.db
          .insert(officeModuleGrants)
          .values({ tenantId: tenant.id, officeId: office.id, moduleKey: 'products' });
      } catch (error) {
        caught = error;
      }
      expect(postgresErrorCode(caught)).toBe('23503');
    });

    it('rejects office_modules without a matching office_module_grants row', async () => {
      const { tenant, office } = await createTenantAndOffice('no-office-grant');
      await harness.container.db
        .insert(tenantModuleGrants)
        .values({ tenantId: tenant.id, moduleKey: 'products' });

      let caught: unknown;
      try {
        await harness.container.db
          .insert(officeModules)
          .values({ tenantId: tenant.id, officeId: office.id, moduleKey: 'products' });
      } catch (error) {
        caught = error;
      }
      expect(postgresErrorCode(caught)).toBe('23503');
    });

    it('rejects cross-tenant office_module_grants even when the other tenant holds the grant', async () => {
      const a = await createTenantAndOffice('tenant-a');
      const b = await createTenantAndOffice('tenant-b');
      await harness.container.db
        .insert(tenantModuleGrants)
        .values({ tenantId: a.tenant.id, moduleKey: 'products' });

      let caught: unknown;
      try {
        await harness.container.db
          .insert(officeModuleGrants)
          .values({ tenantId: a.tenant.id, officeId: b.office.id, moduleKey: 'products' });
      } catch (error) {
        caught = error;
      }
      expect(postgresErrorCode(caught)).toBe('23503');
    });
  });
});
