import type { Iso4217CurrencyCode, PlanEntitlementDto, PlanQuotas } from '@qrew/contracts';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { PaginatedResult, PaginationInput } from './oversight.js';

export interface SubscriptionPlanRecord {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly tagline: string;
  readonly badge: string;
  readonly accentColor: string | null;
  readonly currency: Iso4217CurrencyCode;
  readonly monthlyPriceMinor: number;
  readonly annualPriceMinor: number;
  readonly isPopular: boolean;
  readonly isCustom: boolean;
  readonly auditRetention: string;
  readonly supportSla: string;
  readonly quotas: PlanQuotas;
  readonly entitlements: readonly PlanEntitlementDto[];
  readonly sortOrder: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface BuiltInPlanSeed {
  readonly key: string;
  readonly name: string;
  readonly tagline: string;
  readonly badge: string;
  readonly accentColor: string | null;
  readonly currency: Iso4217CurrencyCode;
  readonly monthlyPriceMinor: number;
  readonly annualPriceMinor: number;
  readonly isPopular: boolean;
  readonly auditRetention: string;
  readonly supportSla: string;
  readonly quotas: PlanQuotas;
  readonly entitlements: readonly PlanEntitlementDto[];
  readonly sortOrder: number;
}

export const DEFAULT_CUSTOM_QUOTAS: PlanQuotas = {
  offices: 10,
  staff: 50,
  clients: 500,
  storageGB: 250,
  invoicesPerMonth: 2500,
};

export const DEFAULT_PLAN_AUDIT_RETENTION = '1 Year';
export const DEFAULT_PLAN_SUPPORT_SLA = '4h Priority';

export const BASELINE_ENTITLEMENT_NAMES: readonly string[] = [
  'Up to 2 Regional Offices',
  '10 Staff Seats & RBAC',
  'Standard Invoice Templates (up to 3)',
  'Operational Files Management (15 GB)',
  'Standard Email & Ticket Support (24h)',
  '30-Day Audit Trail Log Retention',
  'Advanced Dynamic Formula Invoicing',
  'Multi-Currency & Real-Time FX Conversion',
  'Custom RBAC Role Matrix Builder',
  'REST API & Webhooks Access',
  'Custom Domain & Tenant White-labeling',
  'Dedicated Account Manager & 99.99% SLA',
];

export const BASELINE_ENTITLEMENTS: readonly PlanEntitlementDto[] = BASELINE_ENTITLEMENT_NAMES.map(
  (name) => ({ name, included: false }),
);

export const BUILT_IN_PLANS: readonly BuiltInPlanSeed[] = [
  {
    key: 'Starter',
    name: 'Starter',
    tagline: 'Ideal for small offices, individual freight operators, and pilot deployments.',
    badge: '',
    accentColor: null,
    currency: 'USD',
    monthlyPriceMinor: 4900,
    annualPriceMinor: 3900,
    isPopular: false,
    auditRetention: '30 Days',
    supportSla: '24h Standard',
    quotas: {
      offices: 2,
      staff: 10,
      clients: 50,
      storageGB: 15,
      invoicesPerMonth: 200,
    },
    entitlements: [
      { name: 'Up to 2 Regional Offices', included: true },
      { name: '10 Staff Seats & RBAC', included: true },
      { name: 'Standard Invoice Templates (up to 3)', included: true },
      { name: 'Operational Files Management (15 GB)', included: true },
      { name: 'Standard Email & Ticket Support (24h)', included: true },
      { name: '30-Day Audit Trail Log Retention', included: true },
      { name: 'Advanced Dynamic Formula Invoicing', included: false },
      { name: 'Multi-Currency & Real-Time FX Conversion', included: false },
      { name: 'Custom RBAC Role Matrix Builder', included: false },
      { name: 'REST API & Webhooks Access', included: false },
      { name: 'Custom Domain & Tenant White-labeling', included: false },
      { name: 'Dedicated Account Manager & 99.99% SLA', included: false },
    ],
    sortOrder: 1,
  },
  {
    key: 'Standard',
    name: 'Standard',
    tagline: 'Designed for growing logistics firms scaling multi-office regional operations.',
    badge: '',
    accentColor: null,
    currency: 'USD',
    monthlyPriceMinor: 14900,
    annualPriceMinor: 11900,
    isPopular: false,
    auditRetention: '90 Days',
    supportSla: '8h Priority',
    quotas: {
      offices: 6,
      staff: 35,
      clients: 250,
      storageGB: 100,
      invoicesPerMonth: 1500,
    },
    entitlements: [
      { name: 'Up to 6 Regional Offices', included: true },
      { name: '35 Staff Seats with Granular Permissions', included: true },
      { name: 'Standard & Sectioned Invoice Templates', included: true },
      { name: 'Operational Files & Cargo Manifests (100 GB)', included: true },
      { name: 'Priority Support (8-hour SLA response)', included: true },
      { name: '90-Day Audit Trail Log Retention', included: true },
      { name: 'Advanced Dynamic Formula Invoicing', included: true },
      { name: 'Multi-Currency & Real-Time FX Conversion', included: true },
      { name: 'Custom RBAC Role Matrix Builder', included: false },
      { name: 'REST API & Webhooks Access', included: false },
      { name: 'Custom Domain & Tenant White-labeling', included: false },
      { name: 'Dedicated Account Manager & 99.99% SLA', included: false },
    ],
    sortOrder: 2,
  },
  {
    key: 'Professional',
    name: 'Professional',
    tagline: 'Full operational suite for established commercial maritime & freight carriers.',
    badge: 'Most Popular',
    accentColor: null,
    currency: 'USD',
    monthlyPriceMinor: 34900,
    annualPriceMinor: 27900,
    isPopular: true,
    auditRetention: '1 Year',
    supportSla: '2h Priority',
    quotas: {
      offices: 20,
      staff: 120,
      clients: 1500,
      storageGB: 500,
      invoicesPerMonth: 8000,
    },
    entitlements: [
      { name: 'Up to 20 Regional Offices & Port Depots', included: true },
      { name: '120 Staff Seats with Custom Role Matrices', included: true },
      { name: 'Unlimited Custom Formula Invoice Templates', included: true },
      { name: 'Operational Files & Customs Archive (500 GB)', included: true },
      { name: 'Expedited 24/7 Priority Support (2h response)', included: true },
      { name: '1-Year Comprehensive Immutable Audit Trail', included: true },
      { name: 'Advanced Dynamic Formula Invoicing', included: true },
      { name: 'Multi-Currency & Real-Time FX Conversion', included: true },
      { name: 'Custom RBAC Role Matrix Builder', included: true },
      { name: 'REST API & Automated Webhooks Integration', included: true },
      { name: 'Custom Domain & Tenant White-labeling', included: false },
      { name: 'Dedicated Account Manager & 99.99% SLA', included: false },
    ],
    sortOrder: 3,
  },
  {
    key: 'Enterprise',
    name: 'Enterprise',
    tagline: 'Bespoke infrastructure, dedicated cluster compliance, and enterprise SLAs.',
    badge: 'Enterprise Grade',
    accentColor: null,
    currency: 'USD',
    monthlyPriceMinor: 89900,
    annualPriceMinor: 71900,
    isPopular: false,
    auditRetention: 'Unlimited',
    supportSla: '15m Dedicated',
    quotas: {
      offices: 999,
      staff: 9999,
      clients: 99999,
      storageGB: 5000,
      invoicesPerMonth: 99999,
    },
    entitlements: [
      { name: 'Unlimited Regional Offices, Depots & Terminals', included: true },
      { name: 'Unlimited Staff Seats & Global SSO (SAML/Okta)', included: true },
      { name: 'Unlimited Custom Invoicing & Automated Billing Runs', included: true },
      { name: 'Dedicated Secure Cloud Storage (5+ TB)', included: true },
      { name: 'Dedicated Technical Account Manager & 15m SLA', included: true },
      { name: 'Unlimited Immutable Audit Log & Compliance Vault', included: true },
      { name: 'Advanced Dynamic Formula Invoicing', included: true },
      { name: 'Multi-Currency & Real-Time FX Conversion', included: true },
      { name: 'Custom RBAC Role Matrix Builder', included: true },
      { name: 'Full REST API & High-Throughput Event Streams', included: true },
      { name: 'Custom Domain, SSL & Tenant White-labeling', included: true },
      { name: '99.99% Uptime SLA & Custom DPA/ISO Contracts', included: true },
    ],
    sortOrder: 4,
  },
];

export interface CreateSubscriptionPlanRecordInput {
  readonly key: string;
  readonly name: string;
  readonly tagline: string;
  readonly badge: string;
  readonly accentColor: string | null;
  readonly currency: Iso4217CurrencyCode;
  readonly monthlyPriceMinor: number;
  readonly annualPriceMinor: number;
  readonly isPopular: boolean;
  readonly auditRetention: string;
  readonly supportSla: string;
  readonly quotas: PlanQuotas;
  readonly entitlements: readonly PlanEntitlementDto[];
}

export interface UpdateSubscriptionPlanRecordPatch {
  readonly key?: string;
  readonly name?: string;
  readonly tagline?: string;
  readonly badge?: string;
  readonly accentColor?: string | null;
  readonly currency?: Iso4217CurrencyCode;
  readonly monthlyPriceMinor?: number;
  readonly annualPriceMinor?: number;
  readonly isPopular?: boolean;
  readonly auditRetention?: string;
  readonly supportSla?: string;
  readonly quotas?: PlanQuotas;
  readonly entitlements?: readonly PlanEntitlementDto[];
}

export interface SubscriptionPlansRepositoryPort {
  ensureBuiltInPlansSeeded(tx?: TransactionContext): Promise<void>;
  listPlans(
    pagination: PaginationInput,
    tx?: TransactionContext,
  ): Promise<PaginatedResult<SubscriptionPlanRecord>>;
  findPlanById(planId: string, tx?: TransactionContext): Promise<SubscriptionPlanRecord | null>;
  findNameAndKeyConflicts(
    input: { readonly name: string; readonly key: string; readonly excludePlanId?: string },
    tx?: TransactionContext,
  ): Promise<readonly ('name' | 'key')[]>;
  clearPopularPlans(excludePlanId?: string, tx?: TransactionContext): Promise<void>;
  insertPlan(
    input: CreateSubscriptionPlanRecordInput,
    tx?: TransactionContext,
  ): Promise<SubscriptionPlanRecord>;
  updatePlan(
    planId: string,
    patch: UpdateSubscriptionPlanRecordPatch,
    tx?: TransactionContext,
  ): Promise<SubscriptionPlanRecord>;
  deletePlan(planId: string, tx?: TransactionContext): Promise<void>;
  listCustomPlans(tx?: TransactionContext): Promise<readonly SubscriptionPlanRecord[]>;
  deleteCustomPlans(tx?: TransactionContext): Promise<void>;
  restoreBuiltInPlan(seed: BuiltInPlanSeed, tx?: TransactionContext): Promise<void>;
}
