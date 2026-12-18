import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeId, TenantId } from '../../authz/index.js';

export interface PaginationInput {
  readonly page: number;
  readonly pageSize: number;
}

export interface PaginatedResult<T> {
  readonly items: readonly T[];
  readonly meta: {
    readonly page: number;
    readonly pageSize: number;
    readonly totalItems: number;
    readonly totalPages: number;
  };
}

export interface PlatformTenantSummaryRecord {
  readonly id: TenantId;
  readonly name: string;
  readonly slug: string;
  readonly status: 'active' | 'suspended';
  readonly memberCount: number;
  readonly officeCount: number;
  readonly ownerName: string;
  readonly planKey: string;
  readonly lifecycleStatus: 'active' | 'trial' | 'expired' | 'pending' | 'suspended' | 'cancelled';
  readonly createdAt: Date;
}

export interface PlatformTenantOfficeRecord {
  readonly id: OfficeId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly slug: string;
  readonly status: 'active' | 'archived';
  readonly location: string;
  readonly staffCount: number;
  readonly lifecycleStatus: 'active' | 'suspended' | 'archived';
  readonly createdAt: Date;
}

export interface PlatformSummaryRecord {
  readonly tenants: {
    readonly total: number;
    readonly active: number;
    readonly suspended: number;
  };
  readonly officeCount: number;
  readonly recentTenants: readonly {
    readonly id: TenantId;
    readonly name: string;
    readonly slug: string;
    readonly status: 'active' | 'suspended';
    readonly createdAt: Date;
  }[];
}

export interface PlatformTenantOversightPort {
  countAllTenants(): Promise<number>;
  getPlatformSummary(): Promise<PlatformSummaryRecord>;
  listAllTenantsWithStats(
    pagination: PaginationInput,
    ownerRoleId: string,
  ): Promise<PaginatedResult<PlatformTenantSummaryRecord>>;
  listTenantsByPlanKey(
    planKey: string,
    pagination: PaginationInput,
    ownerRoleId: string,
    tx?: TransactionContext,
  ): Promise<PaginatedResult<PlatformTenantSummaryRecord>>;
  countTenantsByPlanKeys(
    planKeys: readonly string[],
    tx?: TransactionContext,
  ): Promise<ReadonlyMap<string, number>>;
  reassignTenantsPlanKey(
    fromPlanKeys: readonly string[],
    toPlanKey: string,
    tx?: TransactionContext,
  ): Promise<number>;
  listTenantOfficesWithStats(
    tenantId: TenantId,
    pagination: PaginationInput,
  ): Promise<PaginatedResult<PlatformTenantOfficeRecord>>;
  findTenantById(
    tenantId: TenantId,
    tx?: TransactionContext,
  ): Promise<{
    readonly id: TenantId;
    readonly name: string;
    readonly slug: string;
    readonly status: 'active' | 'suspended';
    readonly createdAt: Date;
  } | null>;
  updateTenantStatus(
    input: { readonly tenantId: TenantId; readonly status: 'active' | 'suspended' },
    tx?: TransactionContext,
  ): Promise<{
    readonly id: TenantId;
    readonly name: string;
    readonly slug: string;
    readonly status: 'active' | 'suspended';
    readonly createdAt: Date;
  }>;
}
