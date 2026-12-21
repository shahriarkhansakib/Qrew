import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthUserLookupPort } from '../../authn/index.js';
import type {
  AuthorizationDecision,
  AuthzRepositoryPort,
  TenantId,
  TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import type { TenancyRepositoryPort, TenantMembershipRecord } from '../domain/tenancy.js';
import { ensureUniversalUserForOwnerPromotion } from './promote-member-owner.js';
import { assertActorCanDelegateTenantRole, resolveEligibleTenantRole } from './role-validation.js';

export class UpdateMemberRoleUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly membershipLookup: TenantScopeMembershipLookupPort,
    private readonly userDirectory: AuthUserLookupPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    readonly membershipId: string;
    readonly roleId: string | null;
  }): Promise<TenantMembershipRecord & { readonly roleKey: string | null }> {
    const tenantId = input.decision.scope.tenantId;
    return this.unitOfWork.execute(async (tx) => {
      const tenant = await this.tenancyRepo.lockTenantForUpdate(tenantId, tx);
      if (!tenant) {
        throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant not found');
      }

      const newRole = input.roleId
        ? await resolveEligibleTenantRole({
            authzRepo: this.authzRepo,
            tenantId,
            roleId: input.roleId,
            tx,
          })
        : null;

      if (newRole?.key === 'tenant_owner' && input.decision.roleKey !== 'tenant_owner') {
        throw new ForbiddenError(
          'OWNER_DELEGATION_DENIED',
          'Only a Tenant Owner can grant the Tenant Owner role',
        );
      }

      if (newRole) {
        await assertActorCanDelegateTenantRole({
          authzRepo: this.authzRepo,
          membershipLookup: this.membershipLookup,
          actorUserId: input.decision.actorUserId,
          actorMembershipId: input.decision.actorMembershipId,
          actorRoleKey: input.decision.roleKey,
          tenantId,
          targetRole: newRole,
          tx,
        });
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

      const previousRole = membership.roleId
        ? await this.authzRepo.findRoleById(membership.roleId, tx)
        : null;

      if (
        membership.roleId === systemRoles.tenant_owner &&
        newRole?.id !== systemRoles.tenant_owner
      ) {
        if (input.decision.roleKey !== 'tenant_owner') {
          throw new ForbiddenError(
            'OWNER_PROTECTION_DENIED',
            'Only a Tenant Owner can change another Tenant Owner role',
          );
        }
        if (membership.status === 'active') {
          const activeOwnerCount = await this.tenancyRepo.countActiveMembershipsWithRole(
            tenantId,
            systemRoles.tenant_owner,
            tx,
          );
          if (activeOwnerCount <= 1) {
            throw new ConflictError(
              'LAST_OWNER_PROTECTED',
              'Tenant must retain at least one active Tenant Owner',
            );
          }
        }
      }

      let promotedToUniversalUser = false;
      if (newRole && newRole.id === systemRoles.tenant_owner) {
        const promotion = await ensureUniversalUserForOwnerPromotion({
          tenant,
          targetMembership: membership,
          tenancyRepo: this.tenancyRepo,
          authzRepo: this.authzRepo,
          userDirectory: this.userDirectory,
          tx,
        });
        promotedToUniversalUser = promotion.promotedToUniversalUser;
      }

      const updated = await this.tenancyRepo.updateMembershipRole(
        { tenantId, membershipId: membership.id, roleId: newRole?.id ?? null },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId,
          scopeType: 'tenant',
          action: 'membership.role_updated',
          targetType: 'tenant_membership',
          targetId: updated.id,
          metadata: {
            actorKind: input.decision.actorKind,
            actorMembershipId: input.decision.actorMembershipId,
            actorEmail: input.decision.actorEmail,
            actorName: input.decision.actorName,
            targetUserId: updated.userId,
            targetEmail: updated.email,
            promotedToUniversalUser,
            previousRoleId: membership.roleId,
            previousRoleKey: previousRole?.key ?? null,
            newRoleId: newRole?.id ?? null,
            newRoleKey: newRole?.key ?? null,
          },
        },
        tx,
      );

      return { ...updated, roleKey: newRole?.key ?? null };
    });
  }
}
