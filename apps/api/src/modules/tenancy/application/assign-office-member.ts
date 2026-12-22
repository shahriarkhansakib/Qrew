import type { AuditLogPort } from '../../../shared/audit.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type {
  AuthorizationDecision,
  AuthzRepositoryPort,
  OfficeId,
  TenantId,
  TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import type { TenancyRepositoryPort, TenantMembershipRecord } from '../domain/tenancy.js';
import type { OfficeAssignmentSummary } from './list-tenant-members.js';
import { officeOwnerProtectedError } from './owner-protection.js';
import {
  assertActorCanDelegateOfficeRole,
  assertActorCanRestoreOfficeRoles,
  assertNotBuiltInOwnerRole,
  resolveEligibleOfficeRole,
} from './role-validation.js';

export class AssignOfficeMemberUseCase {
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
    readonly membershipId?: string;
    readonly email?: string;
    readonly roleId?: string | null;
  }): Promise<OfficeAssignmentSummary> {
    const { tenantId, officeId } = input.decision.scope;
    const hasMembershipId = Boolean(input.membershipId);
    const hasEmail = Boolean(input.email);
    if (hasMembershipId === hasEmail) {
      throw new ValidationError('Provide either membershipId or email (not both)');
    }

    await this.authzRepo.ensureSystemRolesSeeded();
    const officeRole = input.roleId
      ? await resolveEligibleOfficeRole({
          authzRepo: this.authzRepo,
          tenantId,
          officeId,
          roleId: input.roleId,
        })
      : null;

    if (officeRole) {
      assertNotBuiltInOwnerRole(officeRole);
      await assertActorCanDelegateOfficeRole({
        authzRepo: this.authzRepo,
        membershipLookup: this.membershipLookup,
        actorUserId: input.decision.actorUserId,
        actorMembershipId: input.decision.actorMembershipId,
        actorRoleKey: input.decision.roleKey,
        tenantId,
        officeId,
        targetRole: officeRole,
      });
    }

    const normalizedEmail = input.email ? input.email.trim().toLowerCase() : null;

    const assignment = await this.unitOfWork.execute(async (tx) => {
      await this.tenancyRepo.lockTenantForUpdate(tenantId, tx);
      const office = await this.tenancyRepo.findOfficeById(tenantId, officeId, tx);
      if (office?.status !== 'active') {
        throw new NotFoundError('OFFICE_NOT_FOUND', 'Active office not found in this tenant');
      }

      let membership: TenantMembershipRecord | null = null;
      if (input.membershipId) {
        membership = await this.tenancyRepo.findMembershipById(tenantId, input.membershipId, tx);
      } else if (normalizedEmail) {
        membership = await this.tenancyRepo.findMembershipByTenantAndEmail(
          tenantId,
          normalizedEmail,
          tx,
        );
      }

      if (!membership) {
        throw new NotFoundError('MEMBERSHIP_NOT_FOUND', 'Tenant membership not found');
      }
      if (membership.status !== 'active') {
        throw new ForbiddenError(
          'TENANT_MEMBERSHIP_INACTIVE',
          'Cannot assign an inactive tenant member to an office',
        );
      }

      // Re-assigning a revoked row also brings back the custom roles still attached to it.
      const previous = await this.tenancyRepo.findOfficeAssignmentByOfficeAndMembership(
        tenantId,
        officeId,
        membership.id,
        tx,
      );
      if (previous?.isOwner && previous.status === 'active') {
        throw officeOwnerProtectedError();
      }
      if (previous && previous.status !== 'active') {
        const customRoles = await this.tenancyRepo.listAdditionalRolesForOfficeAssignments(
          tenantId,
          [previous.id],
          tx,
        );
        await assertActorCanRestoreOfficeRoles({
          authzRepo: this.authzRepo,
          membershipLookup: this.membershipLookup,
          actorUserId: input.decision.actorUserId,
          actorMembershipId: input.decision.actorMembershipId,
          actorRoleKey: input.decision.roleKey,
          tenantId,
          officeId,
          roleIds: customRoles.get(previous.id) ?? [],
          tx,
        });
      }

      const created = await this.tenancyRepo.insertOfficeAssignment(
        {
          tenantId,
          officeId,
          membershipId: membership.id,
          roleId: officeRole?.id ?? null,
        },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId,
          officeId,
          scopeType: 'office',
          action: 'office_assignment.created',
          targetType: 'office_assignment',
          targetId: created.id,
          metadata: {
            actorKind: input.decision.actorKind,
            actorMembershipId: input.decision.actorMembershipId,
            actorEmail: input.decision.actorEmail,
            actorName: input.decision.actorName,
            membershipId: membership.id,
            targetUserId: membership.userId,
            targetEmail: membership.email,
            roleId: officeRole?.id ?? null,
            roleKey: officeRole?.key ?? null,
          },
        },
        tx,
      );

      return { created, office, membership };
    });

    const [customMap, officeRoles] = await Promise.all([
      this.tenancyRepo.listAdditionalRolesForOfficeAssignments(tenantId, [assignment.created.id]),
      this.authzRepo.listRolesForOffice(tenantId, officeId),
    ]);
    const rolesById = new Map(officeRoles.map((r) => [r.id, r]));
    const customRoles = (customMap.get(assignment.created.id) ?? [])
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
      id: assignment.created.id,
      tenantId: assignment.created.tenantId,
      officeId: assignment.created.officeId,
      officeName: assignment.office.name,
      officeSlug: assignment.office.slug,
      membershipId: assignment.created.membershipId,
      userId: assignment.membership.userId,
      userName: assignment.membership.name,
      userEmail: assignment.membership.email,
      roleId: assignment.created.roleId,
      roleKey: officeRole?.key ?? null,
      roleName: officeRole?.name ?? null,
      customRoles,
      status: assignment.created.status,
      createdAt: assignment.created.createdAt,
    };
  }
}
