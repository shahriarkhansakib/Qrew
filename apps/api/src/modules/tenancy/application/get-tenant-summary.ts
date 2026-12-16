import type { TenantSummaryDto } from '@qrew/contracts';
import { ForbiddenError } from '../../../shared/errors.js';
import { getDayBoundsUtc } from '../../../shared/timezone.js';
import {
  type ActiveTenantMembershipRecord,
  type ActorPrincipal,
  type AuthorizationEnginePort,
  type AuthzRepositoryPort,
  type OfficeId,
  PERMISSIONS,
  type TenantId,
  type TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import type { TenancyRepositoryPort, TenantCommerceSummaryPort } from '../domain/tenancy.js';

export class GetTenantSummaryUseCase {
  constructor(
    private readonly tenancyRepo: Pick<
      TenancyRepositoryPort,
      | 'countActiveOfficesByTenant'
      | 'countActiveMembershipsByTenant'
      | 'countPendingInvitationsByTenant'
      | 'listActiveOfficeAssignmentsForMembership'
      | 'listOfficesByTenant'
    >,
    private readonly authzRepo: Pick<AuthzRepositoryPort, 'findRolesWithPermissionsByIds'>,
    private readonly authorizationEngine: Pick<AuthorizationEnginePort, 'assertCustomerPrincipal'>,
    private readonly membershipLookup: Pick<
      TenantScopeMembershipLookupPort,
      'findActiveTenantMembership' | 'findActiveTenantMembershipById'
    >,
    private readonly commerceSummary: TenantCommerceSummaryPort,
  ) {}

  async execute(input: {
    readonly actor: ActorPrincipal;
    readonly tenantId: TenantId;
    readonly now?: Date;
  }): Promise<TenantSummaryDto> {
    const membership = await this.requireActiveMembership(input.actor, input.tenantId);
    const tenantRoleIds = [membership.roleId, ...(membership.additionalRoleIds ?? [])];

    const [tenantRolesMap, activeAssignments, activeOffices] = await Promise.all([
      this.authzRepo.findRolesWithPermissionsByIds(tenantRoleIds),
      this.tenancyRepo.listActiveOfficeAssignmentsForMembership(
        input.tenantId,
        membership.membershipId,
      ),
      this.tenancyRepo.listOfficesByTenant(input.tenantId),
    ]);

    const tenantPerms = new Set(
      tenantRoleIds.flatMap((id) => tenantRolesMap.get(id)?.permissions ?? []),
    );

    const canReadOffices =
      tenantPerms.has(PERMISSIONS.OFFICE_LIST) || tenantPerms.has('office.read');
    const canReadMembers = tenantPerms.has(PERMISSIONS.TENANT_MEMBER_READ);
    const hasTenantOrderRead = tenantPerms.has(PERMISSIONS.OFFICE_COMMERCE_ORDER_READ);

    let allowedOrderOfficeIds: readonly OfficeId[];
    if (hasTenantOrderRead) {
      allowedOrderOfficeIds = activeOffices.map((office) => office.id);
    } else if (activeAssignments.length > 0) {
      const missingRoleIds = [
        ...new Set(
          activeAssignments
            .flatMap((a) => [a.roleId, ...a.additionalRoleIds])
            .filter((id) => !tenantRolesMap.has(id)),
        ),
      ];
      const officeRolesMap =
        missingRoleIds.length > 0
          ? await this.authzRepo.findRolesWithPermissionsByIds(missingRoleIds)
          : new Map<string, { readonly permissions: readonly string[] }>();

      allowedOrderOfficeIds = activeAssignments
        .filter((assignment) =>
          [assignment.roleId, ...assignment.additionalRoleIds].some((roleId) => {
            const role = tenantRolesMap.get(roleId) ?? officeRolesMap.get(roleId);
            return role?.permissions.includes(PERMISSIONS.OFFICE_COMMERCE_ORDER_READ) ?? false;
          }),
        )
        .map((assignment) => assignment.officeId);
    } else {
      allowedOrderOfficeIds = [];
    }

    const canReadOrders = hasTenantOrderRead || allowedOrderOfficeIds.length > 0;

    const now = input.now ?? new Date();
    const { timeZone, start, end } = getDayBoundsUtc(now);

    const [officeCount, memberCount, pendingInvitations, todayOrders] = await Promise.all([
      canReadOffices
        ? this.tenancyRepo.countActiveOfficesByTenant(input.tenantId)
        : Promise.resolve(undefined),
      canReadMembers
        ? this.tenancyRepo.countActiveMembershipsByTenant(input.tenantId)
        : Promise.resolve(undefined),
      canReadMembers
        ? this.tenancyRepo.countPendingInvitationsByTenant(input.tenantId, now)
        : Promise.resolve(undefined),
      canReadOrders
        ? this.commerceSummary.countTodayOrdersAcrossOffices({
            tenantId: input.tenantId,
            officeIds: allowedOrderOfficeIds,
            start,
            end,
          })
        : Promise.resolve(undefined),
    ]);

    return {
      timeZone,
      ...(officeCount !== undefined ? { officeCount } : {}),
      ...(memberCount !== undefined ? { memberCount } : {}),
      ...(pendingInvitations !== undefined ? { pendingInvitations } : {}),
      ...(todayOrders !== undefined ? { todayOrders } : {}),
    };
  }

  private async requireActiveMembership(
    actor: ActorPrincipal,
    tenantId: TenantId,
  ): Promise<ActiveTenantMembershipRecord> {
    let membership: ActiveTenantMembershipRecord | null = null;
    if (actor.kind === 'tenant_member') {
      if (actor.member.tenantId !== tenantId) {
        throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this tenant');
      }
      membership = await this.membershipLookup.findActiveTenantMembershipById(
        actor.member.membershipId,
        tenantId,
      );
    } else {
      if (!actor.identity.emailVerified) {
        throw new ForbiddenError(
          'EMAIL_NOT_VERIFIED',
          'Verified email address is required for protected operations',
        );
      }
      await this.authorizationEngine.assertCustomerPrincipal(actor.identity);
      membership = await this.membershipLookup.findActiveTenantMembership(
        actor.identity.userId,
        tenantId,
      );
    }

    if (!membership) {
      throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this tenant');
    }
    return membership;
  }
}
