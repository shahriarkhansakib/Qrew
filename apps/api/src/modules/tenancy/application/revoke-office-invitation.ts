import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthorizationDecision, OfficeId, TenantId } from '../../authz/index.js';
import type { TenancyRepositoryPort, TenantInvitationEntity } from '../domain/tenancy.js';

export class RevokeOfficeInvitationUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>;
    readonly invitationId: string;
  }): Promise<TenantInvitationEntity> {
    const { tenantId, officeId } = input.decision.scope;

    return this.unitOfWork.execute(async (tx) => {
      const invitation = await this.tenancyRepo.findInvitationById(
        tenantId,
        input.invitationId,
        tx,
      );
      // A tenant role means the tenant sent it, even when it also names this office.
      if (!invitation || invitation.officeId !== officeId || invitation.roleId !== null) {
        throw new NotFoundError('INVITATION_NOT_FOUND', 'Invitation not found in this office');
      }

      if (invitation.status !== 'pending') {
        throw new ConflictError(
          'INVITATION_NOT_PENDING',
          `Cannot revoke an invitation with status '${invitation.status}'`,
        );
      }

      const revoked = await this.tenancyRepo.markInvitationRevoked(
        { tenantId, officeId, invitationId: invitation.id },
        tx,
      );
      if (!revoked) {
        throw new ConflictError(
          'INVITATION_NOT_PENDING',
          'This invitation was just accepted or revoked',
        );
      }

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId,
          officeId,
          scopeType: 'office',
          action: 'invitation.revoked',
          targetType: 'tenant_invitation',
          targetId: invitation.id,
          metadata: {
            actorKind: input.decision.actorKind,
            actorMembershipId: input.decision.actorMembershipId,
            actorEmail: input.decision.actorEmail,
            actorName: input.decision.actorName,
            email: invitation.email,
          },
        },
        tx,
      );

      return revoked;
    });
  }
}
