import type { UserId } from '../../authn/index.js';
import type {
  AuthorizationDecision,
  AuthzRepositoryPort,
  OfficeId,
  RoleWithPermissionsRecord,
  TenantId,
} from '../../authz/index.js';
import type { AttachedRoleRecord, TenancyRepositoryPort } from '../domain/tenancy.js';

export interface OfficeAssignmentSummary {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
  readonly officeName: string;
  readonly officeSlug: string;
  readonly membershipId: string;
  readonly userId: UserId | null;
  readonly userName: string;
  readonly userEmail: string;
  readonly roleId: string | null;
  readonly roleKey: string | null;
  readonly roleName: string | null;
  readonly customRoles: readonly AttachedRoleRecord[];
  readonly status: 'active' | 'revoked';
  readonly createdAt: Date;
}

export interface TenantMemberSummary {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly userId: UserId | null;
  readonly accountType: 'universal' | 'tenant_local';
  readonly email: string;
  readonly name: string;
  readonly roleId: string | null;
  readonly roleKey: string | null;
  readonly roleName: string | null;
  readonly customRoles: readonly AttachedRoleRecord[];
  readonly status: 'active' | 'suspended' | 'revoked';
  readonly officeAssignments: readonly OfficeAssignmentSummary[];
  readonly createdAt: Date;
}

export function resolveAttachedRoleRecords(
  roleIds: readonly string[],
  rolesById: ReadonlyMap<string, RoleWithPermissionsRecord>,
): readonly AttachedRoleRecord[] {
  return roleIds
    .map((id) => rolesById.get(id))
    .filter((r): r is RoleWithPermissionsRecord => Boolean(r))
    .map((r) => ({
      id: r.id,
      key: r.key,
      name: r.name,
      scopeType: r.scopeType === 'office' ? 'office' : 'tenant',
      officeId: r.officeId,
    }));
}

export class ListTenantMembersUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
  ) {}

  async execute(
    decision: AuthorizationDecision<{ readonly kind: 'tenant'; readonly tenantId: TenantId }>,
  ): Promise<readonly TenantMemberSummary[]> {
    const tenantId = decision.scope.tenantId;
    const [memberships, assignments, offices, roles] = await Promise.all([
      this.tenancyRepo.listMembershipsByTenant(tenantId),
      this.tenancyRepo.listOfficeAssignmentsByTenant(tenantId),
      this.tenancyRepo.listOfficesByTenant(tenantId),
      this.authzRepo.listRolesForTenant(tenantId),
    ]);

    const [memberCustomMap, assignmentCustomMap] = await Promise.all([
      this.tenancyRepo.listAdditionalRolesForMemberships(
        tenantId,
        memberships.map((m) => m.id),
      ),
      this.tenancyRepo.listAdditionalRolesForOfficeAssignments(
        tenantId,
        assignments.map((a) => a.id),
      ),
    ]);

    const rolesById = new Map(roles.map((r) => [r.id, r]));
    const officesById = new Map(offices.map((o) => [o.id, o]));
    const membershipsById = new Map(memberships.map((m) => [m.id, m]));

    const assignmentsByMembership = new Map<string, OfficeAssignmentSummary[]>();
    for (const assignment of assignments) {
      const member = membershipsById.get(assignment.membershipId);
      const office = officesById.get(assignment.officeId);
      const role = assignment.roleId ? rolesById.get(assignment.roleId) : undefined;
      if (!member || !office) continue;

      const summary: OfficeAssignmentSummary = {
        id: assignment.id,
        tenantId: assignment.tenantId,
        officeId: assignment.officeId,
        officeName: office.name,
        officeSlug: office.slug,
        membershipId: assignment.membershipId,
        userId: member.userId,
        userName: member.name,
        userEmail: member.email,
        roleId: assignment.roleId,
        roleKey: assignment.roleId ? (role?.key ?? 'unknown') : null,
        roleName: assignment.roleId ? (role?.name ?? 'Unknown role') : null,
        customRoles: resolveAttachedRoleRecords(
          assignmentCustomMap.get(assignment.id) ?? [],
          rolesById,
        ),
        status: assignment.status,
        createdAt: assignment.createdAt,
      };

      const existing = assignmentsByMembership.get(assignment.membershipId);
      if (existing) {
        existing.push(summary);
      } else {
        assignmentsByMembership.set(assignment.membershipId, [summary]);
      }
    }

    return memberships.map((member) => {
      const role = member.roleId ? rolesById.get(member.roleId) : undefined;
      return {
        id: member.id,
        tenantId: member.tenantId,
        userId: member.userId,
        accountType: member.userId ? 'universal' : 'tenant_local',
        email: member.email,
        name: member.name,
        roleId: member.roleId,
        roleKey: member.roleId ? (role?.key ?? 'unknown') : null,
        roleName: member.roleId ? (role?.name ?? 'Unknown role') : null,
        customRoles: resolveAttachedRoleRecords(memberCustomMap.get(member.id) ?? [], rolesById),
        status: member.status,
        officeAssignments: assignmentsByMembership.get(member.id) ?? [],
        createdAt: member.createdAt,
      };
    });
  }
}
