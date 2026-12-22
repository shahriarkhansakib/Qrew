import type { AuditLogPort } from '../../../shared/audit.js';
import { NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type {
  AuthorizationDecision,
  AuthzRepositoryPort,
  OfficeId,
  TenantId,
  TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import type { TenancyRepositoryPort } from '../domain/tenancy.js';
import type { OfficeAssignmentSummary } from './list-tenant-members.js';
import { officeOwnerProtectedError } from './owner-protection.js';
import {
  assertActorCanDelegateOfficeRole,
  assertActorCanRestoreOfficeRoles,
  assertNotBuiltInOwnerRole,
  resolveEligibleOfficeRole,
} from './role-validation.js';

export class UpdateOfficeAssignmentUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly membershipLookup: TenantScopeMembershipLookupPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    readonly assignmentId: string;
    readonly roleId?: string | null;
    readonly status?: 'active' | 'revoked';
  }): Promise<OfficeAssignmentSummary> {
    const { tenantId, officeId } = input.decision.scope;

    let validatedRole: { id: string; key: string; name: string } | null = null;
    if (typeof input.roleId === 'string') {
      const role = await resolveEligibleOfficeRole({
        authzRepo: this.authzRepo,
        tenantId,
        officeId,
        roleId: input.roleId,
      });
      assertNotBuiltInOwnerRole(role);
      await assertActorCanDelegateOfficeRole({
        authzRepo: this.authzRepo,
        membershipLookup: this.membershipLookup,
        actorUserId: input.decision.actorUserId,
        actorMembershipId: input.decision.actorMembershipId,
        actorRoleKey: input.decision.roleKey,
        tenantId,
        officeId,
        targetRole: role,
      });
      validatedRole = { id: role.id, key: role.key, name: role.name };
    }

    const result = await this.unitOfWork.execute(async (tx) => {
      await this.tenancyRepo.lockTenantForUpdate(tenantId, tx);
      const office = await this.tenancyRepo.findOfficeById(tenantId, officeId, tx);
      if (!office) {
        throw new NotFoundError('OFFICE_NOT_FOUND', 'Office not found in this tenant');
      }

      const existing = await this.tenancyRepo.findOfficeAssignmentById(
        tenantId,
        officeId,
        input.assignmentId,
        tx,
      );
      if (!existing) {
        throw new NotFoundError('OFFICE_ASSIGNMENT_NOT_FOUND', 'Office assignment not found');
      }

      if (
        existing.isOwner &&
        existing.status === 'active' &&
        (input.roleId !== undefined || input.status === 'revoked')
      ) {
        throw officeOwnerProtectedError();
      }

      const membership = await this.tenancyRepo.findMembershipById(
        tenantId,
        existing.membershipId,
        tx,
      );
      if (!membership) {
        throw new NotFoundError('MEMBERSHIP_NOT_FOUND', 'Parent tenant membership not found');
      }

      if (existing.status !== 'active' && input.status === 'active') {
        const customRoles = await this.tenancyRepo.listAdditionalRolesForOfficeAssignments(
          tenantId,
          [existing.id],
          tx,
        );
        const primaryRoleId = input.roleId === null ? null : (validatedRole?.id ?? existing.roleId);
        await assertActorCanRestoreOfficeRoles({
          authzRepo: this.authzRepo,
          membershipLookup: this.membershipLookup,
          actorUserId: input.decision.actorUserId,
          actorMembershipId: input.decision.actorMembershipId,
          actorRoleKey: input.decision.roleKey,
          tenantId,
          officeId,
          roleIds: [
            ...(primaryRoleId ? [primaryRoleId] : []),
            ...(customRoles.get(existing.id) ?? []),
          ],
          tx,
        });
      }

      const updated = await this.tenancyRepo.updateOfficeAssignment(
        {
          tenantId,
          officeId,
          assignmentId: existing.id,
          roleId: input.roleId === null ? null : validatedRole?.id,
          status: input.status,
        },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId,
          officeId,
          scopeType: 'office',
          action: 'office_assignment.updated',
          targetType: 'office_assignment',
          targetId: updated.id,
          metadata: {
            actorKind: input.decision.actorKind,
            actorMembershipId: input.decision.actorMembershipId,
            actorEmail: input.decision.actorEmail,
            actorName: input.decision.actorName,
            previousRoleId: existing.roleId,
            newRoleId: updated.roleId,
            previousStatus: existing.status,
            newStatus: updated.status,
          },
        },
        tx,
      );

      return { updated, office, membership };
    });

    const [role, customMap, officeRoles] = await Promise.all([
      validatedRole
        ? Promise.resolve(validatedRole)
        : result.updated.roleId
          ? this.authzRepo.findRoleById(result.updated.roleId)
          : Promise.resolve(null),
      this.tenancyRepo.listAdditionalRolesForOfficeAssignments(tenantId, [result.updated.id]),
      this.authzRepo.listRolesForOffice(tenantId, officeId),
    ]);
    const rolesById = new Map(officeRoles.map((r) => [r.id, r]));
    const customRoles = (customMap.get(result.updated.id) ?? [])
      .map((id) => rolesById.get(id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r))
      .map((r) => ({
        id: r.id,
        key: r.key,
        name: r.name,
        scopeType: 'office' as const,
        officeId: r.officeId,
      }));

    return {
      id: result.updated.id,
      tenantId: result.updated.tenantId,
      officeId: result.updated.officeId,
      officeName: result.office.name,
      officeSlug: result.office.slug,
      membershipId: result.updated.membershipId,
      userId: result.membership.userId,
      userName: result.membership.name,
      userEmail: result.membership.email,
      roleId: result.updated.roleId,
      roleKey: result.updated.roleId ? (role?.key ?? 'unknown') : null,
      roleName: result.updated.roleId ? (role?.name ?? 'Unknown role') : null,
      customRoles,
      status: result.updated.status,
      createdAt: result.updated.createdAt,
    };
  }
}
