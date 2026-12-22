import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthorizationDecision, AuthzRepositoryPort, TenantId } from '../../authz/index.js';
import type { TenancyRepositoryPort } from '../domain/tenancy.js';
import { assertOwnsNoOffice } from './owner-protection.js';

export class DeleteMemberPermanentlyUseCase {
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
    readonly membershipId: string;
  }): Promise<{ readonly id: string; readonly email: string; readonly deleted: true }> {
    const tenantId = input.decision.scope.tenantId;

    return this.unitOfWork.execute(async (tx) => {
      const tenant = await this.tenancyRepo.lockTenantForUpdate(tenantId, tx);
      if (!tenant) {
        throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant not found');
      }

      const systemRoles = await this.authzRepo.ensureSystemRolesSeeded(tx);
      const membership = await this.tenancyRepo.findMembershipById(
        tenantId,
        input.membershipId,
        tx,
      );
      if (!membership) {
        throw new NotFoundError('MEMBERSHIP_NOT_FOUND', 'Tenant membership not found');
      }

      if (membership.id === input.decision.actorMembershipId) {
        throw new ConflictError(
          'CANNOT_DELETE_SELF',
          'You cannot permanently delete your own membership',
        );
      }

      if (membership.roleId === systemRoles.tenant_owner) {
        throw new ForbiddenError(
          'OWNER_DELETE_FORBIDDEN',
          'Cannot permanently delete a Tenant Owner; transfer ownership or change their role first',
        );
      }

      await assertOwnsNoOffice({
        tenancyRepo: this.tenancyRepo,
        tenantId,
        membershipId: membership.id,
        tx,
      });

      await this.tenancyRepo.deleteMembershipPermanently(
        { tenantId, membershipId: membership.id },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId,
          scopeType: 'tenant',
          action: 'membership.permanently_deleted',
          targetType: 'tenant_membership',
          targetId: membership.id,
          metadata: {
            actorKind: input.decision.actorKind,
            actorMembershipId: input.decision.actorMembershipId,
            actorEmail: input.decision.actorEmail,
            actorName: input.decision.actorName,
            deletedEmail: membership.email,
            deletedName: membership.name,
            previousStatus: membership.status,
            hadUniversalUser: membership.userId !== null,
          },
        },
        tx,
      );

      return {
        id: membership.id,
        email: membership.email,
        deleted: true as const,
      };
    });
  }
}
