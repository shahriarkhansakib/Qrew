import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import {
  type AuthzRepositoryPort,
  type OfficeId,
  type RoleTenantContextPort,
  type RoleWithPermissionsRecord,
  SYSTEM_ROLE_KEYS,
  type TenantScopeMembershipLookupPort,
} from '../domain/policy.js';
import {
  resolveEligibleCustomRolePermissions,
  validateAndResolveCustomRolePermissions,
} from './custom-role-validation.js';
import { isPlatformRoleActor, type RoleActor } from './role-actor.js';

export class CreateCustomRoleUseCase {
  constructor(
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly roleTenantContext: RoleTenantContextPort,
    private readonly membershipLookup: TenantScopeMembershipLookupPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: RoleActor;
    readonly key: string;
    readonly name: string;
    readonly scopeType: 'tenant' | 'office';
    readonly officeId?: OfficeId;
    readonly permissions: readonly string[];
  }): Promise<RoleWithPermissionsRecord> {
    const tenantId = input.decision.scope.tenantId;
    const normalizedKey = input.key.trim().toLowerCase();
    const trimmedName = input.name.trim();

    if (input.decision.scope.kind === 'office' && input.scopeType !== 'office') {
      throw new ValidationError('Office-scoped role endpoints can only create office-scoped roles');
    }

    const officeId =
      input.decision.scope.kind === 'office'
        ? input.decision.scope.officeId
        : (input.officeId ?? null);

    if (SYSTEM_ROLE_KEYS.has(normalizedKey)) {
      throw new ConflictError(
        'RESERVED_ROLE_KEY',
        `Role key '${normalizedKey}' is reserved by system policy`,
      );
    }

    if (officeId && input.scopeType !== 'office') {
      throw new ValidationError('officeId can only be provided when scopeType is "office"');
    }

    const validatedPermissions = isPlatformRoleActor(input.decision)
      ? resolveEligibleCustomRolePermissions(input.permissions, input.scopeType)
      : await validateAndResolveCustomRolePermissions({
          requestedPermissions: input.permissions,
          roleScopeType: input.scopeType,
          actorUserId: input.decision.actorUserId,
          actorMembershipId: input.decision.actorMembershipId,
          actorRoleKey: input.decision.roleKey,
          tenantId,
          officeId: officeId ?? undefined,
          authzRepo: this.authzRepo,
          membershipLookup: this.membershipLookup,
        });

    return this.unitOfWork.execute(async (tx) => {
      if (officeId) {
        const exists = await this.roleTenantContext.officeExistsInTenant(tenantId, officeId, tx);
        if (!exists) {
          throw new NotFoundError('OFFICE_NOT_FOUND', 'Office not found in this tenant');
        }
      }

      const existing = await this.authzRepo.findRoleByScopeKey(
        {
          tenantId,
          officeId,
          scopeType: input.scopeType,
          key: normalizedKey,
        },
        tx,
      );
      if (existing) {
        throw new ConflictError(
          'ROLE_KEY_EXISTS',
          `Role key '${normalizedKey}' already exists in this ${officeId ? 'office' : 'tenant'}`,
        );
      }

      const created = await this.authzRepo.insertCustomRole(
        {
          tenantId,
          officeId,
          scopeType: input.scopeType,
          key: normalizedKey,
          name: trimmedName,
          permissions: validatedPermissions,
        },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId,
          officeId,
          scopeType: isPlatformRoleActor(input.decision)
            ? 'platform'
            : officeId
              ? 'office'
              : 'tenant',
          action: 'role.created',
          targetType: 'role',
          targetId: created.id,
          metadata: {
            actorKind: input.decision.actorKind,
            actorMembershipId: input.decision.actorMembershipId,
            actorEmail: input.decision.actorEmail,
            actorName: input.decision.actorName,
            key: created.key,
            name: created.name,
            roleScopeType: created.scopeType,
            permissions: created.permissions,
          },
        },
        tx,
      );

      return created;
    });
  }
}
