import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { TenantId } from '../../authz/index.js';

export interface PlatformTenantSummaryRecord {
  readonly id: TenantId;
  readonly name: string;
  readonly slug: string;
  readonly status: 'active' | 'suspended';
  readonly memberCount: number;
  readonly officeCount: number;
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
  listAllTenantsWithStats(): Promise<readonly PlatformTenantSummaryRecord[]>;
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
