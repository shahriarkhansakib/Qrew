import type {
  AuthorizationDecision,
  AuthzRepositoryPort,
  OfficeId,
  TenantId,
} from '../../authz/index.js';
import type { TenancyRepositoryPort } from '../domain/tenancy.js';
import type { InvitationSummary } from './create-invitation.js';

export class ListOfficeInvitationsUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
  ) {}

  async execute(
    decision: AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>,
  ): Promise<readonly InvitationSummary[]> {
    const { tenantId, officeId } = decision.scope;
    const [invitations, roles, office] = await Promise.all([
      this.tenancyRepo.listInvitationsByOffice(tenantId, officeId),
      this.authzRepo.listRolesForTenant(tenantId),
      this.tenancyRepo.findOfficeById(tenantId, officeId),
    ]);

    const rolesById = new Map(roles.map((r) => [r.id, r]));
    const now = Date.now();

    return invitations.map((inv) => {
      const role = inv.roleId ? rolesById.get(inv.roleId) : undefined;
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
