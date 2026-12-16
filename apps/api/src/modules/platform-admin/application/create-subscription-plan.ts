import type { CreateSubscriptionPlanRequest, SubscriptionPlanDto } from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthorizationDecision } from '../../authz/index.js';
import {
  BASELINE_ENTITLEMENTS,
  DEFAULT_CUSTOM_QUOTAS,
  DEFAULT_PLAN_AUDIT_RETENTION,
  DEFAULT_PLAN_SUPPORT_SLA,
  type SubscriptionPlansRepositoryPort,
} from '../domain/subscription-plans.js';
import {
  assertNoPlanNameOrKeyConflict,
  toSubscriptionPlanDto,
} from './subscription-plan-helpers.js';

export class CreateSubscriptionPlanUseCase {
  constructor(
    private readonly plansRepo: SubscriptionPlansRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: AuthorizationDecision<{ readonly kind: 'platform' }>;
    readonly body: CreateSubscriptionPlanRequest;
  }): Promise<SubscriptionPlanDto> {
    return this.unitOfWork.execute(async (tx) => {
      await this.plansRepo.ensureBuiltInPlansSeeded(tx);
      const key = input.body.key ?? input.body.name;
      await assertNoPlanNameOrKeyConflict(this.plansRepo, { name: input.body.name, key }, tx);

      const isPopular = input.body.isPopular ?? false;
      if (isPopular) {
        await this.plansRepo.clearPopularPlans(undefined, tx);
      }

      const created = await this.plansRepo.insertPlan(
        {
          key,
          name: input.body.name,
          tagline: input.body.tagline ?? '',
          badge: input.body.badge ?? '',
          accentColor: input.body.accentColor ? input.body.accentColor.toUpperCase() : null,
          currency: input.body.currency,
          monthlyPriceMinor: input.body.monthlyPriceMinor,
          annualPriceMinor: input.body.annualPriceMinor,
          isPopular,
          auditRetention: input.body.auditRetention ?? DEFAULT_PLAN_AUDIT_RETENTION,
          supportSla: input.body.supportSla ?? DEFAULT_PLAN_SUPPORT_SLA,
          quotas: { ...DEFAULT_CUSTOM_QUOTAS, ...input.body.quotas },
          entitlements:
            input.body.entitlements && input.body.entitlements.length > 0
              ? input.body.entitlements
              : BASELINE_ENTITLEMENTS,
        },
        tx,
      );

      await this.auditLog.record(
        {
          actorUserId: input.decision.actorUserId,
          tenantId: null,
          scopeType: 'platform',
          action: 'CREATE_SUBSCRIPTION_PLAN',
          targetType: 'subscription_plan',
          targetId: created.id,
          metadata: {
            key: created.key,
            name: created.name,
            currency: created.currency,
          },
        },
        tx,
      );

      return toSubscriptionPlanDto(created, 0);
    });
  }
}
