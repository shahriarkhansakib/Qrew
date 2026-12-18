import { describe, expect, it, vi } from 'vitest';
import { ForbiddenError } from '../../../shared/errors.js';
import { asSessionId, asUserId } from '../../authn/index.js';
import { asOfficeId, asTenantId, PERMISSIONS } from '../../authz/index.js';
import { GetTenantSummaryUseCase } from './get-tenant-summary.js';

const TENANT_ID = asTenantId('01900000-0000-7000-8000-000000000001');
const OFFICE_A = asOfficeId('01900000-0000-7000-8000-000000000011');
const OFFICE_B = asOfficeId('01900000-0000-7000-8000-000000000012');

const UNIVERSAL_ACTOR = {
  kind: 'universal_user' as const,
  identity: {
    userId: asUserId('01900000-0000-7000-8000-000000000099'),
    sessionId: asSessionId('01900000-0000-7000-8000-000000000098'),
    email: 'owner@test.local',
    name: 'Owner',
    emailVerified: true,
    mfaEnabled: false,
  },
};

function makeUseCase(options: {
  tenantPerms?: readonly string[];
  officeAssignments?: readonly { officeId: typeof OFFICE_A; permissions: readonly string[] }[];
  membershipFound?: boolean;
}) {
  const roleMap = new Map<
    string,
    { readonly key: string; readonly permissions: readonly string[] }
  >([
    ['tenant-role', { key: 'custom_tenant', permissions: options.tenantPerms ?? [] }],
    ...(options.officeAssignments ?? []).map(
      (a, idx) =>
        [
          `office-role-${idx}`,
          { key: `custom_office_${idx}`, permissions: a.permissions },
        ] as const,
    ),
  ]);

  const tenancyRepo = {
    countActiveOfficesByTenant: vi.fn().mockResolvedValue(3),
    countActiveMembershipsByTenant: vi.fn().mockResolvedValue(7),
    countPendingInvitationsByTenant: vi.fn().mockResolvedValue(2),
    listActiveOfficeAssignmentsForMembership: vi.fn().mockResolvedValue(
      (options.officeAssignments ?? []).map((a, idx) => ({
        officeId: a.officeId,
        roleId: `office-role-${idx}`,
        additionalRoleIds: [],
      })),
    ),
    listOfficesByTenant: vi.fn().mockResolvedValue([{ id: OFFICE_A }, { id: OFFICE_B }]),
  };

  const commerceSummary = {
    countTodayOrdersAcrossOffices: vi.fn().mockResolvedValue(11),
  };

  const membership =
    options.membershipFound === false
      ? null
      : { membershipId: 'mem-1', roleId: 'tenant-role', additionalRoleIds: [] };

  const useCase = new GetTenantSummaryUseCase(
    tenancyRepo,
    { findRolesWithPermissionsByIds: vi.fn().mockResolvedValue(roleMap) },
    { assertCustomerPrincipal: vi.fn().mockResolvedValue(undefined) },
    {
      findActiveTenantMembership: vi.fn().mockResolvedValue(membership),
      findActiveTenantMembershipById: vi.fn().mockResolvedValue(membership),
    },
    commerceSummary,
  );

  return { useCase, tenancyRepo, commerceSummary };
}

describe('GetTenantSummaryUseCase', () => {
  describe('happy paths', () => {
    it('returns all summary counts when caller holds all read permissions', async () => {
      const { useCase, commerceSummary } = makeUseCase({
        tenantPerms: [
          PERMISSIONS.OFFICE_READ,
          PERMISSIONS.TENANT_MEMBER_READ,
          PERMISSIONS.OFFICE_COMMERCE_ORDER_READ,
        ],
      });

      const res = await useCase.execute({
        actor: UNIVERSAL_ACTOR,
        tenantId: TENANT_ID,
        now: new Date('2026-12-16T10:00:00Z'),
      });

      expect(res).toEqual({
        timeZone: 'Asia/Dhaka',
        officeCount: 3,
        memberCount: 7,
        pendingInvitations: 2,
        todayOrders: 11,
      });
      expect(commerceSummary.countTodayOrdersAcrossOffices).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: TENANT_ID, officeIds: [OFFICE_A, OFFICE_B] }),
      );
    });

    it('scopes todayOrders to only assigned offices holding order.read when tenant role lacks it', async () => {
      const { useCase, commerceSummary, tenancyRepo } = makeUseCase({
        tenantPerms: [],
        officeAssignments: [
          { officeId: OFFICE_A, permissions: [PERMISSIONS.OFFICE_COMMERCE_ORDER_READ] },
          { officeId: OFFICE_B, permissions: [PERMISSIONS.OFFICE_PROFILE_READ] },
        ],
      });

      const res = await useCase.execute({ actor: UNIVERSAL_ACTOR, tenantId: TENANT_ID });

      expect(res).toEqual({ timeZone: 'Asia/Dhaka', todayOrders: 11 });
      expect(tenancyRepo.countActiveOfficesByTenant).not.toHaveBeenCalled();
      expect(tenancyRepo.countActiveMembershipsByTenant).not.toHaveBeenCalled();
      expect(commerceSummary.countTodayOrdersAcrossOffices).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: TENANT_ID, officeIds: [OFFICE_A] }),
      );
    });
  });

  describe('edge cases', () => {
    it('omits unauthorized fields and skips their queries', async () => {
      const { useCase, tenancyRepo, commerceSummary } = makeUseCase({
        tenantPerms: [PERMISSIONS.OFFICE_READ],
      });

      const res = await useCase.execute({ actor: UNIVERSAL_ACTOR, tenantId: TENANT_ID });

      expect(res).toEqual({ timeZone: 'Asia/Dhaka', officeCount: 3 });
      expect('memberCount' in res).toBe(false);
      expect('pendingInvitations' in res).toBe(false);
      expect('todayOrders' in res).toBe(false);
      expect(tenancyRepo.countActiveMembershipsByTenant).not.toHaveBeenCalled();
      expect(tenancyRepo.countPendingInvitationsByTenant).not.toHaveBeenCalled();
      expect(commerceSummary.countTodayOrdersAcrossOffices).not.toHaveBeenCalled();
    });
  });

  describe('error cases', () => {
    it('rejects non-members with ForbiddenError', async () => {
      const { useCase } = makeUseCase({ membershipFound: false });
      await expect(
        useCase.execute({ actor: UNIVERSAL_ACTOR, tenantId: TENANT_ID }),
      ).rejects.toThrow(ForbiddenError);
    });
  });
});
