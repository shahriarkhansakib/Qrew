import { z } from 'zod';
import { createPaginatedResponseSchema, PaginationQuerySchema, UuidV7Schema } from './common.js';
import { Iso4217CurrencyCodeSchema, MinorAmountSchema } from './currency.js';
import { PlatformTenantListItemDtoSchema } from './platform.js';

export const SUBSCRIPTION_PLAN_ERROR_CODES = {
  notFound: 'PLAN_NOT_FOUND',
  nameTaken: 'PLAN_NAME_TAKEN',
  builtInImmutable: 'PLAN_BUILT_IN_IMMUTABLE',
  builtIn: 'PLAN_BUILT_IN',
  inUse: 'PLAN_IN_USE',
} as const;

export const PLAN_TEXT_LIMITS = {
  name: 80,
  key: 80,
  tagline: 160,
  badge: 40,
  auditRetention: 40,
  supportSla: 40,
  entitlementName: 80,
  entitlements: 50,
} as const;

export const PLAN_QUOTA_MAX = 1_000_000;

const QuotaSchema = z.int().min(1).max(PLAN_QUOTA_MAX);

export const PlanQuotasSchema = z.object({
  offices: QuotaSchema,
  staff: QuotaSchema,
  clients: QuotaSchema,
  storageGB: QuotaSchema,
  invoicesPerMonth: QuotaSchema,
});

export type PlanQuotas = z.infer<typeof PlanQuotasSchema>;

export const PlanEntitlementSchema = z.object({
  name: z.string().trim().min(1).max(PLAN_TEXT_LIMITS.entitlementName),
  included: z.boolean(),
});

export type PlanEntitlementDto = z.infer<typeof PlanEntitlementSchema>;

export const PlanAccentColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Expected a #RRGGBB colour');

export const SubscriptionPlanDtoSchema = z.object({
  id: UuidV7Schema,
  key: z.string(),
  name: z.string(),
  tagline: z.string(),
  badge: z.string(),
  accentColor: PlanAccentColorSchema.nullable(),
  currency: Iso4217CurrencyCodeSchema,
  monthlyPriceMinor: MinorAmountSchema,
  annualPriceMinor: MinorAmountSchema,
  isPopular: z.boolean(),
  isCustom: z.boolean(),
  auditRetention: z.string(),
  supportSla: z.string(),
  quotas: PlanQuotasSchema,
  entitlements: z.array(PlanEntitlementSchema),
  tenantCount: z.int().min(0),
});

export type SubscriptionPlanDto = z.infer<typeof SubscriptionPlanDtoSchema>;

function noDuplicateEntitlements(
  entitlements: PlanEntitlementDto[] | undefined,
  ctx: z.RefinementCtx,
): void {
  if (!entitlements) return;
  const seen = new Set<string>();
  entitlements.forEach((entitlement, index) => {
    const name = entitlement.name.toLowerCase();
    if (seen.has(name)) {
      ctx.addIssue({
        code: 'custom',
        path: ['entitlements', index, 'name'],
        message: 'This feature is already in the list',
      });
    }
    seen.add(name);
  });
}

const planWriteFields = {
  name: z.string().trim().min(1).max(PLAN_TEXT_LIMITS.name),
  key: z.string().trim().min(1).max(PLAN_TEXT_LIMITS.key),
  tagline: z.string().trim().max(PLAN_TEXT_LIMITS.tagline),
  badge: z.string().trim().max(PLAN_TEXT_LIMITS.badge),
  accentColor: PlanAccentColorSchema.nullable(),
  currency: Iso4217CurrencyCodeSchema,
  monthlyPriceMinor: MinorAmountSchema,
  annualPriceMinor: MinorAmountSchema,
  isPopular: z.boolean(),
  auditRetention: z.string().trim().max(PLAN_TEXT_LIMITS.auditRetention),
  supportSla: z.string().trim().max(PLAN_TEXT_LIMITS.supportSla),
  quotas: PlanQuotasSchema.partial().strict(),
  entitlements: z.array(PlanEntitlementSchema).max(PLAN_TEXT_LIMITS.entitlements),
};

export const CreateSubscriptionPlanRequestSchema = z
  .object({
    name: planWriteFields.name,
    key: planWriteFields.key.optional(),
    tagline: planWriteFields.tagline.optional(),
    badge: planWriteFields.badge.optional(),
    accentColor: planWriteFields.accentColor.optional(),
    currency: planWriteFields.currency,
    monthlyPriceMinor: planWriteFields.monthlyPriceMinor,
    annualPriceMinor: planWriteFields.annualPriceMinor,
    isPopular: planWriteFields.isPopular.optional(),
    auditRetention: planWriteFields.auditRetention.optional(),
    supportSla: planWriteFields.supportSla.optional(),
    quotas: planWriteFields.quotas.optional(),
    entitlements: planWriteFields.entitlements.optional(),
  })
  .strict()
  .superRefine((body, ctx) => noDuplicateEntitlements(body.entitlements, ctx));

export type CreateSubscriptionPlanRequest = z.infer<typeof CreateSubscriptionPlanRequestSchema>;

export const UpdateSubscriptionPlanRequestSchema = z
  .object(planWriteFields)
  .partial()
  .strict()
  .superRefine((body, ctx) => {
    if (Object.keys(body).length === 0) {
      ctx.addIssue({ code: 'custom', path: [], message: 'Send at least one field to change' });
    }
    noDuplicateEntitlements(body.entitlements, ctx);
  });

export type UpdateSubscriptionPlanRequest = z.infer<typeof UpdateSubscriptionPlanRequestSchema>;

export const SubscriptionPlanParamsSchema = z.object({
  planId: UuidV7Schema,
});

export const SubscriptionPlanListQuerySchema = PaginationQuerySchema;

export type SubscriptionPlanListQuery = z.infer<typeof SubscriptionPlanListQuerySchema>;

export const SubscriptionPlanListResponseSchema =
  createPaginatedResponseSchema(SubscriptionPlanDtoSchema);

export type SubscriptionPlanListResponse = z.infer<typeof SubscriptionPlanListResponseSchema>;

export const DeleteSubscriptionPlanQuerySchema = z.object({
  reassignTo: UuidV7Schema.optional(),
});

export const SubscriptionPlanTenantListResponseSchema = createPaginatedResponseSchema(
  PlatformTenantListItemDtoSchema,
);

export type SubscriptionPlanTenantListResponse = z.infer<
  typeof SubscriptionPlanTenantListResponseSchema
>;
