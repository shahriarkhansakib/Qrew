import type { SubscriptionPlanDto } from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ValidationError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthorizationDecision } from '../../authz/index.js';
import type { PaginatedResult, PlatformTenantOversightPort } from '../domain/oversight.js';
import {
  BUILT_IN_PLANS,
  type SubscriptionPlansRepositoryPort,
} from '../domain/subscription-plans.js';
import { hydratePlanDtos } from './subscription-plan-helpers.js';

export class ResetSubscriptionPlansUseCase {
  constructor(
    private readonly plansRepo: SubscriptionPlansRepositoryPort,
    private readonly tenantOversight: PlatformTenantOversightPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<{ readonly kind: 'platform' }>;
  }): Promise<PaginatedResult<SubscriptionPlanDto>> {
    return this.unitOfWork.execute(async (tx) => {
      await this.plansRepo.ensureBuiltInPlansSeeded(tx);
      const customPlans = await this.plansRepo.listCustomPlans(tx);

      if (customPlans.length > 0) {
        const counts = await this.tenantOversight.countTenantsByPlanKeys(
          customPlans.map((plan) => plan.key),
          tx,
        );
        const nonUsdWithTenants = customPlans.find(
          (plan) => plan.currency !== 'USD' && (counts.get(plan.key.toLowerCase()) ?? 0) > 0,
        );
        if (nonUsdWithTenants) {
          throw new ValidationError('Cannot reset while non-USD custom plans have active tenants', [
            {
              field: 'currency',
              message: `Custom plan "${nonUsdWithTenants.name}" (${nonUsdWithTenants.currency}) has active tenants that cannot be reassigned to USD Enterprise`,
            },
          ]);
        }

        await this.tenantOversight.reassignTenantsPlanKey(
          customPlans.map((plan) => plan.key),
          'Enterprise',
          tx,
        );
        await this.plansRepo.deleteCustomPlans(tx);
      }

      await this.plansRepo.clearPopularPlans(undefined, tx);
      for (const seed of BUILT_IN_PLANS) {
        await this.plansRepo.restoreBuiltInPlan(seed, tx);
      }

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId: null,
          scopeType: 'platform',
          action: 'RESET_SUBSCRIPTION_PLANS',
          targetType: 'subscription_plan',
          targetId: 'built_in_catalog',
          metadata: {
            deletedCustomPlanCount: customPlans.length,
          },
        },
        tx,
      );

      const page = await this.plansRepo.listPlans({ page: 1, pageSize: 25 }, tx);
      const items = await hydratePlanDtos(page.items, this.tenantOversight, tx);
      return { items, meta: page.meta };
    });
  }
}
