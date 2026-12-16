import { SUBSCRIPTION_PLAN_ERROR_CODES } from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthorizationDecision } from '../../authz/index.js';
import type { PlatformTenantOversightPort } from '../domain/oversight.js';
import type { SubscriptionPlansRepositoryPort } from '../domain/subscription-plans.js';

export class DeleteSubscriptionPlanUseCase {
  constructor(
    private readonly plansRepo: SubscriptionPlansRepositoryPort,
    private readonly tenantOversight: PlatformTenantOversightPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<{ readonly kind: 'platform' }>;
    readonly planId: string;
    readonly reassignTo?: string;
  }): Promise<void> {
    await this.unitOfWork.execute(async (tx) => {
      await this.plansRepo.ensureBuiltInPlansSeeded(tx);
      const existing = await this.plansRepo.findPlanById(input.planId, tx);
      if (!existing) {
        throw new NotFoundError(
          SUBSCRIPTION_PLAN_ERROR_CODES.notFound,
          'Subscription plan not found',
        );
      }

      if (!existing.isCustom) {
        throw new ConflictError(
          SUBSCRIPTION_PLAN_ERROR_CODES.builtIn,
          'Built-in subscription plans cannot be deleted',
        );
      }

      const counts = await this.tenantOversight.countTenantsByPlanKeys([existing.key], tx);
      const tenantCount = counts.get(existing.key.toLowerCase()) ?? 0;

      if (tenantCount > 0 && !input.reassignTo) {
        throw new ConflictError(
          SUBSCRIPTION_PLAN_ERROR_CODES.inUse,
          `${tenantCount} tenants use this plan`,
          [
            {
              field: 'reassignTo',
              code: SUBSCRIPTION_PLAN_ERROR_CODES.inUse,
              message: `${tenantCount} tenants use this plan`,
            },
          ],
        );
      }

      if (input.reassignTo) {
        if (input.reassignTo.toLowerCase() === existing.id.toLowerCase()) {
          throw new ValidationError('Invalid reassignment target', [
            { field: 'reassignTo', message: 'Cannot reassign a plan to itself' },
          ]);
        }

        const target = await this.plansRepo.findPlanById(input.reassignTo, tx);
        if (!target) {
          throw new ValidationError('Invalid reassignment target', [
            { field: 'reassignTo', message: 'Target plan does not exist' },
          ]);
        }

        if (target.currency !== existing.currency) {
          throw new ValidationError('Invalid reassignment currency', [
            { field: 'reassignTo', message: `Choose a plan in ${existing.currency}` },
          ]);
        }

        if (tenantCount > 0) {
          await this.tenantOversight.reassignTenantsPlanKey([existing.key], target.key, tx);
        }
      }

      await this.plansRepo.deletePlan(existing.id, tx);

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId: null,
          scopeType: 'platform',
          action: 'DELETE_SUBSCRIPTION_PLAN',
          targetType: 'subscription_plan',
          targetId: existing.id,
          metadata: {
            key: existing.key,
            reassignedTo: input.reassignTo ?? null,
            reassignedTenantCount: tenantCount,
          },
        },
        tx,
      );
    });
  }
}
