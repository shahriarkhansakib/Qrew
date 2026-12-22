import { NotFoundError } from '../../../shared/errors.js';
import type {
  AuthorizationDecision,
  AuthzRepositoryPort,
  OfficeId,
  TenantId,
} from '../../authz/index.js';
import type { TenancyRepositoryPort } from '../domain/tenancy.js';
import { type OfficeAssignmentSummary, resolveAttachedRoleRecords } from './list-tenant-members.js';

export class ListOfficeMembersUseCase {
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
  ): Promise<readonly OfficeAssignmentSummary[]> {
    const { tenantId, officeId } = decision.scope;
    const office = await this.tenancyRepo.findOfficeById(tenantId, officeId);
    if (!office) {
      throw new NotFoundError('OFFICE_NOT_FOUND', 'Office not found in this tenant');
    }

    const [assignments, memberships, roles] = await Promise.all([
      this.tenancyRepo.listOfficeAssignmentsByOffice(tenantId, officeId),
      this.tenancyRepo.listMembershipsByTenant(tenantId),
      this.authzRepo.listRolesForTenant(tenantId, officeId),
    ]);

    const assignmentCustomMap = await this.tenancyRepo.listAdditionalRolesForOfficeAssignments(
      tenantId,
      assignments.map((a) => a.id),
    );

    const membershipsById = new Map(memberships.map((m) => [m.id, m]));
    const rolesById = new Map(roles.map((r) => [r.id, r]));

    return assignments.flatMap((assignment) => {
      const membership = membershipsById.get(assignment.membershipId);
      if (!membership) return [];
      const role = assignment.roleId ? rolesById.get(assignment.roleId) : undefined;
      return [
        {
          id: assignment.id,
          tenantId: assignment.tenantId,
          officeId: assignment.officeId,
          officeName: office.name,
          officeSlug: office.slug,
          membershipId: assignment.membershipId,
          userId: membership.userId,
          userName: membership.name,
          userEmail: membership.email,
          roleId: assignment.roleId,
          roleKey: assignment.roleId ? (role?.key ?? 'unknown') : null,
          roleName: assignment.roleId ? (role?.name ?? 'Unknown role') : null,
          customRoles: resolveAttachedRoleRecords(
            assignmentCustomMap.get(assignment.id) ?? [],
            rolesById,
          ),
          status: assignment.status,
          createdAt: assignment.createdAt,
        },
      ];
    });
  }
}
