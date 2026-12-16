import { NotFoundError } from '../../../shared/errors.js';
import type { TenantId } from '../../authz/index.js';
import type {
  PaginatedResult,
  PaginationInput,
  PlatformTenantOfficeRecord,
  PlatformTenantOversightPort,
} from '../domain/oversight.js';

export class ListPlatformTenantOfficesUseCase {
  constructor(private readonly tenantOversight: PlatformTenantOversightPort) {}

  async execute(
    tenantId: TenantId,
    pagination: PaginationInput,
  ): Promise<PaginatedResult<PlatformTenantOfficeRecord>> {
    const tenant = await this.tenantOversight.findTenantById(tenantId);
    if (!tenant) {
      throw new NotFoundError('TENANT_NOT_FOUND', `Tenant '${tenantId}' was not found`);
    }

    return this.tenantOversight.listTenantOfficesWithStats(tenantId, pagination);
  }
}
