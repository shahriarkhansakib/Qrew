import type { OfficeModuleKey } from '@qrew/contracts';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeId, TenantId } from '../../authz/index.js';

export interface OfficeModuleRef {
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}

export interface OfficeModuleRecord extends OfficeModuleRef {
  readonly moduleKey: OfficeModuleKey;
  readonly enabledAt: Date;
  readonly enabledBy: string | null;
}

export interface TenantModuleConfigRecord {
  readonly allowModuleToggle: boolean;
  readonly granted: readonly OfficeModuleKey[];
}

export interface OfficeModuleConfigRecord {
  readonly tenantGranted: readonly OfficeModuleKey[];
  readonly granted: readonly OfficeModuleKey[];
  readonly enabled: readonly OfficeModuleKey[];
}

export interface OfficeModuleRepositoryPort {
  listModules(
    office: OfficeModuleRef,
    tx?: TransactionContext,
  ): Promise<readonly OfficeModuleRecord[]>;
  isModuleEnabled(office: OfficeModuleRef, moduleKey: OfficeModuleKey): Promise<boolean>;
  grantTenantModule(
    input: {
      readonly tenantId: TenantId;
      readonly moduleKey: OfficeModuleKey;
      readonly grantedBy: string | null;
    },
    tx?: TransactionContext,
  ): Promise<void>;
  grantOfficeModule(
    input: OfficeModuleRef & {
      readonly moduleKey: OfficeModuleKey;
      readonly grantedBy: string | null;
    },
    tx?: TransactionContext,
  ): Promise<void>;
  /** `created` is false when the module was already enabled. */
  enableModule(
    input: OfficeModuleRef & {
      readonly moduleKey: OfficeModuleKey;
      readonly enabledBy: string | null;
    },
    tx?: TransactionContext,
  ): Promise<{ readonly record: OfficeModuleRecord; readonly created: boolean }>;
  /** Returns false when the module was not enabled. */
  disableModule(
    office: OfficeModuleRef,
    moduleKey: OfficeModuleKey,
    tx?: TransactionContext,
  ): Promise<boolean>;
  findTenantModuleConfig(
    tenantId: TenantId,
    tx?: TransactionContext,
  ): Promise<TenantModuleConfigRecord | null>;
  updateTenantAllowModuleToggle(
    tenantId: TenantId,
    allowModuleToggle: boolean,
    tx?: TransactionContext,
  ): Promise<void>;
  grantTenantModules(
    tenantId: TenantId,
    moduleKeys: readonly OfficeModuleKey[],
    grantedBy: string | null,
    tx?: TransactionContext,
  ): Promise<void>;
  revokeTenantModules(
    tenantId: TenantId,
    moduleKeys: readonly OfficeModuleKey[],
    tx?: TransactionContext,
  ): Promise<void>;
  findOfficeModuleConfig(
    office: OfficeModuleRef,
    tx?: TransactionContext,
  ): Promise<OfficeModuleConfigRecord | null>;
  grantOfficeModules(
    office: OfficeModuleRef,
    moduleKeys: readonly OfficeModuleKey[],
    grantedBy: string | null,
    tx?: TransactionContext,
  ): Promise<void>;
  revokeOfficeModules(
    office: OfficeModuleRef,
    moduleKeys: readonly OfficeModuleKey[],
    tx?: TransactionContext,
  ): Promise<void>;
  enableOfficeModules(
    office: OfficeModuleRef,
    moduleKeys: readonly OfficeModuleKey[],
    enabledBy: string | null,
    tx?: TransactionContext,
  ): Promise<readonly OfficeModuleKey[]>;
  disableOfficeModules(
    office: OfficeModuleRef,
    moduleKeys: readonly OfficeModuleKey[],
    tx?: TransactionContext,
  ): Promise<void>;
  isTenantModuleToggleAllowed(tenantId: TenantId, tx?: TransactionContext): Promise<boolean>;
  hasOfficeModuleGrant(
    office: OfficeModuleRef,
    moduleKey: OfficeModuleKey,
    tx?: TransactionContext,
  ): Promise<boolean>;
  lockTenant(tenantId: TenantId, tx: TransactionContext): Promise<boolean>;
  listOfficeGrantsForModules(
    tenantId: TenantId,
    moduleKeys: readonly OfficeModuleKey[],
    tx?: TransactionContext,
  ): Promise<readonly { readonly officeId: OfficeId; readonly moduleKey: OfficeModuleKey }[]>;
  isOfficeAdminRoleManagementEnabled(
    office: OfficeModuleRef,
    tx?: TransactionContext,
  ): Promise<boolean>;
  findOfficeAdminRoleManagement(
    office: OfficeModuleRef,
    tx?: TransactionContext,
  ): Promise<boolean | null>;
  listOfficeAdminRoleManagementByTenant(
    tenantId: TenantId,
  ): Promise<ReadonlyMap<OfficeId, boolean>>;
  updateOfficeAdminRoleManagement(
    office: OfficeModuleRef,
    enabled: boolean,
    tx?: TransactionContext,
  ): Promise<boolean>;
}
