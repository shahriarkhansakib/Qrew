import {
  SUBSCRIPTION_PLAN_ERROR_CODES,
  type SubscriptionPlanDto,
  type UpdateSubscriptionPlanRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { BadRequestError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthorizationDecision } from '../../authz/index.js';
import type { PlatformTenantOversightPort } from '../domain/oversight.js';
import type { SubscriptionPlansRepositoryPort } from '../domain/subscription-plans.js';
import {
  assertNoPlanNameOrKeyConflict,
  toSubscriptionPlanDto,
} from './subscription-plan-helpers.js';

export class UpdateSubscriptionPlanUseCase {
  constructor(
    private readonly plansRepo: SubscriptionPlansRepositoryPort,
    private readonly tenantOversight: PlatformTenantOversightPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<{ readonly kind: 'platform' }>;
    readonly planId: string;
    readonly body: UpdateSubscriptionPlanRequest;
  }): Promise<SubscriptionPlanDto> {
    return this.unitOfWork.execute(async (tx) => {
      await this.plansRepo.ensureBuiltInPlansSeeded(tx);
      const existing = await this.plansRepo.findPlanById(input.planId, tx);
      if (!existing) {
        throw new NotFoundError(
          SUBSCRIPTION_PLAN_ERROR_CODES.notFound,
          'Subscription plan not found',
        );
      }

      if (!existing.isCustom && (input.body.name !== undefined || input.body.key !== undefined)) {
        const details = [
          ...(input.body.name !== undefined
            ? [
                {
                  field: 'name',
                  code: SUBSCRIPTION_PLAN_ERROR_CODES.builtInImmutable,
                  message: 'Built-in plan name cannot be changed',
                },
              ]
            : []),
          ...(input.body.key !== undefined
            ? [
                {
                  field: 'key',
                  code: SUBSCRIPTION_PLAN_ERROR_CODES.builtInImmutable,
                  message: 'Built-in plan key cannot be changed',
                },
              ]
            : []),
        ];
        throw new BadRequestError(
          SUBSCRIPTION_PLAN_ERROR_CODES.builtInImmutable,
          'Built-in plan name and key cannot be changed',
          details,
        );
      }

      if (input.body.currency !== undefined && input.body.currency !== existing.currency) {
        const missingPrices = [
          ...(input.body.monthlyPriceMinor === undefined
            ? [
                {
                  field: 'monthlyPriceMinor',
                  message: `Send monthlyPriceMinor in ${input.body.currency}`,
                },
              ]
            : []),
          ...(input.body.annualPriceMinor === undefined
            ? [
                {
                  field: 'annualPriceMinor',
                  message: `Send annualPriceMinor in ${input.body.currency}`,
                },
              ]
            : []),
        ];
        if (missingPrices.length > 0) {
          throw new ValidationError(
            'Changing currency requires both monthlyPriceMinor and annualPriceMinor',
            missingPrices,
          );
        }
      }

      const nextName = input.body.name ?? existing.name;
      const nextKey = input.body.key ?? existing.key;
      if (input.body.name !== undefined || input.body.key !== undefined) {
        await assertNoPlanNameOrKeyConflict(
          this.plansRepo,
          { name: nextName, key: nextKey, excludePlanId: existing.id },
          tx,
        );
      }

      if (input.body.isPopular === true && !existing.isPopular) {
        await this.plansRepo.clearPopularPlans(existing.id, tx);
      }

      const updated = await this.plansRepo.updatePlan(
        existing.id,
        {
          ...(input.body.key !== undefined ? { key: input.body.key } : {}),
          ...(input.body.name !== undefined ? { name: input.body.name } : {}),
          ...(input.body.tagline !== undefined ? { tagline: input.body.tagline } : {}),
          ...(input.body.badge !== undefined ? { badge: input.body.badge } : {}),
          ...(input.body.accentColor !== undefined
            ? {
                accentColor: input.body.accentColor ? input.body.accentColor.toUpperCase() : null,
              }
            : {}),
          ...(input.body.currency !== undefined ? { currency: input.body.currency } : {}),
          ...(input.body.monthlyPriceMinor !== undefined
            ? { monthlyPriceMinor: input.body.monthlyPriceMinor }
            : {}),
          ...(input.body.annualPriceMinor !== undefined
            ? { annualPriceMinor: input.body.annualPriceMinor }
            : {}),
          ...(input.body.isPopular !== undefined ? { isPopular: input.body.isPopular } : {}),
          ...(input.body.auditRetention !== undefined
            ? { auditRetention: input.body.auditRetention }
            : {}),
          ...(input.body.supportSla !== undefined ? { supportSla: input.body.supportSla } : {}),
          ...(input.body.quotas !== undefined
            ? { quotas: { ...existing.quotas, ...input.body.quotas } }
            : {}),
          ...(input.body.entitlements !== undefined
            ? { entitlements: input.body.entitlements }
            : {}),
        },
        tx,
      );

      if (input.body.key !== undefined && input.body.key !== existing.key) {
        await this.tenantOversight.reassignTenantsPlanKey([existing.key], updated.key, tx);
      }

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId: null,
          scopeType: 'platform',
          action: 'UPDATE_SUBSCRIPTION_PLAN',
          targetType: 'subscription_plan',
          targetId: updated.id,
          metadata: {
            previousKey: existing.key,
            newKey: updated.key,
            currency: updated.currency,
          },
        },
        tx,
      );

      const counts = await this.tenantOversight.countTenantsByPlanKeys([updated.key], tx);
      return toSubscriptionPlanDto(updated, counts.get(updated.key.toLowerCase()) ?? 0);
    });
  }
}
