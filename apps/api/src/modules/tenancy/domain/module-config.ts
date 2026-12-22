import type { ModuleSectionKey, OfficeModuleKey } from '@qrew/contracts';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeId, TenantId } from '../../authz/index.js';
import type { OfficeModuleRef } from './office-modules.js';

export interface OfficeModuleConfigEntry {
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
  readonly moduleKey: OfficeModuleKey;
  readonly config: Record<string, unknown>;
  readonly version: number;
  readonly updatedAt: Date;
  readonly updatedBy: string | null;
}

export interface OfficeModuleSectionSwitchEntry {
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
  readonly moduleKey: OfficeModuleKey;
  readonly sections: Partial<Record<ModuleSectionKey, boolean>>;
  readonly version: number;
  readonly updatedAt: Date;
  readonly updatedBy: string | null;
}

/** Shared gate for every client setup write: checks office_config, module, and section switch. */
export interface OfficeSectionAccessPort {
  assertSectionEditable(
    office: { readonly tenantId: string; readonly officeId: string },
    moduleKey: OfficeModuleKey,
    section: ModuleSectionKey,
    tx?: TransactionContext,
  ): Promise<void>;
}

export interface TenantLabelsRecord {
  readonly tenantId: TenantId;
  readonly labels: Record<string, Record<string, string>>;
  readonly terms: Record<string, { singular: string; plural: string }>;
  readonly version: number;
  readonly updatedAt: Date;
  readonly updatedBy: string | null;
}

/** Slim read-only port for other modules (e.g. `modules/commerce`) to read an office's module config. */
export interface OfficeModuleConfigReaderPort {
  findModuleConfig(
    office: OfficeModuleRef,
    moduleKey: OfficeModuleKey,
    tx?: TransactionContext,
  ): Promise<OfficeModuleConfigEntry | null>;
}

export interface ModuleConfigRepositoryPort extends OfficeModuleConfigReaderPort {
  listOfficeModuleConfigs(
    office: OfficeModuleRef,
    tx?: TransactionContext,
  ): Promise<readonly OfficeModuleConfigEntry[]>;
  upsertOfficeModuleConfig(
    input: OfficeModuleRef & {
      readonly moduleKey: OfficeModuleKey;
      readonly expectedVersion: number;
      readonly config: Record<string, unknown>;
      readonly updatedBy: string | null;
    },
    tx: TransactionContext,
  ): Promise<OfficeModuleConfigEntry>;
  findSectionSwitches(
    office: OfficeModuleRef,
    moduleKey: OfficeModuleKey,
    tx?: TransactionContext,
  ): Promise<OfficeModuleSectionSwitchEntry | null>;
  listSectionSwitches(
    office: OfficeModuleRef,
    tx?: TransactionContext,
  ): Promise<readonly OfficeModuleSectionSwitchEntry[]>;
  upsertSectionSwitches(
    input: OfficeModuleRef & {
      readonly moduleKey: OfficeModuleKey;
      readonly expectedVersion: number;
      readonly sections: Partial<Record<ModuleSectionKey, boolean>>;
      readonly updatedBy: string | null;
    },
    tx: TransactionContext,
  ): Promise<OfficeModuleSectionSwitchEntry>;
  findTenantLabels(tenantId: TenantId, tx?: TransactionContext): Promise<TenantLabelsRecord | null>;
  upsertTenantLabels(
    input: {
      readonly tenantId: TenantId;
      readonly expectedVersion: number;
      readonly labels: Record<string, Record<string, string>>;
      /** Replaces the stored structure words; `undefined` keeps them. */
      readonly terms?: Record<string, { singular: string; plural: string }>;
      readonly updatedBy: string | null;
    },
    tx: TransactionContext,
  ): Promise<TenantLabelsRecord>;
}
