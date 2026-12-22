import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthorizationDecision, OfficeId, TenantId } from '../../authz/index.js';
import type { OfficeEntity, TenancyRepositoryPort } from '../domain/tenancy.js';

export class UpdateOfficeUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<
      | { readonly kind: 'tenant'; readonly tenantId: TenantId }
      | { readonly kind: 'office'; readonly tenantId: TenantId; readonly officeId: OfficeId }
    >;
    readonly officeId: OfficeId;
    readonly name?: string;
    readonly slug?: string;
    readonly status?: 'active' | 'archived';
  }): Promise<OfficeEntity> {
    const tenantId = input.decision.scope.tenantId;
    const normalizedSlug = input.slug !== undefined ? input.slug.trim().toLowerCase() : undefined;
    const trimmedName = input.name !== undefined ? input.name.trim() : undefined;

    // Archiving and un-archiving are owner-only, whatever permissions a custom role holds.
    if (input.status !== undefined && input.decision.roleKey !== 'tenant_owner') {
      throw new ForbiddenError(
        'OFFICE_ARCHIVE_OWNER_ONLY',
        'Only the Tenant Owner can archive or restore an office',
      );
    }

    return this.unitOfWork.execute(async (tx) => {
      const existing = await this.tenancyRepo.findOfficeById(tenantId, input.officeId, tx);
      if (!existing) {
        throw new NotFoundError('OFFICE_NOT_FOUND', 'Office not found in this tenant');
      }

      if (normalizedSlug && normalizedSlug !== existing.slug) {
        const duplicate = await this.tenancyRepo.findOfficeBySlug(tenantId, normalizedSlug, tx);
        if (duplicate && duplicate.id !== existing.id) {
          throw new ConflictError(
            'OFFICE_SLUG_TAKEN',
            `Office slug '${normalizedSlug}' already exists in this tenant`,
          );
        }
      }

      const updated = await this.tenancyRepo.updateOffice(
        {
          tenantId,
          officeId: existing.id,
          name: trimmedName,
          slug: normalizedSlug,
          status: input.status,
        },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId,
          officeId: updated.id,
          scopeType: 'office',
          action: 'office.updated',
          targetType: 'office',
          targetId: updated.id,
          metadata: {
            actorKind: input.decision.actorKind,
            actorMembershipId: input.decision.actorMembershipId,
            actorEmail: input.decision.actorEmail,
            actorName: input.decision.actorName,
            previousName: existing.name,
            newName: updated.name,
            previousSlug: existing.slug,
            newSlug: updated.slug,
            previousStatus: existing.status,
            newStatus: updated.status,
          },
        },
        tx,
      );

      return updated;
    });
  }
}
