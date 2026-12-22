import type { PublicHostDto, TenantBrandUpdate } from '@qrew/contracts';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { TenantId } from '../../authz/index.js';

export type ClientDomainStatus = 'pending' | 'active' | 'removed';

export interface ClientDomainRecord {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly tenantSlug: string;
  readonly hostname: string;
  readonly status: ClientDomainStatus;
  readonly isPrimary: boolean;
  readonly lastCheckResult: string | null;
  readonly lastCheckedAt: Date | null;
}

export interface ClientDomainRepositoryPort {
  findByHostname(hostname: string, tx?: TransactionContext): Promise<ClientDomainRecord | null>;
  list(): Promise<readonly ClientDomainRecord[]>;
  /** `false` when the hostname already has a row. */
  insertPending(
    input: { readonly tenantId: TenantId; readonly hostname: string },
    tx?: TransactionContext,
  ): Promise<boolean>;
  /** Gives a removed hostname to a tenant as `pending`; `false` when the row is not removed. */
  reusePending(
    input: { readonly tenantId: TenantId; readonly hostname: string },
    tx?: TransactionContext,
  ): Promise<boolean>;
  /**
   * Stores a check outcome, activating on `passed`. `false` when the row was removed or moved to
   * another tenant while the check ran.
   */
  recordCheck(
    input: {
      readonly id: string;
      readonly tenantId: TenantId;
      readonly passed: boolean;
      readonly result: string;
      readonly checkedAt: Date;
    },
    tx?: TransactionContext,
  ): Promise<boolean>;
  /** Moves the tenant's primary flag to an active row; `false` when the row is not active. */
  setPrimary(
    input: { readonly tenantId: TenantId; readonly id: string },
    tx: TransactionContext,
  ): Promise<boolean>;
  /** `false` when the row is already removed or has moved to another tenant. */
  markRemoved(
    input: { readonly tenantId: TenantId; readonly id: string },
    tx?: TransactionContext,
  ): Promise<boolean>;
  listActiveHostnames(): Promise<readonly string[]>;
  isActiveHostname(hostname: string): Promise<boolean>;
  /** `null` unless the hostname is active. */
  findPublicHost(hostname: string): Promise<PublicHostDto | null>;
  findPrimaryHostname(tenantId: TenantId): Promise<string | null>;
  updateBrand(tenantId: TenantId, brand: TenantBrandUpdate, tx?: TransactionContext): Promise<void>;
}

export type DomainProbeResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

/** Proves that a hostname reaches the app's hosting over valid HTTPS. */
export interface DomainProbePort {
  probe(hostname: string): Promise<DomainProbeResult>;
}
