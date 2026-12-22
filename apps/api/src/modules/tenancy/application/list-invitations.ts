import type { AuthorizationDecision, AuthzRepositoryPort, TenantId } from '../../authz/index.js';
import type { TenancyRepositoryPort } from '../domain/tenancy.js';
import type { InvitationSummary } from './create-invitation.js';

export class ListInvitationsUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
  ) {}

  async execute(
    decision: AuthorizationDecision<{ readonly kind: 'tenant'; readonly tenantId: TenantId }>,
  ): Promise<readonly InvitationSummary[]> {
    const tenantId = decision.scope.tenantId;
    const [invitations, roles, offices] = await Promise.all([
      this.tenancyRepo.listInvitationsByTenant(tenantId),
      this.authzRepo.listRolesForTenant(tenantId),
      this.tenancyRepo.listOfficesByTenant(tenantId),
    ]);

    const rolesById = new Map(roles.map((r) => [r.id, r]));
    const officesById = new Map(offices.map((o) => [o.id, o]));
    const now = Date.now();

    return invitations.map((inv) => {
      const role = inv.roleId ? rolesById.get(inv.roleId) : undefined;
      const office = inv.officeId ? officesById.get(inv.officeId) : undefined;
      const officeRole = inv.officeRoleId ? rolesById.get(inv.officeRoleId) : undefined;
      const computedStatus =
        inv.status === 'pending' && inv.expiresAt.getTime() <= now ? 'expired' : inv.status;

      return {
        id: inv.id,
        tenantId: inv.tenantId,
        email: inv.email,
        roleId: inv.roleId,
        roleKey: role?.key ?? null,
        roleName: role?.name ?? null,
        officeId: inv.officeId,
        officeName: office?.name ?? null,
        officeRoleId: inv.officeRoleId,
        officeRoleKey: officeRole?.key ?? null,
        status: computedStatus,
        expiresAt: inv.expiresAt,
        acceptedAt: inv.acceptedAt,
        revokedAt: inv.revokedAt,
        createdAt: inv.createdAt,
      };
    });
  }
}
