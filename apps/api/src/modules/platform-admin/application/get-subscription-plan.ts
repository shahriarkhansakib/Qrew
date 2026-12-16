import { SUBSCRIPTION_PLAN_ERROR_CODES, type SubscriptionPlanDto } from '@qrew/contracts';
import { NotFoundError } from '../../../shared/errors.js';
import type { PlatformTenantOversightPort } from '../domain/oversight.js';
import type { SubscriptionPlansRepositoryPort } from '../domain/subscription-plans.js';
import { toSubscriptionPlanDto } from './subscription-plan-helpers.js';

export class GetSubscriptionPlanUseCase {
  constructor(
    private readonly plansRepo: SubscriptionPlansRepositoryPort,
    private readonly tenantOversight: PlatformTenantOversightPort,
  ) {}

  async execute(planId: string): Promise<SubscriptionPlanDto> {
    await this.plansRepo.ensureBuiltInPlansSeeded();
    const plan = await this.plansRepo.findPlanById(planId);
    if (!plan) {
      throw new NotFoundError(
        SUBSCRIPTION_PLAN_ERROR_CODES.notFound,
        'Subscription plan not found',
      );
    }

    const counts = await this.tenantOversight.countTenantsByPlanKeys([plan.key]);
    return toSubscriptionPlanDto(plan, counts.get(plan.key.toLowerCase()) ?? 0);
  }
}
