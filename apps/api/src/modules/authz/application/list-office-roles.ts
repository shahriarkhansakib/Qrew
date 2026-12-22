import { NotFoundError } from '../../../shared/errors.js';
import type {
  AuthorizationDecision,
  AuthzRepositoryPort,
  OfficeId,
  RoleTenantContextPort,
  RoleWithPermissionsRecord,
  TenantId,
} from '../domain/policy.js';
import type { PlatformRoleActor } from './role-actor.js';

/**
 * Lists office-scoped roles (system office presets, tenant-wide office templates,
 * and roles scoped specifically to the target office).
 */
export class ListOfficeRolesUseCase {
  constructor(
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly roleTenantContext: RoleTenantContextPort,
  ) {}

  async execute(input: {
    readonly decision:
      | AuthorizationDecision<{
          readonly kind: 'office';
          readonly tenantId: TenantId;
          readonly officeId: OfficeId;
        }>
      | PlatformRoleActor;
  }): Promise<readonly RoleWithPermissionsRecord[]> {
    const { tenantId, officeId } = input.decision.scope;
    const exists = await this.roleTenantContext.officeExistsInTenant(tenantId, officeId);
    if (!exists) {
      throw new NotFoundError('OFFICE_NOT_FOUND', 'Office not found in this tenant');
    }
    await this.authzRepo.ensureSystemRolesSeeded();
    return this.authzRepo.listRolesForOffice(tenantId, officeId);
  }
}
