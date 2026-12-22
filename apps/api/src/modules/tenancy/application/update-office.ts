import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type {
  AuthorizationDecision,
  AuthzRepositoryPort,
  OfficeId,
  TenantId,
  TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import type { OfficeEntity, TenancyRepositoryPort } from '../domain/tenancy.js';
import { assertActorCanRestoreOfficeRoles } from './role-validation.js';

export class UpdateOfficeUseCase {
  constructor(
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
    private readonly membershipLookup: TenantScopeMembershipLookupPort,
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

      // Un-archiving gives back every role held through the office's assignments. Checked after the
      // update, because an archived office grants the actor no access; a refusal rolls it back.
      if (existing.status === 'archived' && updated.status === 'active') {
        const assignments = (
          await this.tenancyRepo.listOfficeAssignmentsByOffice(tenantId, existing.id, tx)
        ).filter((assignment) => assignment.status === 'active');
        const customRoles = await this.tenancyRepo.listAdditionalRolesForOfficeAssignments(
          tenantId,
          assignments.map((assignment) => assignment.id),
          tx,
        );
        await assertActorCanRestoreOfficeRoles({
          authzRepo: this.authzRepo,
          membershipLookup: this.membershipLookup,
          actorUserId: input.decision.actorUserId,
          actorMembershipId: input.decision.actorMembershipId,
          actorRoleKey: input.decision.roleKey,
          tenantId,
          officeId: existing.id,
          roleIds: [
            ...new Set(
              assignments.flatMap((assignment) => [
                ...(assignment.roleId ? [assignment.roleId] : []),
                ...(customRoles.get(assignment.id) ?? []),
              ]),
            ),
          ],
          tx,
        });
      }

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
