import type { SubscriptionPlanDto } from '@qrew/contracts';
import type {
  PaginatedResult,
  PaginationInput,
  PlatformTenantOversightPort,
} from '../domain/oversight.js';
import type { SubscriptionPlansRepositoryPort } from '../domain/subscription-plans.js';
import { hydratePlanDtos } from './subscription-plan-helpers.js';

export class ListSubscriptionPlansUseCase {
  constructor(
    private readonly plansRepo: SubscriptionPlansRepositoryPort,
    private readonly tenantOversight: PlatformTenantOversightPort,
  ) {}

  async execute(pagination: PaginationInput): Promise<PaginatedResult<SubscriptionPlanDto>> {
    await this.plansRepo.ensureBuiltInPlansSeeded();
    const result = await this.plansRepo.listPlans(pagination);
    const items = await hydratePlanDtos(result.items, this.tenantOversight);
    return { items, meta: result.meta };
  }
}
