import type { CustomFieldEntity, CustomFieldType, OfficeModuleKey } from '@qrew/contracts';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeId, TenantId } from '../../authz/index.js';

export interface OfficeRef {
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}

export interface OfficeModuleRecord extends OfficeRef {
  readonly moduleKey: OfficeModuleKey;
  readonly enabledAt: Date;
  readonly enabledBy: string | null;
}

export interface FieldDefinitionRecord extends OfficeRef {
  readonly id: string;
  readonly entity: CustomFieldEntity;
  readonly key: string;
  readonly label: string;
  readonly type: CustomFieldType;
  readonly required: boolean;
  readonly options: readonly string[];
  readonly sortOrder: number;
  /** Whether the Storefront API may show this field's values. */
  readonly isPublic: boolean;
  readonly retiredAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type NewFieldDefinition = OfficeRef &
  Pick<
    FieldDefinitionRecord,
    'entity' | 'key' | 'label' | 'type' | 'required' | 'options' | 'sortOrder'
  > & { readonly isPublic?: boolean };

export interface FieldDefinitionChanges {
  readonly label?: string;
  readonly required?: boolean;
  readonly options?: readonly string[];
  readonly sortOrder?: number;
  readonly retiredAt?: Date;
}

export interface OfficeModuleRepositoryPort {
  listModules(office: OfficeRef): Promise<readonly OfficeModuleRecord[]>;
  isModuleEnabled(office: OfficeRef, moduleKey: OfficeModuleKey): Promise<boolean>;
  /** `created` is false when the module was already enabled. */
  enableModule(
    input: OfficeRef & { readonly moduleKey: OfficeModuleKey; readonly enabledBy: string | null },
    tx?: TransactionContext,
  ): Promise<{ readonly record: OfficeModuleRecord; readonly created: boolean }>;
  /** Returns false when the module was not enabled. */
  disableModule(
    office: OfficeRef,
    moduleKey: OfficeModuleKey,
    tx?: TransactionContext,
  ): Promise<boolean>;
}

/** Every method is scoped to one office, so another office's id is simply not found. */
export interface FieldDefinitionRepositoryPort {
  /** Non-retired definitions only, in display order. */
  listActive(
    office: OfficeRef,
    entity?: CustomFieldEntity,
  ): Promise<readonly FieldDefinitionRecord[]>;
  /** Locks the row when called inside a transaction. */
  findById(
    office: OfficeRef,
    id: string,
    tx?: TransactionContext,
  ): Promise<FieldDefinitionRecord | null>;
  /** Throws `409 FIELD_KEY_TAKEN` when an active definition already uses the key. */
  insert(input: NewFieldDefinition, tx?: TransactionContext): Promise<FieldDefinitionRecord>;
  update(
    office: OfficeRef,
    id: string,
    changes: FieldDefinitionChanges,
    tx?: TransactionContext,
  ): Promise<FieldDefinitionRecord>;
}

export interface OfficeSettingsRepositoryPort {
  /** Null when the office has no settings row. */
  findCurrency(office: OfficeRef, tx?: TransactionContext): Promise<string | null>;
  insert(input: OfficeRef & { readonly currency: string }, tx?: TransactionContext): Promise<void>;
}

export interface OfficeOrderSummary {
  readonly todayOrdersByStatus: {
    readonly pending: number;
    readonly confirmed: number;
    readonly shipped: number;
    readonly delivered: number;
    readonly cancelled: number;
  };
  readonly pendingOrders: number;
  readonly todayOrdersBySource: {
    readonly web: number;
    readonly admin: number;
  };
}

export interface CommerceSummaryRepositoryPort {
  countTodayOrdersAcrossOffices(input: {
    readonly tenantId: TenantId;
    readonly officeIds?: readonly OfficeId[];
    readonly start: Date;
    readonly end: Date;
  }): Promise<number>;
  getOfficeOrderSummary(
    office: OfficeRef,
    bounds: { readonly start: Date; readonly end: Date },
  ): Promise<OfficeOrderSummary>;
  countLowStockVariants(office: OfficeRef): Promise<number>;
}
