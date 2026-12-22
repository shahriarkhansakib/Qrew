import type { AuthorizationDecision, TenantId } from '../../authz/index.js';
import type { OfficeEntity, OfficeOwnerRecord, TenancyRepositoryPort } from '../domain/tenancy.js';

export class ListOfficesUseCase {
  constructor(private readonly tenancyRepo: TenancyRepositoryPort) {}

  async execute(
    decision: AuthorizationDecision<{ readonly kind: 'tenant'; readonly tenantId: TenantId }>,
  ): Promise<readonly (OfficeEntity & { readonly owner: OfficeOwnerRecord | null })[]> {
    const { tenantId } = decision.scope;
    const [offices, owners] = await Promise.all([
      this.tenancyRepo.listOfficesByTenant(tenantId),
      this.tenancyRepo.listOfficeOwners(tenantId),
    ]);
    const byOffice = new Map(owners.map((owner) => [owner.officeId, owner]));
    return offices.map((office) => ({ ...office, owner: byOffice.get(office.id) ?? null }));
  }
}
