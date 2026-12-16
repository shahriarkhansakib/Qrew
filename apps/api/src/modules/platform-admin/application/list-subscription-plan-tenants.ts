import { SUBSCRIPTION_PLAN_ERROR_CODES } from '@qrew/contracts';
import { NotFoundError } from '../../../shared/errors.js';
import type { AuthzRepositoryPort } from '../../authz/index.js';
import type {
  PaginatedResult,
  PaginationInput,
  PlatformTenantOversightPort,
  PlatformTenantSummaryRecord,
} from '../domain/oversight.js';
import type { SubscriptionPlansRepositoryPort } from '../domain/subscription-plans.js';

export class ListSubscriptionPlanTenantsUseCase {
  constructor(
    private readonly plansRepo: SubscriptionPlansRepositoryPort,
    private readonly tenantOversight: PlatformTenantOversightPort,
    private readonly authzRepo: AuthzRepositoryPort,
  ) {}

  async execute(
    planId: string,
    pagination: PaginationInput,
  ): Promise<PaginatedResult<PlatformTenantSummaryRecord>> {
    await this.plansRepo.ensureBuiltInPlansSeeded();
    const plan = await this.plansRepo.findPlanById(planId);
    if (!plan) {
      throw new NotFoundError(
        SUBSCRIPTION_PLAN_ERROR_CODES.notFound,
        'Subscription plan not found',
      );
    }

    const systemRoles = await this.authzRepo.ensureSystemRolesSeeded();
    return this.tenantOversight.listTenantsByPlanKey(
      plan.key,
      pagination,
      systemRoles.tenant_owner,
    );
  }
}
