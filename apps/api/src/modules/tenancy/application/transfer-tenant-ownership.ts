import type { AuditLogPort } from '../../../shared/audit.js';
import type { EmailOutboundPort } from '../../../shared/email-port.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthUserLookupPort } from '../../authn/index.js';
import type { AuthorizationDecision, AuthzRepositoryPort, TenantId } from '../../authz/index.js';
import type { TenancyRepositoryPort } from '../domain/tenancy.js';
import { ensureUniversalUserForOwnerPromotion } from './promote-member-owner.js';
import { resolveEligibleTenantRole } from './role-validation.js';

export class TransferTenantOwnershipUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly userDirectory: AuthUserLookupPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
    private readonly emailPort: EmailOutboundPort,
    private readonly webPublicOrigin: string,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    readonly targetMembershipId: string;
    readonly downgradeSelfToRoleId?: string;
  }): Promise<{
    readonly promotedMembershipId: string;
    readonly downgradedMembershipId: string;
    readonly downgradeRoleKey: string | null;
    readonly promotedToUniversalUser: boolean;
  }> {
    const tenantId = input.decision.scope.tenantId;
    if (!input.decision.actorUserId) {
      throw new ForbiddenError(
        'OWNER_TRANSFER_FORBIDDEN',
        'Only a universal Tenant Owner can transfer tenant ownership',
      );
    }
    const actorUserId = input.decision.actorUserId;

    const outcome = await this.unitOfWork.execute(async (tx) => {
      const tenant = await this.tenancyRepo.lockTenantForUpdate(tenantId, tx);
      if (!tenant) {
        throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant not found');
      }

      const systemRoles = await this.authzRepo.ensureSystemRolesSeeded(tx);
      const actorMembership = await this.tenancyRepo.findMembershipByTenantAndUser(
        tenantId,
        actorUserId,
        tx,
      );
      if (
        actorMembership?.status !== 'active' ||
        actorMembership.roleId !== systemRoles.tenant_owner
      ) {
        throw new ForbiddenError(
          'OWNER_TRANSFER_FORBIDDEN',
          'Only an active Tenant Owner can transfer tenant ownership',
        );
      }

      const targetMembership = await this.tenancyRepo.findMembershipById(
        tenantId,
        input.targetMembershipId,
        tx,
      );
      if (targetMembership?.status !== 'active') {
        throw new NotFoundError(
          'TARGET_MEMBERSHIP_NOT_FOUND',
          'Target active tenant membership not found',
        );
      }

      if (targetMembership.id === actorMembership.id) {
        throw new ValidationError('Cannot transfer ownership to your own membership');
      }

      let downgradeRoleId: string | null = null;
      let downgradeRoleKey: string | null = null;
      if (input.downgradeSelfToRoleId) {
        const downgradeRole = await resolveEligibleTenantRole({
          authzRepo: this.authzRepo,
          tenantId,
          roleId: input.downgradeSelfToRoleId,
        });
        if (downgradeRole.id === systemRoles.tenant_owner) {
          throw new ConflictError(
            'INVALID_DOWNGRADE_ROLE',
            'Outgoing owner cannot downgrade to tenant_owner',
          );
        }
        downgradeRoleId = downgradeRole.id;
        downgradeRoleKey = downgradeRole.key;
      }

      const targetPreviousRole = targetMembership.roleId
        ? await this.authzRepo.findRoleById(targetMembership.roleId, tx)
        : null;

      const promotion = await ensureUniversalUserForOwnerPromotion({
        tenant,
        targetMembership,
        tenancyRepo: this.tenancyRepo,
        authzRepo: this.authzRepo,
        userDirectory: this.userDirectory,
        tx,
      });

      await this.tenancyRepo.updateMembershipRole(
        {
          tenantId,
          membershipId: targetMembership.id,
          roleId: systemRoles.tenant_owner,
        },
        tx,
      );

      await this.tenancyRepo.updateMembershipRole(
        {
          tenantId,
          membershipId: actorMembership.id,
          roleId: downgradeRoleId,
        },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId,
          scopeType: 'tenant',
          action: 'tenant.ownership_transferred',
          targetType: 'tenant',
          targetId: tenantId,
          metadata: {
            actorKind: input.decision.actorKind,
            actorMembershipId: input.decision.actorMembershipId,
            actorEmail: input.decision.actorEmail,
            actorName: input.decision.actorName,
            promotedMembershipId: targetMembership.id,
            promotedUserId: promotion.userId,
            promotedEmail: targetMembership.email,
            promotedToUniversalUser: promotion.promotedToUniversalUser,
            promotedPreviousRoleKey: targetPreviousRole?.key ?? null,
            downgradedMembershipId: actorMembership.id,
            downgradedNewRoleKey: downgradeRoleKey,
          },
        },
        tx,
      );

      return {
        tenantName: tenant.name,
        targetEmail: targetMembership.email,
        promotedMembershipId: targetMembership.id,
        downgradedMembershipId: actorMembership.id,
        downgradeRoleKey,
        promotedToUniversalUser: promotion.promotedToUniversalUser,
      };
    });

    if (outcome.promotedToUniversalUser) {
      const loginUrl = `${this.webPublicOrigin}/login`;
      await this.emailPort.sendEmail({
        to: outcome.targetEmail,
        subject: `You are now the Tenant Owner of ${outcome.tenantName} on Qrew`,
        text: `Ownership of ${outcome.tenantName} has been transferred to you. A universal Qrew platform account has been enabled for your email. Sign in at: ${loginUrl}`,
        html: `<p>Ownership of <strong>${outcome.tenantName}</strong> has been transferred to you. You can now manage this workspace from the main Qrew platform.</p><p><a href="${loginUrl}">Sign in to Qrew Platform</a></p>`,
      });
    }

    return {
      promotedMembershipId: outcome.promotedMembershipId,
      downgradedMembershipId: outcome.downgradedMembershipId,
      downgradeRoleKey: outcome.downgradeRoleKey,
      promotedToUniversalUser: outcome.promotedToUniversalUser,
    };
  }
}
