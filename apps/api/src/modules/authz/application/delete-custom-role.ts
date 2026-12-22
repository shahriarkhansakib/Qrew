import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthzRepositoryPort, RoleTenantContextPort } from '../domain/policy.js';
import {
  assertActiveOfficeForPlatform,
  isPlatformRoleActor,
  type RoleActor,
} from './role-actor.js';

export class DeleteCustomRoleUseCase {
  constructor(
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly roleTenantContext: RoleTenantContextPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: { readonly decision: RoleActor; readonly roleId: string }): Promise<void> {
    const tenantId = input.decision.scope.tenantId;

    await this.unitOfWork.execute(async (tx) => {
      await assertActiveOfficeForPlatform(input.decision, this.roleTenantContext, tx);

      const existing = await this.authzRepo.findRoleById(input.roleId, tx);
      if (!existing || (existing.tenantId !== null && existing.tenantId !== tenantId)) {
        throw new NotFoundError('ROLE_NOT_FOUND', 'Role not found in this tenant');
      }

      if (input.decision.scope.kind === 'office') {
        if (existing.isSystem) {
          if (existing.scopeType !== 'office') {
            throw new NotFoundError('ROLE_NOT_FOUND', 'Role not found in this office');
          }
          throw new ForbiddenError('SYSTEM_ROLE_IMMUTABLE', 'System roles cannot be deleted');
        }
        if (
          existing.scopeType !== 'office' ||
          existing.officeId !== input.decision.scope.officeId
        ) {
          throw new NotFoundError('ROLE_NOT_FOUND', 'Role not found in this office');
        }
      } else if (existing.isSystem || existing.tenantId === null) {
        throw new ForbiddenError('SYSTEM_ROLE_IMMUTABLE', 'System roles cannot be deleted');
      }

      const inUse = await this.roleTenantContext.isRoleInUse(existing.id, tx);
      if (inUse) {
        throw new ConflictError(
          'ROLE_IN_USE',
          'Cannot delete a role that is assigned to active/existing memberships or pending invitations',
        );
      }

      await this.authzRepo.deleteCustomRole(existing.id, tx);

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId,
          officeId: existing.officeId,
          scopeType: isPlatformRoleActor(input.decision)
            ? 'platform'
            : existing.officeId
              ? 'office'
              : 'tenant',
          action: 'role.deleted',
          targetType: 'role',
          targetId: existing.id,
          metadata: {
            actorKind: input.decision.actorKind,
            actorMembershipId: input.decision.actorMembershipId,
            actorEmail: input.decision.actorEmail,
            actorName: input.decision.actorName,
            key: existing.key,
            name: existing.name,
            scopeType: existing.scopeType,
          },
        },
        tx,
      );
    });
  }
}
