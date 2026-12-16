import type { AuthzRepositoryPort } from '../../authz/index.js';
import type {
  PaginatedResult,
  PaginationInput,
  PlatformTenantOversightPort,
  PlatformTenantSummaryRecord,
} from '../domain/oversight.js';

export class ListPlatformTenantsUseCase {
  constructor(
    private readonly tenantOversight: PlatformTenantOversightPort,
    private readonly authzRepo: AuthzRepositoryPort,
  ) {}

  async execute(
    pagination: PaginationInput,
  ): Promise<PaginatedResult<PlatformTenantSummaryRecord>> {
    const systemRoles = await this.authzRepo.ensureSystemRolesSeeded();
    return this.tenantOversight.listAllTenantsWithStats(pagination, systemRoles.tenant_owner);
  }
}
