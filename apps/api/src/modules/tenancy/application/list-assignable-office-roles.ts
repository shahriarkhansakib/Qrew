import { NotFoundError } from '../../../shared/errors.js';
import type {
  AuthorizationDecision,
  AuthzRepositoryPort,
  OfficeId,
  TenantId,
} from '../../authz/index.js';
import type { TenancyRepositoryPort } from '../domain/tenancy.js';

/**
 * The roles the tenant side can give when adding a person to an office: every office role that
 * applies to it except the built-in Office Owner. Names only, no permissions.
 */
export class ListAssignableOfficeRolesUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    readonly officeId: OfficeId;
  }): Promise<readonly { readonly id: string; readonly key: string; readonly name: string }[]> {
    const { tenantId } = input.decision.scope;
    const office = await this.tenancyRepo.findOfficeById(tenantId, input.officeId);
    if (office?.status !== 'active') {
      throw new NotFoundError('OFFICE_NOT_FOUND', 'Active office not found in this tenant');
    }
    const roles = await this.authzRepo.listRolesForOffice(tenantId, office.id);
    return roles
      .filter((role) => !(role.isSystem && role.key === 'office_owner'))
      .map((role) => ({ id: role.id, key: role.key, name: role.name }));
  }
}
