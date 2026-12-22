import type { AuditLogPort } from '../../../shared/audit.js';
import { ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type {
  AuthzRepositoryPort,
  RoleTenantContextPort,
  RoleWithPermissionsRecord,
  TenantScopeMembershipLookupPort,
} from '../domain/policy.js';
import {
  resolveEligibleCustomRolePermissions,
  validateAndResolveCustomRolePermissions,
} from './custom-role-validation.js';
import {
  assertActiveOfficeForPlatform,
  isPlatformRoleActor,
  type RoleActor,
} from './role-actor.js';

export class UpdateCustomRoleUseCase {
  constructor(
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly roleTenantContext: RoleTenantContextPort,
    private readonly membershipLookup: TenantScopeMembershipLookupPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: RoleActor;
    readonly roleId: string;
    readonly name?: string;
    readonly permissions?: readonly string[];
  }): Promise<RoleWithPermissionsRecord> {
    const tenantId = input.decision.scope.tenantId;
    const existing = await this.authzRepo.findRoleById(input.roleId);

    if (!existing || (existing.tenantId !== null && existing.tenantId !== tenantId)) {
      throw new NotFoundError('ROLE_NOT_FOUND', 'Role not found in this tenant');
    }

    if (input.decision.scope.kind === 'office') {
      if (existing.isSystem) {
        if (existing.scopeType !== 'office') {
          throw new NotFoundError('ROLE_NOT_FOUND', 'Role not found in this office');
        }
        throw new ForbiddenError('SYSTEM_ROLE_IMMUTABLE', 'System roles cannot be modified');
      }
      if (existing.scopeType !== 'office' || existing.officeId !== input.decision.scope.officeId) {
        throw new NotFoundError('ROLE_NOT_FOUND', 'Role not found in this office');
      }
    } else if (existing.isSystem || existing.tenantId === null) {
      throw new ForbiddenError('SYSTEM_ROLE_IMMUTABLE', 'System roles cannot be modified');
    }

    let validatedPermissions: readonly string[] | undefined;
    if (input.permissions !== undefined) {
      const roleScopeType = existing.scopeType as 'tenant' | 'office';
      validatedPermissions = isPlatformRoleActor(input.decision)
        ? resolveEligibleCustomRolePermissions(input.permissions, roleScopeType)
        : await validateAndResolveCustomRolePermissions({
            requestedPermissions: input.permissions,
            roleScopeType,
            actorUserId: input.decision.actorUserId,
            actorMembershipId: input.decision.actorMembershipId,
            actorRoleKey: input.decision.roleKey,
            tenantId,
            officeId:
              input.decision.scope.kind === 'office'
                ? input.decision.scope.officeId
                : (existing.officeId ?? undefined),
            authzRepo: this.authzRepo,
            membershipLookup: this.membershipLookup,
          });
    }

    return this.unitOfWork.execute(async (tx) => {
      await assertActiveOfficeForPlatform(input.decision, this.roleTenantContext, tx);

      const updated = await this.authzRepo.updateCustomRole(
        {
          roleId: existing.id,
          name: input.name?.trim(),
          permissions: validatedPermissions,
        },
        tx,
      );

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
          action: 'role.updated',
          targetType: 'role',
          targetId: updated.id,
          metadata: {
            actorKind: input.decision.actorKind,
            actorMembershipId: input.decision.actorMembershipId,
            actorEmail: input.decision.actorEmail,
            actorName: input.decision.actorName,
            previousName: existing.name,
            newName: updated.name,
            previousPermissions: existing.permissions,
            newPermissions: updated.permissions,
          },
        },
        tx,
      );

      return updated;
    });
  }
}
