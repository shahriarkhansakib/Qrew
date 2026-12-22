import type { TenantSummaryDto } from '@qrew/contracts';
import { ForbiddenError } from '../../../shared/errors.js';
import { getDayBoundsUtc } from '../../../shared/timezone.js';
import {
  type ActiveTenantMembershipRecord,
  type ActorPrincipal,
  type AuthorizationEnginePort,
  type AuthzRepositoryPort,
  PERMISSIONS,
  type TenantId,
  type TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import type { TenancyRepositoryPort } from '../domain/tenancy.js';

export class GetTenantSummaryUseCase {
  constructor(
    private readonly tenancyRepo: Pick<
      TenancyRepositoryPort,
      | 'countActiveOfficesByTenant'
      | 'countActiveMembershipsByTenant'
      | 'countPendingInvitationsByTenant'
    >,
    private readonly authzRepo: Pick<AuthzRepositoryPort, 'findRolesWithPermissionsByIds'>,
    private readonly authorizationEngine: Pick<AuthorizationEnginePort, 'assertCustomerPrincipal'>,
    private readonly membershipLookup: Pick<
      TenantScopeMembershipLookupPort,
      'findActiveTenantMembership' | 'findActiveTenantMembershipById'
    >,
  ) {}

  async execute(input: {
    readonly actor: ActorPrincipal;
    readonly tenantId: TenantId;
    readonly now?: Date;
  }): Promise<TenantSummaryDto> {
    const membership = await this.requireActiveMembership(input.actor, input.tenantId);
    const tenantRoleIds = [
      ...(membership.roleId ? [membership.roleId] : []),
      ...(membership.additionalRoleIds ?? []),
    ];

    const tenantRolesMap =
      tenantRoleIds.length > 0
        ? await this.authzRepo.findRolesWithPermissionsByIds(tenantRoleIds)
        : new Map<string, { readonly permissions: readonly string[] }>();

    const tenantPerms = new Set(
      tenantRoleIds.flatMap((id) => tenantRolesMap.get(id)?.permissions ?? []),
    );

    const canReadOffices = tenantPerms.has(PERMISSIONS.OFFICE_READ);
    const canReadMembers = tenantPerms.has(PERMISSIONS.TENANT_MEMBER_READ);

    const now = input.now ?? new Date();
    const { timeZone } = getDayBoundsUtc(now);

    const [officeCount, memberCount, pendingInvitations] = await Promise.all([
      canReadOffices
        ? this.tenancyRepo.countActiveOfficesByTenant(input.tenantId)
        : Promise.resolve(undefined),
      canReadMembers
        ? this.tenancyRepo.countActiveMembershipsByTenant(input.tenantId)
        : Promise.resolve(undefined),
      canReadMembers
        ? this.tenancyRepo.countPendingInvitationsByTenant(input.tenantId, now)
        : Promise.resolve(undefined),
    ]);

    return {
      timeZone,
      ...(officeCount !== undefined ? { officeCount } : {}),
      ...(memberCount !== undefined ? { memberCount } : {}),
      ...(pendingInvitations !== undefined ? { pendingInvitations } : {}),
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
