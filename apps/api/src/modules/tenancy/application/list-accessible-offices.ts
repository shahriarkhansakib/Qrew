import { ForbiddenError } from '../../../shared/errors.js';
import {
  type ActorPrincipal,
  type AuthorizationEnginePort,
  type AuthzRepositoryPort,
  PERMISSIONS,
  type TenantId,
  type TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import type { OfficeWithRole, TenancyRepositoryPort } from '../domain/tenancy.js';
import { buildOfficeWithRole } from './office-access.js';

/**
 * Lists all active offices in a tenant that the caller is authorized to enter,
 * combining tenant-wide office visibility (`office.read`/`office.profile.read`) with
 * explicit active office assignments (`office_assignments`).
 */
export class ListAccessibleOfficesUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly authorizationEngine: AuthorizationEnginePort,
    private readonly membershipLookup: TenantScopeMembershipLookupPort,
  ) {}

  async execute(input: {
    readonly actor: ActorPrincipal;
    readonly tenantId: TenantId;
  }): Promise<readonly OfficeWithRole[]> {
    let membership = null;
    if (input.actor.kind === 'tenant_member') {
      if (input.actor.member.tenantId !== input.tenantId) {
        throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this tenant');
      }
      membership = await this.membershipLookup.findActiveTenantMembershipById(
        input.actor.member.membershipId,
        input.tenantId,
      );
    } else {
      if (!input.actor.identity.emailVerified) {
        throw new ForbiddenError(
          'EMAIL_NOT_VERIFIED',
          'Verified email address is required for protected operations',
        );
      }

      await this.authorizationEngine.assertCustomerPrincipal(input.actor.identity);

      membership = await this.membershipLookup.findActiveTenantMembership(
        input.actor.identity.userId,
        input.tenantId,
      );
    }

    if (!membership) {
      throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this tenant');
    }

    const [tenant, offices, assignments, roles] = await Promise.all([
      this.tenancyRepo.findTenantById(input.tenantId),
      this.tenancyRepo.listOfficesByTenant(input.tenantId),
      this.tenancyRepo.listOfficeAssignmentsByTenant(input.tenantId),
      this.authzRepo.listRolesForTenant(input.tenantId),
    ]);

    const rolesById = new Map(roles.map((r) => [r.id, r]));
    const tenantRole = rolesById.get(membership.roleId);
    if (tenant?.status !== 'active' || !tenantRole) {
      throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this tenant');
    }

    const activeAssignments = assignments.filter(
      (a) => a.membershipId === membership.membershipId && a.status === 'active',
    );
    const activeAssignmentsByOfficeId = new Map(activeAssignments.map((a) => [a.officeId, a]));

    const [tenantAdditionalMap, officeAdditionalMap] = await Promise.all([
      this.tenancyRepo.listAdditionalRolesForMemberships(input.tenantId, [membership.membershipId]),
      this.tenancyRepo.listAdditionalRolesForOfficeAssignments(
        input.tenantId,
        activeAssignments.map((a) => a.id),
      ),
    ]);

    const tenantAdditionalRoles = (tenantAdditionalMap.get(membership.membershipId) ?? [])
      .map((id) => rolesById.get(id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));

    const combinedTenantPermissions = new Set([
      ...tenantRole.permissions,
      ...tenantAdditionalRoles.flatMap((r) => r.permissions),
    ]);

    const hasTenantOfficeVisibility =
      combinedTenantPermissions.has(PERMISSIONS.OFFICE_READ) ||
      combinedTenantPermissions.has(PERMISSIONS.OFFICE_PROFILE_READ);

    const accessible: OfficeWithRole[] = [];
    for (const office of offices) {
      const assignment = activeAssignmentsByOfficeId.get(office.id) ?? null;
      const officeRole = assignment ? (rolesById.get(assignment.roleId) ?? null) : null;
      const officeAdditionalRoles = assignment
        ? (officeAdditionalMap.get(assignment.id) ?? [])
            .map((id) => rolesById.get(id))
            .filter((r): r is NonNullable<typeof r> => Boolean(r))
        : [];
      const hasOfficeRead =
        officeRole?.permissions.includes(PERMISSIONS.OFFICE_PROFILE_READ) ||
        officeAdditionalRoles.some((r) => r.permissions.includes(PERMISSIONS.OFFICE_PROFILE_READ));

      if (!hasTenantOfficeVisibility && !hasOfficeRead) {
        continue;
      }

      accessible.push(
        buildOfficeWithRole({
          tenant,
          office,
          tenantRole,
          tenantAdditionalRoles,
          assignment,
          officeRole,
          officeAdditionalRoles,
        }),
      );
    }

    return accessible;
  }
}
