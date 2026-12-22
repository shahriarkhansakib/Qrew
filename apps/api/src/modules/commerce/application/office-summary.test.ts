import { describe, expect, it, vi } from 'vitest';
import { ForbiddenError } from '../../../shared/errors.js';
import { asSessionId, asUserId } from '../../authn/index.js';
import { asOfficeId, asTenantId, PERMISSIONS } from '../../authz/index.js';
import { GetOfficeSummaryUseCase } from './office-summary.js';

const TENANT_ID = asTenantId('01900000-0000-7000-8000-000000000001');
const OFFICE_ID = asOfficeId('01900000-0000-7000-8000-000000000011');

const UNIVERSAL_ACTOR = {
  kind: 'universal_user' as const,
  identity: {
    userId: asUserId('01900000-0000-7000-8000-000000000099'),
    sessionId: asSessionId('01900000-0000-7000-8000-000000000098'),
    email: 'staff@test.local',
    name: 'Staff',
    emailVerified: true,
    mfaEnabled: false,
  },
};

function makeUseCase(options: {
  perms?: readonly string[];
  accessFound?: boolean;
  disabled?: readonly string[];
}) {
  const summaryRepo = {
    getOfficeOrderSummary: vi.fn().mockResolvedValue({
      todayOrdersByStatus: { pending: 2, confirmed: 1, shipped: 0, delivered: 3, cancelled: 1 },
      pendingOrders: 5,
      todayOrdersBySource: { web: 4, admin: 3 },
    }),
    countLowStockVariants: vi.fn().mockResolvedValue(4),
  };

  const access =
    options.accessFound === false
      ? null
      : {
          membershipId: 'mem-1',
          tenantRoleId: 'tenant-role',
          tenantAdditionalRoleIds: [],
          officeRoleId: 'office-role',
          officeAdditionalRoleIds: [],
        };

  const roleMap = new Map([
    ['tenant-role', { key: 't', permissions: [] }],
    ['office-role', { key: 'o', permissions: options.perms ?? [] }],
  ]);

  const useCase = new GetOfficeSummaryUseCase(
    summaryRepo,
    { findRolesWithPermissionsByIds: vi.fn().mockResolvedValue(roleMap) },
    {
      assertCustomerPrincipal: vi.fn().mockResolvedValue(undefined),
      isModuleUsable: vi.fn(async (_office, moduleKey) => !options.disabled?.includes(moduleKey)),
    },
    {
      findActiveOfficeAccess: vi.fn().mockResolvedValue(access),
      findActiveOfficeAccessByMembership: vi.fn().mockResolvedValue(access),
    },
  );

  return { useCase, summaryRepo };
}

describe('GetOfficeSummaryUseCase', () => {
  describe('happy paths', () => {
    it('returns order and stock metrics when caller holds both permissions', async () => {
      const { useCase } = makeUseCase({
        perms: [PERMISSIONS.OFFICE_COMMERCE_ORDER_READ, PERMISSIONS.OFFICE_COMMERCE_STOCK_READ],
      });

      const res = await useCase.execute({
        actor: UNIVERSAL_ACTOR,
        tenantId: TENANT_ID,
        officeId: OFFICE_ID,
      });

      expect(res).toEqual({
        timeZone: 'Asia/Dhaka',
        todayOrdersByStatus: { pending: 2, confirmed: 1, shipped: 0, delivered: 3, cancelled: 1 },
        pendingOrders: 5,
        todayOrdersBySource: { web: 4, admin: 3 },
        lowStockVariantCount: 4,
      });
    });
  });

  describe('edge cases', () => {
    it('leaves out the counts of a module the office cannot use', async () => {
      const { useCase, summaryRepo } = makeUseCase({
        perms: [PERMISSIONS.OFFICE_COMMERCE_ORDER_READ, PERMISSIONS.OFFICE_COMMERCE_STOCK_READ],
        disabled: ['inventory'],
      });

      const res = await useCase.execute({
        actor: UNIVERSAL_ACTOR,
        tenantId: TENANT_ID,
        officeId: OFFICE_ID,
      });

      expect(res.pendingOrders).toBe(5);
      expect(res).not.toHaveProperty('lowStockVariantCount');
      expect(summaryRepo.countLowStockVariants).not.toHaveBeenCalled();
    });

    it('omits stock count when caller lacks stock.read and skips its query', async () => {
      const { useCase, summaryRepo } = makeUseCase({
        perms: [PERMISSIONS.OFFICE_COMMERCE_ORDER_READ],
      });

      const res = await useCase.execute({
        actor: UNIVERSAL_ACTOR,
        tenantId: TENANT_ID,
        officeId: OFFICE_ID,
      });

      expect(res).toEqual({
        timeZone: 'Asia/Dhaka',
        todayOrdersByStatus: { pending: 2, confirmed: 1, shipped: 0, delivered: 3, cancelled: 1 },
        pendingOrders: 5,
        todayOrdersBySource: { web: 4, admin: 3 },
      });
      expect('lowStockVariantCount' in res).toBe(false);
      expect(summaryRepo.countLowStockVariants).not.toHaveBeenCalled();
    });

    it('omits order fields when caller holds only stock.read', async () => {
      const { useCase, summaryRepo } = makeUseCase({
        perms: [PERMISSIONS.OFFICE_COMMERCE_STOCK_READ],
      });

      const res = await useCase.execute({
        actor: UNIVERSAL_ACTOR,
        tenantId: TENANT_ID,
        officeId: OFFICE_ID,
      });

      expect(res).toEqual({ timeZone: 'Asia/Dhaka', lowStockVariantCount: 4 });
      expect('pendingOrders' in res).toBe(false);
      expect(summaryRepo.getOfficeOrderSummary).not.toHaveBeenCalled();
    });
  });

  describe('error cases', () => {
    it('rejects when caller lacks active office access', async () => {
      const { useCase } = makeUseCase({ accessFound: false });
      await expect(
        useCase.execute({ actor: UNIVERSAL_ACTOR, tenantId: TENANT_ID, officeId: OFFICE_ID }),
      ).rejects.toThrow(ForbiddenError);
    });

    it('rejects when caller has no office read permissions at all', async () => {
      const { useCase } = makeUseCase({ perms: [] });
      await expect(
        useCase.execute({ actor: UNIVERSAL_ACTOR, tenantId: TENANT_ID, officeId: OFFICE_ID }),
      ).rejects.toThrow(ForbiddenError);
    });
  });
});
