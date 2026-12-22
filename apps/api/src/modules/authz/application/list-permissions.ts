import { isPermissionEligibleForCustomRole } from '../domain/permission-catalog.js';
import type { AuthzRepositoryPort, PermissionCatalogRecord } from '../domain/policy.js';

export class ListPermissionsUseCase {
  constructor(private readonly authzRepo: AuthzRepositoryPort) {}

  async execute(input?: {
    readonly includeInactive?: boolean;
    /** Only the keys a custom role of this scope may hold. */
    readonly eligibleForCustomRole?: 'tenant' | 'office';
  }): Promise<readonly PermissionCatalogRecord[]> {
    const items = await this.authzRepo.listPermissionCatalog();
    const scope = input?.eligibleForCustomRole;
    if (scope) {
      return items.filter(
        (item) => item.isActive && isPermissionEligibleForCustomRole(item.key, scope),
      );
    }
    if (input?.includeInactive) {
      return items;
    }
    return items.filter((item) => item.isActive);
  }
}
