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

export interface OfficeModuleRepositoryPort {
  listModules(office: OfficeModuleRef): Promise<readonly OfficeModuleRecord[]>;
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
}
