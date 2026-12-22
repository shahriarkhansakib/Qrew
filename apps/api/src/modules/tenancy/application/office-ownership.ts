import type { AuditLogPort } from '../../../shared/audit.js';
import { ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { AuthorizationDecision, AuthzRepositoryPort, OfficeId } from '../../authz/index.js';
import type {
  OfficeOwnerRecord,
  TenancyRepositoryPort,
  TenantMembershipRecord,
} from '../domain/tenancy.js';

export interface OfficeOwnershipResult {
  readonly officeId: OfficeId;
  readonly owner: {
    readonly membershipId: string;
    readonly name: string;
    readonly email: string;
  };
  /** `null` when the office had no owner before. */
  readonly previousOwnerMembershipId: string | null;
}

export function assertMembershipActive(
  membership: TenantMembershipRecord | null,
): asserts membership is TenantMembershipRecord {
  if (!membership) {
    throw new NotFoundError('MEMBERSHIP_NOT_FOUND', 'Tenant membership not found');
  }
  if (membership.status !== 'active') {
    throw new ForbiddenError('TENANT_MEMBERSHIP_INACTIVE', 'This tenant member is not active');
  }
}

/**
 * Makes `target` the only owner of the office. The previous owner stays an office member without
 * a role. The caller holds the tenant row lock and has checked both `target` and the actor.
 */
export async function moveOfficeOwnership(input: {
  readonly tenancyRepo: TenancyRepositoryPort;
  readonly authzRepo: AuthzRepositoryPort;
  readonly auditLog: AuditLogPort;
  readonly decision: AuthorizationDecision;
  readonly officeId: OfficeId;
  readonly current: OfficeOwnerRecord | null;
  readonly target: TenantMembershipRecord;
  readonly tx: TransactionContext;
}): Promise<OfficeOwnershipResult> {
  const { tenancyRepo, authzRepo, auditLog, decision, officeId, current, target, tx } = input;
  const tenantId = target.tenantId;
  const owner = { membershipId: target.id, name: target.name, email: target.email };

  if (current?.membershipId === target.id) {
    return { officeId, owner, previousOwnerMembershipId: current.membershipId };
  }

  const systemRoles = await authzRepo.ensureSystemRolesSeeded(tx);
  let removedCustomRoleIds: readonly string[] = [];

  if (current) {
    const assignmentId = current.assignmentId;
    await tenancyRepo.updateOfficeAssignment(
      { tenantId, officeId, assignmentId, roleId: null },
      tx,
    );
    const attached = await tenancyRepo.listAdditionalRolesForOfficeAssignments(
      tenantId,
      [assignmentId],
      tx,
    );
    removedCustomRoleIds = attached.get(assignmentId) ?? [];
    for (const roleId of removedCustomRoleIds) {
      await tenancyRepo.detachOfficeAssignmentCustomRole(
        { tenantId, officeId, assignmentId, roleId },
        tx,
      );
    }
  }

  const assignment = await tenancyRepo.insertOfficeAssignment(
    { tenantId, officeId, membershipId: target.id, roleId: systemRoles.office_owner },
    tx,
  );

  await auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId,
      officeId,
      scopeType: 'office',
      action: current ? 'office.ownership_transferred' : 'office.owner_assigned',
      targetType: 'office',
      targetId: officeId,
      metadata: {
        actorKind: decision.actorKind,
        actorMembershipId: decision.actorMembershipId,
        actorEmail: decision.actorEmail,
        actorName: decision.actorName,
        newOwnerMembershipId: target.id,
        newOwnerEmail: target.email,
        newOwnerAssignmentId: assignment.id,
        previousOwnerMembershipId: current?.membershipId ?? null,
        previousOwnerEmail: current?.email ?? null,
        previousOwnerRemovedCustomRoleIds: removedCustomRoleIds,
      },
    },
    tx,
  );

  return { officeId, owner, previousOwnerMembershipId: current?.membershipId ?? null };
}
