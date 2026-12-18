import { SUBSCRIPTION_PLAN_ERROR_CODES, type SubscriptionPlanDto } from '@qrew/contracts';
import { ConflictError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { PlatformTenantOversightPort } from '../domain/oversight.js';
import type {
  SubscriptionPlanRecord,
  SubscriptionPlansRepositoryPort,
} from '../domain/subscription-plans.js';

export function toSubscriptionPlanDto(
  plan: SubscriptionPlanRecord,
  tenantCount: number,
): SubscriptionPlanDto {
  return {
    id: plan.id,
    key: plan.key,
    name: plan.name,
    tagline: plan.tagline,
    badge: plan.badge,
    accentColor: plan.accentColor ? plan.accentColor.toUpperCase() : null,
    currency: plan.currency,
    monthlyPriceMinor: plan.monthlyPriceMinor,
    annualPriceMinor: plan.annualPriceMinor,
    isPopular: plan.isPopular,
    isCustom: plan.isCustom,
    auditRetention: plan.auditRetention,
    supportSla: plan.supportSla,
    quotas: plan.quotas,
    entitlements: [...plan.entitlements],
    tenantCount,
  };
}

export async function hydratePlanDtos(
  plans: readonly SubscriptionPlanRecord[],
  tenantOversight: PlatformTenantOversightPort,
  tx?: TransactionContext,
): Promise<SubscriptionPlanDto[]> {
  if (plans.length === 0) return [];
  const counts = await tenantOversight.countTenantsByPlanKeys(
    plans.map((plan) => plan.key),
    tx,
  );
  return plans.map((plan) => toSubscriptionPlanDto(plan, counts.get(plan.key.toLowerCase()) ?? 0));
}

export async function assertNoPlanNameOrKeyConflict(
  plansRepo: SubscriptionPlansRepositoryPort,
  input: { readonly name: string; readonly key: string; readonly excludePlanId?: string },
  tx?: TransactionContext,
): Promise<void> {
  const conflicts = await plansRepo.findNameAndKeyConflicts(input, tx);
  if (conflicts.length === 0) return;

  const details = conflicts.map((field) => ({
    field,
    code: SUBSCRIPTION_PLAN_ERROR_CODES.nameTaken,
    message:
      field === 'name'
        ? `A plan named "${input.name}" already exists`
        : `A plan with the key "${input.key}" already exists`,
  }));

  throw new ConflictError(
    SUBSCRIPTION_PLAN_ERROR_CODES.nameTaken,
    details[0]?.message ?? 'Plan name already in use',
    details,
  );
}
