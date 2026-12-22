import type { AuditLogPort } from '../../../shared/audit.js';
import { ForbiddenError, NotFoundError } from '../../../shared/errors.js';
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

/** The Office Owner, or the Tenant Owner, moves ownership to an active member of the office. */
export class TransferOfficeOwnershipUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<
      | { readonly kind: 'tenant'; readonly tenantId: TenantId }
      | { readonly kind: 'office'; readonly tenantId: TenantId; readonly officeId: OfficeId }
    >;
    readonly officeId: OfficeId;
    readonly targetMembershipId: string;
  }): Promise<OfficeOwnershipResult> {
    const { decision, officeId } = input;
    const tenantId = decision.scope.tenantId;

    return this.unitOfWork.execute(async (tx) => {
      await this.tenancyRepo.lockTenantForUpdate(tenantId, tx);
      const office = await this.tenancyRepo.findOfficeById(tenantId, officeId, tx);
      if (office?.status !== 'active') {
        throw new NotFoundError('OFFICE_NOT_FOUND', 'Active office not found in this tenant');
      }

      // Read again under the lock: a concurrent transfer may have moved ownership already.
      const current = await this.tenancyRepo.findActiveOfficeOwner(tenantId, officeId, tx);
      if (decision.scope.kind === 'office' && current?.membershipId !== decision.membershipId) {
        throw new ForbiddenError(
          'OWNER_TRANSFER_FORBIDDEN',
          'Only the Office Owner or the Tenant Owner can transfer office ownership',
        );
      }

      const target = await this.tenancyRepo.findMembershipById(
        tenantId,
        input.targetMembershipId,
        tx,
      );
      assertMembershipActive(target);
      const assignment = await this.tenancyRepo.findOfficeAssignmentByOfficeAndMembership(
        tenantId,
        officeId,
        target.id,
        tx,
      );
      if (assignment?.status !== 'active') {
        throw new NotFoundError(
          'OFFICE_ASSIGNMENT_NOT_FOUND',
          'The new owner must be an active member of this office',
        );
      }

      return moveOfficeOwnership({
        tenancyRepo: this.tenancyRepo,
        authzRepo: this.authzRepo,
        auditLog: this.auditLog,
        decision,
        officeId,
        current,
        target,
        tx,
      });
    });
  }
}
