import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type {
  AuthorizationDecision,
  AuthzRepositoryPort,
  OfficeId,
  TenantId,
} from '../../authz/index.js';
import type { TenancyRepositoryPort } from '../domain/tenancy.js';
import type { OfficeAssignmentSummary } from './list-tenant-members.js';
import { assertMembershipActive } from './office-ownership.js';
import { assertNotBuiltInOwnerRole, resolveEligibleOfficeRole } from './role-validation.js';

/**
 * The tenant side adds any active person of the tenant, the actor included, to an office with one
 * of its roles. There is no delegation check: tenant roles hold no office keys (ADR-0011).
 */
export class AddTenantMemberToOfficeUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    readonly officeId: OfficeId;
    readonly membershipId: string;
    readonly roleId: string;
  }): Promise<OfficeAssignmentSummary> {
    const { decision, officeId } = input;
    const tenantId = decision.scope.tenantId;

    return this.unitOfWork.execute(async (tx) => {
      await this.tenancyRepo.lockTenantForUpdate(tenantId, tx);
      const office = await this.tenancyRepo.findOfficeById(tenantId, officeId, tx);
      if (office?.status !== 'active') {
        throw new NotFoundError('OFFICE_NOT_FOUND', 'Active office not found in this tenant');
      }
      const role = await resolveEligibleOfficeRole({
        authzRepo: this.authzRepo,
        tenantId,
        officeId,
        roleId: input.roleId,
        tx,
      });
      assertNotBuiltInOwnerRole(role);
      const membership = await this.tenancyRepo.findMembershipById(
        tenantId,
        input.membershipId,
        tx,
      );
      assertMembershipActive(membership);

      // Adding never changes someone already in the office, so it cannot touch the owner.
      const previous = await this.tenancyRepo.findOfficeAssignmentByOfficeAndMembership(
        tenantId,
        officeId,
        membership.id,
        tx,
      );
      if (previous?.status === 'active') {
        throw new ConflictError(
          'OFFICE_MEMBER_ALREADY_EXISTS',
          'This person is already a member of the office',
        );
      }
      let removedCustomRoleIds: readonly string[] = [];
      if (previous) {
        // A re-added person gets the chosen role only, not what they held before.
        const attached = await this.tenancyRepo.listAdditionalRolesForOfficeAssignments(
          tenantId,
          [previous.id],
          tx,
        );
        removedCustomRoleIds = attached.get(previous.id) ?? [];
        for (const roleId of removedCustomRoleIds) {
          await this.tenancyRepo.detachOfficeAssignmentCustomRole(
            { tenantId, officeId, assignmentId: previous.id, roleId },
            tx,
          );
        }
      }

      const created = await this.tenancyRepo.insertOfficeAssignment(
        { tenantId, officeId, membershipId: membership.id, roleId: role.id },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId,
          officeId,
          scopeType: 'office',
          action: 'office_assignment.added_by_tenant',
          targetType: 'office_assignment',
          targetId: created.id,
          metadata: {
            actorKind: decision.actorKind,
            actorMembershipId: decision.actorMembershipId,
            actorEmail: decision.actorEmail,
            actorName: decision.actorName,
            membershipId: membership.id,
            targetUserId: membership.userId,
            targetEmail: membership.email,
            roleId: role.id,
            roleKey: role.key,
            removedCustomRoleIds,
          },
        },
        tx,
      );

      return {
        id: created.id,
        tenantId,
        officeId,
        officeName: office.name,
        officeSlug: office.slug,
        membershipId: membership.id,
        userId: membership.userId,
        userName: membership.name,
        userEmail: membership.email,
        roleId: role.id,
        roleKey: role.key,
        roleName: role.name,
        customRoles: [],
        status: created.status,
        createdAt: created.createdAt,
      };
    });
  }
}
