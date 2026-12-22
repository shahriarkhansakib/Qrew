import type { AuditLogPort } from '../../../shared/audit.js';
import { NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type {
  AuthorizationDecision,
  AuthzRepositoryPort,
  OfficeId,
  TenantId,
} from '../../authz/index.js';
import type { TenancyRepositoryPort } from '../domain/tenancy.js';
import {
  assertMembershipActive,
  moveOfficeOwnership,
  type OfficeOwnershipResult,
} from './office-ownership.js';

/** The Tenant Owner sets the owner of any office, archived ones included, to any active person. */
export class AssignOfficeOwnerUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<{
      readonly kind: 'tenant';
      readonly tenantId: TenantId;
    }>;
    readonly officeId: OfficeId;
    readonly membershipId: string;
  }): Promise<OfficeOwnershipResult> {
    const { decision, officeId } = input;
    const tenantId = decision.scope.tenantId;

    return this.unitOfWork.execute(async (tx) => {
      // Serializes with every other path that changes an owner or a membership.
      await this.tenancyRepo.lockTenantForUpdate(tenantId, tx);
      const office = await this.tenancyRepo.findOfficeById(tenantId, officeId, tx);
      if (!office) {
        throw new NotFoundError('OFFICE_NOT_FOUND', 'Office not found in this tenant');
      }
      const target = await this.tenancyRepo.findMembershipById(tenantId, input.membershipId, tx);
      assertMembershipActive(target);

      return moveOfficeOwnership({
        tenancyRepo: this.tenancyRepo,
        authzRepo: this.authzRepo,
        auditLog: this.auditLog,
        decision,
        officeId,
        current: await this.tenancyRepo.findActiveOfficeOwner(tenantId, officeId, tx),
        target,
        tx,
      });
    });
  }
}
