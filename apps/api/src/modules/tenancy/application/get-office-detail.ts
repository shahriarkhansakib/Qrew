import { NotFoundError } from '../../../shared/errors.js';
import type {
  AuthorizationDecision,
  AuthorizationEnginePort,
  AuthzRepositoryPort,
  OfficeId,
  TenantId,
} from '../../authz/index.js';
import type {
  OfficeOwnerRecord,
  OfficeWithRole,
  TenancyRepositoryPort,
} from '../domain/tenancy.js';
import { buildOfficeWithRole, withUsablePermissions } from './office-access.js';

export class GetOfficeDetailUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly authorizationEngine: Pick<AuthorizationEnginePort, 'isModuleUsable'>,
  ) {}

  async execute(
    decision: AuthorizationDecision<{
      readonly kind: 'office';
      readonly tenantId: TenantId;
      readonly officeId: OfficeId;
    }>,
  ): Promise<OfficeWithRole & { readonly owner: OfficeOwnerRecord | null }> {
    const { tenantId, officeId } = decision.scope;

    const [tenant, office, membership] = await Promise.all([
      this.tenancyRepo.findTenantById(tenantId),
      this.tenancyRepo.findOfficeById(tenantId, officeId),
      decision.membershipId
        ? this.tenancyRepo.findMembershipById(tenantId, decision.membershipId)
        : Promise.resolve(null),
    ]);

    if (!tenant || !office || office.status !== 'active' || !membership) {
      throw new NotFoundError('OFFICE_NOT_FOUND', 'Active office not found in this tenant');
    }

    const assignment = await this.tenancyRepo.findOfficeAssignmentByOfficeAndMembership(
      tenantId,
      officeId,
      membership.id,
    );

    const officeAdditionalMap =
      assignment && assignment.status === 'active'
        ? await this.tenancyRepo.listAdditionalRolesForOfficeAssignments(tenantId, [assignment.id])
        : new Map<string, readonly string[]>();

    const allRoles = await this.authzRepo.listRolesForTenant(tenantId, officeId);
    const rolesById = new Map(allRoles.map((r) => [r.id, r]));

    const officeRole =
      assignment && assignment.status === 'active' && assignment.roleId
        ? (rolesById.get(assignment.roleId) ?? null)
        : null;

    const officeAdditionalRoles =
      assignment && assignment.status === 'active'
        ? (officeAdditionalMap.get(assignment.id) ?? [])
            .map((id) => rolesById.get(id))
            .filter((r): r is NonNullable<typeof r> => Boolean(r))
        : [];

    const detail = await withUsablePermissions(
      this.authorizationEngine,
      buildOfficeWithRole({
        tenant,
        office,
        assignment,
        officeRole,
        officeAdditionalRoles,
      }),
    );
    const owner = await this.tenancyRepo.findActiveOfficeOwner(tenantId, officeId);
    return { ...detail, owner };
  }
}
