import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { AuthenticatedIdentity, UserId } from '../../authn/index.js';

export type TenantId = string & { readonly __brand: 'TenantId' };
export type OfficeId = string & { readonly __brand: 'OfficeId' };

export function asTenantId(value: string): TenantId {
  return value as TenantId;
}

export function asOfficeId(value: string): OfficeId {
  return value as OfficeId;
}

export const PERMISSIONS = {
  PLATFORM_PLAN_READ: 'platform.plan.read',
  PLATFORM_PLAN_UPDATE: 'platform.plan.update',
  PLATFORM_READ: 'platform.read',
  PLATFORM_MEMBER_ADD: 'platform.member.add',
  PLATFORM_MEMBER_ASSIGN_ROLE: 'platform.member.assign_role',
  PLATFORM_MEMBER_REMOVE: 'platform.member.remove',
  PLATFORM_TENANT_READ: 'platform.tenant.read',
  PLATFORM_TENANT_MANAGE: 'platform.tenant.manage',
  PLATFORM_TENANT_READ_ARCHIVED: 'platform.tenant.read_archived',
  PLATFORM_TENANT_MODULE_READ: 'platform.tenant.module.read',
  PLATFORM_TENANT_MODULE_UPDATE: 'platform.tenant.module.update',
  PLATFORM_OFFICE_MANAGE: 'platform.office.manage',
  PLATFORM_OFFICE_MODULE_READ: 'platform.office.module.read',
  PLATFORM_OFFICE_MODULE_UPDATE: 'platform.office.module.update',
  PLATFORM_BLUEPRINT_READ: 'platform.blueprint.read',
  PLATFORM_THEME_READ: 'platform.theme.read',
  PLATFORM_THEME_MANAGE: 'platform.theme.manage',
  PLATFORM_SUPPORT_READ: 'platform.support.read',
  TENANT_READ: 'tenant.read',
  TENANT_UPDATE: 'tenant.update',
  TENANT_MEMBER_READ: 'tenant.member.read',
  TENANT_MEMBER_INVITE: 'tenant.member.invite',
  TENANT_MEMBER_REVOKE_INVITE: 'tenant.member.revoke_invite',
  TENANT_MEMBER_ASSIGN_ROLE: 'tenant.member.assign_role',
  TENANT_MEMBER_REMOVE: 'tenant.member.remove',
  TENANT_ROLE_READ: 'tenant.role.read',
  TENANT_ROLE_CREATE: 'tenant.role.create',
  TENANT_ROLE_UPDATE: 'tenant.role.update',
  TENANT_ROLE_DELETE: 'tenant.role.delete',
  TENANT_ROLE_GRANT_PERMISSION: 'tenant.role.grant_permission',
  TENANT_ROLE_REVOKE_PERMISSION: 'tenant.role.revoke_permission',
  TENANT_OWNER_TRANSFER: 'tenant.owner.transfer',
  OFFICE_CREATE: 'office.create',
  OFFICE_READ: 'office.read',
  OFFICE_PROFILE_READ: 'office.profile.read',
  OFFICE_PROFILE_UPDATE: 'office.profile.update',
  OFFICE_SETTINGS_READ: 'office.settings.read',
  OFFICE_SETTINGS_UPDATE: 'office.settings.update',
  OFFICE_THEME_READ: 'office.theme.read',
  OFFICE_THEME_UPDATE: 'office.theme.update',
  OFFICE_DASHBOARD_CONFIG_READ: 'office.dashboard_config.read',
  OFFICE_DASHBOARD_CONFIG_UPDATE: 'office.dashboard_config.update',
  OFFICE_MEMBER_READ: 'office.member.read',
  OFFICE_MEMBER_ADD: 'office.member.add',
  OFFICE_MEMBER_UPDATE: 'office.member.update',
  OFFICE_MEMBER_REMOVE: 'office.member.remove',
  OFFICE_MEMBER_ASSIGN_ROLE: 'office.member.assign_role',
  OFFICE_ROLE_READ: 'office.role.read',
  OFFICE_ROLE_CREATE: 'office.role.create',
  OFFICE_ROLE_UPDATE: 'office.role.update',
  OFFICE_ROLE_DELETE: 'office.role.delete',
  OFFICE_ROLE_GRANT_PERMISSION: 'office.role.grant_permission',
  OFFICE_ROLE_REVOKE_PERMISSION: 'office.role.revoke_permission',
  SHARED_AUDIT_READ: 'shared.audit.event.read',
  OFFICE_MODULE_READ: 'office.module.read',
  OFFICE_MODULE_ENABLE: 'office.module.enable',
  OFFICE_MODULE_DISABLE: 'office.module.disable',
  OFFICE_CUSTOM_FIELD_READ: 'office.custom_field.read',
  OFFICE_CUSTOM_FIELD_CREATE: 'office.custom_field.create',
  OFFICE_CUSTOM_FIELD_UPDATE: 'office.custom_field.update',
  OFFICE_CUSTOM_FIELD_RETIRE: 'office.custom_field.retire',
  OFFICE_CLIENT_READ: 'office.client.read',
  OFFICE_CLIENT_CREATE: 'office.client.create',
  OFFICE_CLIENT_UPDATE: 'office.client.update',
  OFFICE_CLIENT_ARCHIVE: 'office.client.archive',
  OFFICE_COMMERCE_ORDER_READ: 'office.commerce.order.read',
  OFFICE_COMMERCE_ORDER_CREATE: 'office.commerce.order.create',
  OFFICE_COMMERCE_ORDER_UPDATE: 'office.commerce.order.update',
  OFFICE_COMMERCE_ORDER_CANCEL: 'office.commerce.order.cancel',
  OFFICE_COMMERCE_PRODUCT_READ: 'office.commerce.product.read',
  OFFICE_COMMERCE_PRODUCT_CREATE: 'office.commerce.product.create',
  OFFICE_COMMERCE_PRODUCT_UPDATE: 'office.commerce.product.update',
  OFFICE_COMMERCE_PRODUCT_ARCHIVE: 'office.commerce.product.archive',
  OFFICE_COMMERCE_VARIANT_READ: 'office.commerce.variant.read',
  OFFICE_COMMERCE_VARIANT_CREATE: 'office.commerce.variant.create',
  OFFICE_COMMERCE_VARIANT_UPDATE: 'office.commerce.variant.update',
  OFFICE_COMMERCE_VARIANT_SET_PRICE: 'office.commerce.variant.set_price',
  OFFICE_COMMERCE_VARIANT_ARCHIVE: 'office.commerce.variant.archive',
  OFFICE_COMMERCE_STOCK_READ: 'office.commerce.stock.read',
  OFFICE_COMMERCE_STOCK_RECEIVE: 'office.commerce.stock.receive',
  OFFICE_COMMERCE_STOCK_ADJUST: 'office.commerce.stock.adjust',
  OFFICE_COMMERCE_STOCK_READ_MOVEMENTS: 'office.commerce.stock.read_movements',
  OFFICE_COMMERCE_SUPPLIER_READ: 'office.commerce.supplier.read',
  OFFICE_COMMERCE_SUPPLIER_CREATE: 'office.commerce.supplier.create',
  OFFICE_COMMERCE_SUPPLIER_UPDATE: 'office.commerce.supplier.update',
  OFFICE_COMMERCE_SUPPLIER_ARCHIVE: 'office.commerce.supplier.archive',
  OFFICE_COMMERCE_REVIEW_MODERATE: 'office.commerce.review.moderate',
  OFFICE_OPS_FILE_READ: 'office.ops.file.read',
  OFFICE_OPS_FILE_CREATE: 'office.ops.file.create',
  OFFICE_OPS_FILE_UPDATE: 'office.ops.file.update',
  OFFICE_OPS_FILE_ARCHIVE: 'office.ops.file.archive',
  OFFICE_OPS_FILE_ADVANCE_STAGE: 'office.ops.file.advance_stage',
  OFFICE_OPS_FILE_COMPLETE: 'office.ops.file.complete',
  OFFICE_OPS_FILE_CANCEL: 'office.ops.file.cancel',
  OFFICE_OPS_FILE_STAGES_CONFIGURE: 'office.ops.file.stages.configure',
  OFFICE_FINANCE_REQUISITION_READ: 'office.finance.requisition.read',
  OFFICE_FINANCE_REQUISITION_CREATE: 'office.finance.requisition.create',
  OFFICE_FINANCE_REQUISITION_UPDATE_AMOUNT: 'office.finance.requisition.update_amount',
  OFFICE_FINANCE_REQUISITION_APPROVE: 'office.finance.requisition.approve',
  OFFICE_FINANCE_REQUISITION_REJECT: 'office.finance.requisition.reject',
  OFFICE_FINANCE_REQUISITION_DISBURSE: 'office.finance.requisition.disburse',
  OFFICE_FINANCE_WALLET_READ: 'office.finance.wallet.read',
  OFFICE_INVOICE_GENERAL_CREATE: 'office.invoice.general.create',
  OFFICE_INVOICE_GENERAL_UPDATE: 'office.invoice.general.update',
  OFFICE_INVOICE_GENERAL_ISSUE: 'office.invoice.general.issue',
  OFFICE_INVOICE_GENERAL_REVISE_VALUES: 'office.invoice.general.revise.values',
  OFFICE_INVOICE_GENERAL_REVISE_STRUCTURE: 'office.invoice.general.revise.structure',
  OFFICE_INVOICE_GENERAL_VOID: 'office.invoice.general.void',
  OFFICE_INVOICE_READ: 'office.invoice.read',
  OFFICE_INVOICE_EXPORT: 'office.invoice.export',
  OFFICE_INVOICE_ROWS_RESERVED: 'office.invoice.rows.reserved',
  OFFICE_INVOICE_ROWS_CUSTOM: 'office.invoice.rows.custom',
  OFFICE_INVOICE_ROWS_ARRANGE: 'office.invoice.rows.arrange',
  OFFICE_INVOICE_STRUCTURE_FORMULAS: 'office.invoice.structure.formulas',
  OFFICE_INVOICE_STRUCTURE_SECTIONS: 'office.invoice.structure.sections',
  OFFICE_INVOICE_STRUCTURE_COLUMNS: 'office.invoice.structure.columns',
  OFFICE_INVOICE_TEMPLATE_READ: 'office.invoice_template.read',
  OFFICE_INVOICE_TEMPLATE_CREATE: 'office.invoice_template.create',
  OFFICE_INVOICE_TEMPLATE_ARCHIVE: 'office.invoice_template.archive',
  OFFICE_INVOICE_TEMPLATE_PUBLISH: 'office.invoice_template.publish',
  OFFICE_INVOICE_TEMPLATE_NUMBERING: 'office.invoice_template.numbering',
  OFFICE_INVOICE_TEMPLATE_LAYOUT: 'office.invoice_template.layout',
  OFFICE_INVOICE_TEMPLATE_ROWS: 'office.invoice_template.rows',
  OFFICE_INVOICE_TEMPLATE_RESERVED_ITEMS: 'office.invoice_template.reserved_items',
  OFFICE_INVOICE_TEMPLATE_HEADER_FIELDS: 'office.invoice_template.header_fields',
  OFFICE_FINANCE_LEDGER_READ: 'office.finance.ledger.read',
  OFFICE_FINANCE_LEDGER_RECORD_PAYMENT: 'office.finance.ledger.record_payment',
  OFFICE_FINANCE_LEDGER_VOID_PAYMENT: 'office.finance.ledger.void_payment',
  OFFICE_FINANCE_PAYMENT_METHODS_MANAGE: 'office.finance.payment_methods.manage',
  OFFICE_FINANCE_LEDGER_ADJUST: 'office.finance.ledger.adjust',
  OFFICE_WORKSPACE_READ: 'office.workspace.read',
  OFFICE_WORKSPACE_TASK_READ: 'office.workspace.task.read',
  OFFICE_WORKSPACE_TASK_CREATE: 'office.workspace.task.create',
  OFFICE_WORKSPACE_TASK_UPDATE: 'office.workspace.task.update',
  OFFICE_WORKSPACE_ACTIVITY_READ: 'office.workspace.activity.read',
  OFFICE_WALLET_READ: 'office.wallet.read',
  OFFICE_WALLET_CREATE: 'office.wallet.create',
  OFFICE_WALLET_SETTLE: 'office.wallet.settle',
  OFFICE_WALLET_ADJUST: 'office.wallet.adjust',
  OFFICE_REQUISITION_READ: 'office.requisition.read',
  OFFICE_REQUISITION_CREATE: 'office.requisition.create',
  OFFICE_REQUISITION_APPROVE: 'office.requisition.approve',
  OFFICE_REQUISITION_REJECT: 'office.requisition.reject',
  OFFICE_REQUISITION_DISBURSE: 'office.requisition.disburse',
  OFFICE_EXPENSE_READ: 'office.expense.read',
  OFFICE_EXPENSE_CREATE: 'office.expense.create',
  OFFICE_EXPENSE_VOID: 'office.expense.void',
  OFFICE_EXPENSE_RECEIPT_UPLOAD: 'office.expense.receipt.upload',
  OFFICE_EXPENSE_RECEIPT_READ: 'office.expense.receipt.read',
  OFFICE_EXPENSE_RECEIPT_DELETE: 'office.expense.receipt.delete',
  OFFICE_EXPENSE_CATEGORY_READ: 'office.expense_category.read',
  OFFICE_EXPENSE_CATEGORY_MANAGE: 'office.expense_category.manage',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export type PrincipalType = 'admin' | 'user';
export type EntryScope = 'platform' | 'tenant' | 'office';
export type PlatformRoleKey = 'super_admin' | 'platform_admin';

export interface AccessContext {
  readonly principalType: PrincipalType;
  readonly platformRoleKey: PlatformRoleKey | null;
  readonly requirePlatformMfa: boolean;
  readonly mfaRequired: boolean;
  readonly entryScope: EntryScope;
  readonly defaultTenantId: TenantId | null;
  readonly defaultOfficeId: OfficeId | null;
  readonly defaultRedirectPath: string;
}
export type SystemTenantRoleKey =
  | 'tenant_owner'
  | 'tenant_admin'
  | 'office_manager'
  | 'office_member';

export const SYSTEM_ROLE_KEYS: ReadonlySet<string> = new Set([
  'super_admin',
  'platform_admin',
  'tenant_owner',
  'tenant_admin',
  'office_manager',
  'office_member',
]);

export const PLATFORM_ROLE_PERMISSIONS: Readonly<Record<PlatformRoleKey, readonly Permission[]>> = {
  super_admin: [
    PERMISSIONS.PLATFORM_PLAN_READ,
    PERMISSIONS.PLATFORM_PLAN_UPDATE,
    PERMISSIONS.PLATFORM_READ,
    PERMISSIONS.PLATFORM_MEMBER_ADD,
    PERMISSIONS.PLATFORM_MEMBER_ASSIGN_ROLE,
    PERMISSIONS.PLATFORM_MEMBER_REMOVE,
    PERMISSIONS.PLATFORM_TENANT_READ,
    PERMISSIONS.PLATFORM_TENANT_MANAGE,
    PERMISSIONS.PLATFORM_TENANT_READ_ARCHIVED,
    PERMISSIONS.PLATFORM_TENANT_MODULE_READ,
    PERMISSIONS.PLATFORM_TENANT_MODULE_UPDATE,
    PERMISSIONS.PLATFORM_OFFICE_MANAGE,
    PERMISSIONS.PLATFORM_OFFICE_MODULE_READ,
    PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE,
    PERMISSIONS.PLATFORM_BLUEPRINT_READ,
    PERMISSIONS.PLATFORM_THEME_READ,
    PERMISSIONS.PLATFORM_THEME_MANAGE,
    PERMISSIONS.PLATFORM_SUPPORT_READ,
    PERMISSIONS.SHARED_AUDIT_READ,
  ],
  platform_admin: [
    PERMISSIONS.PLATFORM_PLAN_READ,
    PERMISSIONS.PLATFORM_PLAN_UPDATE,
    PERMISSIONS.PLATFORM_READ,
    PERMISSIONS.PLATFORM_TENANT_READ,
    PERMISSIONS.PLATFORM_TENANT_MANAGE,
    PERMISSIONS.PLATFORM_TENANT_READ_ARCHIVED,
    PERMISSIONS.PLATFORM_TENANT_MODULE_READ,
    PERMISSIONS.PLATFORM_TENANT_MODULE_UPDATE,
    PERMISSIONS.PLATFORM_OFFICE_MANAGE,
    PERMISSIONS.PLATFORM_OFFICE_MODULE_READ,
    PERMISSIONS.PLATFORM_OFFICE_MODULE_UPDATE,
    PERMISSIONS.PLATFORM_BLUEPRINT_READ,
    PERMISSIONS.PLATFORM_THEME_READ,
    PERMISSIONS.PLATFORM_THEME_MANAGE,
    PERMISSIONS.PLATFORM_SUPPORT_READ,
    PERMISSIONS.SHARED_AUDIT_READ,
  ],
};

export const SYSTEM_ROLE_DEFINITIONS: Readonly<
  Record<
    SystemTenantRoleKey,
    {
      readonly scopeType: 'tenant' | 'office';
      readonly name: string;
      readonly permissions: readonly Permission[];
    }
  >
> = {
  tenant_owner: {
    scopeType: 'tenant',
    name: 'Tenant Owner',
    permissions: [
      PERMISSIONS.TENANT_READ,
      PERMISSIONS.TENANT_UPDATE,
      PERMISSIONS.TENANT_MEMBER_READ,
      PERMISSIONS.TENANT_MEMBER_INVITE,
      PERMISSIONS.TENANT_MEMBER_REVOKE_INVITE,
      PERMISSIONS.TENANT_MEMBER_ASSIGN_ROLE,
      PERMISSIONS.TENANT_MEMBER_REMOVE,
      PERMISSIONS.TENANT_ROLE_READ,
      PERMISSIONS.TENANT_ROLE_CREATE,
      PERMISSIONS.TENANT_ROLE_UPDATE,
      PERMISSIONS.TENANT_ROLE_DELETE,
      PERMISSIONS.TENANT_ROLE_GRANT_PERMISSION,
      PERMISSIONS.TENANT_ROLE_REVOKE_PERMISSION,
      PERMISSIONS.TENANT_OWNER_TRANSFER,
      PERMISSIONS.OFFICE_CREATE,
      PERMISSIONS.OFFICE_READ,
      PERMISSIONS.OFFICE_PROFILE_READ,
      PERMISSIONS.OFFICE_PROFILE_UPDATE,
      PERMISSIONS.OFFICE_SETTINGS_READ,
      PERMISSIONS.OFFICE_SETTINGS_UPDATE,
      PERMISSIONS.OFFICE_THEME_READ,
      PERMISSIONS.OFFICE_THEME_UPDATE,
      PERMISSIONS.OFFICE_DASHBOARD_CONFIG_READ,
      PERMISSIONS.OFFICE_DASHBOARD_CONFIG_UPDATE,
      PERMISSIONS.OFFICE_MEMBER_READ,
      PERMISSIONS.OFFICE_MEMBER_ADD,
      PERMISSIONS.OFFICE_MEMBER_UPDATE,
      PERMISSIONS.OFFICE_MEMBER_REMOVE,
      PERMISSIONS.OFFICE_MEMBER_ASSIGN_ROLE,
      PERMISSIONS.OFFICE_ROLE_READ,
      PERMISSIONS.OFFICE_ROLE_CREATE,
      PERMISSIONS.OFFICE_ROLE_UPDATE,
      PERMISSIONS.OFFICE_ROLE_DELETE,
      PERMISSIONS.OFFICE_ROLE_GRANT_PERMISSION,
      PERMISSIONS.OFFICE_ROLE_REVOKE_PERMISSION,
      PERMISSIONS.SHARED_AUDIT_READ,
      PERMISSIONS.OFFICE_MODULE_READ,
      PERMISSIONS.OFFICE_MODULE_ENABLE,
      PERMISSIONS.OFFICE_MODULE_DISABLE,
      PERMISSIONS.OFFICE_CUSTOM_FIELD_READ,
      PERMISSIONS.OFFICE_CUSTOM_FIELD_CREATE,
      PERMISSIONS.OFFICE_CUSTOM_FIELD_UPDATE,
      PERMISSIONS.OFFICE_CUSTOM_FIELD_RETIRE,
      PERMISSIONS.OFFICE_CLIENT_READ,
      PERMISSIONS.OFFICE_CLIENT_CREATE,
      PERMISSIONS.OFFICE_CLIENT_UPDATE,
      PERMISSIONS.OFFICE_CLIENT_ARCHIVE,
      PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ,
      PERMISSIONS.OFFICE_COMMERCE_PRODUCT_CREATE,
      PERMISSIONS.OFFICE_COMMERCE_PRODUCT_UPDATE,
      PERMISSIONS.OFFICE_COMMERCE_PRODUCT_ARCHIVE,
      PERMISSIONS.OFFICE_COMMERCE_VARIANT_READ,
      PERMISSIONS.OFFICE_COMMERCE_VARIANT_CREATE,
      PERMISSIONS.OFFICE_COMMERCE_VARIANT_UPDATE,
      PERMISSIONS.OFFICE_COMMERCE_VARIANT_SET_PRICE,
      PERMISSIONS.OFFICE_COMMERCE_VARIANT_ARCHIVE,
      PERMISSIONS.OFFICE_COMMERCE_STOCK_READ,
      PERMISSIONS.OFFICE_COMMERCE_STOCK_RECEIVE,
      PERMISSIONS.OFFICE_COMMERCE_STOCK_ADJUST,
      PERMISSIONS.OFFICE_COMMERCE_STOCK_READ_MOVEMENTS,
      PERMISSIONS.OFFICE_COMMERCE_ORDER_READ,
      PERMISSIONS.OFFICE_COMMERCE_ORDER_CREATE,
      PERMISSIONS.OFFICE_COMMERCE_ORDER_UPDATE,
      PERMISSIONS.OFFICE_COMMERCE_ORDER_CANCEL,
      PERMISSIONS.OFFICE_OPS_FILE_READ,
      PERMISSIONS.OFFICE_OPS_FILE_CREATE,
      PERMISSIONS.OFFICE_OPS_FILE_UPDATE,
      PERMISSIONS.OFFICE_OPS_FILE_ARCHIVE,
      PERMISSIONS.OFFICE_OPS_FILE_ADVANCE_STAGE,
      PERMISSIONS.OFFICE_OPS_FILE_COMPLETE,
      PERMISSIONS.OFFICE_OPS_FILE_CANCEL,
      PERMISSIONS.OFFICE_OPS_FILE_STAGES_CONFIGURE,
      PERMISSIONS.OFFICE_FINANCE_LEDGER_READ,
      PERMISSIONS.OFFICE_FINANCE_LEDGER_RECORD_PAYMENT,
      PERMISSIONS.OFFICE_FINANCE_LEDGER_VOID_PAYMENT,
      PERMISSIONS.OFFICE_FINANCE_PAYMENT_METHODS_MANAGE,
      PERMISSIONS.OFFICE_FINANCE_LEDGER_ADJUST,
      PERMISSIONS.OFFICE_INVOICE_GENERAL_CREATE,
      PERMISSIONS.OFFICE_INVOICE_GENERAL_UPDATE,
      PERMISSIONS.OFFICE_INVOICE_GENERAL_ISSUE,
      PERMISSIONS.OFFICE_INVOICE_GENERAL_REVISE_VALUES,
      PERMISSIONS.OFFICE_INVOICE_GENERAL_REVISE_STRUCTURE,
      PERMISSIONS.OFFICE_INVOICE_GENERAL_VOID,
      PERMISSIONS.OFFICE_INVOICE_READ,
      PERMISSIONS.OFFICE_INVOICE_EXPORT,
      PERMISSIONS.OFFICE_INVOICE_ROWS_RESERVED,
      PERMISSIONS.OFFICE_INVOICE_ROWS_CUSTOM,
      PERMISSIONS.OFFICE_INVOICE_ROWS_ARRANGE,
      PERMISSIONS.OFFICE_INVOICE_STRUCTURE_FORMULAS,
      PERMISSIONS.OFFICE_INVOICE_STRUCTURE_SECTIONS,
      PERMISSIONS.OFFICE_INVOICE_STRUCTURE_COLUMNS,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_READ,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_CREATE,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_ARCHIVE,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_PUBLISH,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_NUMBERING,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_LAYOUT,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_ROWS,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_RESERVED_ITEMS,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_HEADER_FIELDS,
    ],
  },
  tenant_admin: {
    scopeType: 'tenant',
    name: 'Tenant Administrator',
    permissions: [
      PERMISSIONS.TENANT_READ,
      PERMISSIONS.TENANT_MEMBER_READ,
      PERMISSIONS.TENANT_MEMBER_INVITE,
      PERMISSIONS.TENANT_MEMBER_REVOKE_INVITE,
      PERMISSIONS.TENANT_MEMBER_ASSIGN_ROLE,
      PERMISSIONS.TENANT_MEMBER_REMOVE,
      PERMISSIONS.TENANT_ROLE_READ,
      PERMISSIONS.TENANT_ROLE_CREATE,
      PERMISSIONS.TENANT_ROLE_UPDATE,
      PERMISSIONS.TENANT_ROLE_DELETE,
      PERMISSIONS.TENANT_ROLE_GRANT_PERMISSION,
      PERMISSIONS.TENANT_ROLE_REVOKE_PERMISSION,
      PERMISSIONS.OFFICE_CREATE,
      PERMISSIONS.OFFICE_READ,
      PERMISSIONS.OFFICE_PROFILE_READ,
      PERMISSIONS.OFFICE_PROFILE_UPDATE,
      PERMISSIONS.OFFICE_SETTINGS_READ,
      PERMISSIONS.OFFICE_SETTINGS_UPDATE,
      PERMISSIONS.OFFICE_THEME_READ,
      PERMISSIONS.OFFICE_THEME_UPDATE,
      PERMISSIONS.OFFICE_DASHBOARD_CONFIG_READ,
      PERMISSIONS.OFFICE_DASHBOARD_CONFIG_UPDATE,
      PERMISSIONS.OFFICE_MEMBER_READ,
      PERMISSIONS.OFFICE_MEMBER_ADD,
      PERMISSIONS.OFFICE_MEMBER_UPDATE,
      PERMISSIONS.OFFICE_MEMBER_REMOVE,
      PERMISSIONS.OFFICE_MEMBER_ASSIGN_ROLE,
      PERMISSIONS.OFFICE_ROLE_READ,
      PERMISSIONS.OFFICE_ROLE_CREATE,
      PERMISSIONS.OFFICE_ROLE_UPDATE,
      PERMISSIONS.OFFICE_ROLE_DELETE,
      PERMISSIONS.OFFICE_ROLE_GRANT_PERMISSION,
      PERMISSIONS.OFFICE_ROLE_REVOKE_PERMISSION,
      PERMISSIONS.SHARED_AUDIT_READ,
      PERMISSIONS.OFFICE_MODULE_READ,
      PERMISSIONS.OFFICE_MODULE_ENABLE,
      PERMISSIONS.OFFICE_MODULE_DISABLE,
      PERMISSIONS.OFFICE_CUSTOM_FIELD_READ,
      PERMISSIONS.OFFICE_CUSTOM_FIELD_CREATE,
      PERMISSIONS.OFFICE_CUSTOM_FIELD_UPDATE,
      PERMISSIONS.OFFICE_CUSTOM_FIELD_RETIRE,
      PERMISSIONS.OFFICE_CLIENT_READ,
      PERMISSIONS.OFFICE_CLIENT_CREATE,
      PERMISSIONS.OFFICE_CLIENT_UPDATE,
      PERMISSIONS.OFFICE_CLIENT_ARCHIVE,
      PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ,
      PERMISSIONS.OFFICE_COMMERCE_PRODUCT_CREATE,
      PERMISSIONS.OFFICE_COMMERCE_PRODUCT_UPDATE,
      PERMISSIONS.OFFICE_COMMERCE_PRODUCT_ARCHIVE,
      PERMISSIONS.OFFICE_COMMERCE_VARIANT_READ,
      PERMISSIONS.OFFICE_COMMERCE_VARIANT_CREATE,
      PERMISSIONS.OFFICE_COMMERCE_VARIANT_UPDATE,
      PERMISSIONS.OFFICE_COMMERCE_VARIANT_SET_PRICE,
      PERMISSIONS.OFFICE_COMMERCE_VARIANT_ARCHIVE,
      PERMISSIONS.OFFICE_COMMERCE_STOCK_READ,
      PERMISSIONS.OFFICE_COMMERCE_STOCK_RECEIVE,
      PERMISSIONS.OFFICE_COMMERCE_STOCK_ADJUST,
      PERMISSIONS.OFFICE_COMMERCE_STOCK_READ_MOVEMENTS,
      PERMISSIONS.OFFICE_COMMERCE_ORDER_READ,
      PERMISSIONS.OFFICE_COMMERCE_ORDER_CREATE,
      PERMISSIONS.OFFICE_COMMERCE_ORDER_UPDATE,
      PERMISSIONS.OFFICE_COMMERCE_ORDER_CANCEL,
      PERMISSIONS.OFFICE_OPS_FILE_READ,
      PERMISSIONS.OFFICE_OPS_FILE_CREATE,
      PERMISSIONS.OFFICE_OPS_FILE_UPDATE,
      PERMISSIONS.OFFICE_OPS_FILE_ARCHIVE,
      PERMISSIONS.OFFICE_OPS_FILE_ADVANCE_STAGE,
      PERMISSIONS.OFFICE_OPS_FILE_COMPLETE,
      PERMISSIONS.OFFICE_OPS_FILE_CANCEL,
      PERMISSIONS.OFFICE_OPS_FILE_STAGES_CONFIGURE,
      PERMISSIONS.OFFICE_FINANCE_LEDGER_READ,
      PERMISSIONS.OFFICE_FINANCE_LEDGER_RECORD_PAYMENT,
      PERMISSIONS.OFFICE_FINANCE_LEDGER_VOID_PAYMENT,
      PERMISSIONS.OFFICE_FINANCE_PAYMENT_METHODS_MANAGE,
      PERMISSIONS.OFFICE_FINANCE_LEDGER_ADJUST,
      PERMISSIONS.OFFICE_INVOICE_GENERAL_CREATE,
      PERMISSIONS.OFFICE_INVOICE_GENERAL_UPDATE,
      PERMISSIONS.OFFICE_INVOICE_GENERAL_ISSUE,
      PERMISSIONS.OFFICE_INVOICE_GENERAL_REVISE_VALUES,
      PERMISSIONS.OFFICE_INVOICE_GENERAL_REVISE_STRUCTURE,
      PERMISSIONS.OFFICE_INVOICE_GENERAL_VOID,
      PERMISSIONS.OFFICE_INVOICE_READ,
      PERMISSIONS.OFFICE_INVOICE_EXPORT,
      PERMISSIONS.OFFICE_INVOICE_ROWS_RESERVED,
      PERMISSIONS.OFFICE_INVOICE_ROWS_CUSTOM,
      PERMISSIONS.OFFICE_INVOICE_ROWS_ARRANGE,
      PERMISSIONS.OFFICE_INVOICE_STRUCTURE_FORMULAS,
      PERMISSIONS.OFFICE_INVOICE_STRUCTURE_SECTIONS,
      PERMISSIONS.OFFICE_INVOICE_STRUCTURE_COLUMNS,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_READ,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_CREATE,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_ARCHIVE,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_PUBLISH,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_NUMBERING,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_LAYOUT,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_ROWS,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_RESERVED_ITEMS,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_HEADER_FIELDS,
    ],
  },
  office_manager: {
    scopeType: 'office',
    name: 'Office Manager',
    permissions: [
      PERMISSIONS.OFFICE_PROFILE_READ,
      PERMISSIONS.OFFICE_PROFILE_UPDATE,
      PERMISSIONS.OFFICE_SETTINGS_READ,
      PERMISSIONS.OFFICE_SETTINGS_UPDATE,
      PERMISSIONS.OFFICE_THEME_READ,
      PERMISSIONS.OFFICE_THEME_UPDATE,
      PERMISSIONS.OFFICE_DASHBOARD_CONFIG_READ,
      PERMISSIONS.OFFICE_DASHBOARD_CONFIG_UPDATE,
      PERMISSIONS.OFFICE_MEMBER_READ,
      PERMISSIONS.OFFICE_MEMBER_ADD,
      PERMISSIONS.OFFICE_MEMBER_UPDATE,
      PERMISSIONS.OFFICE_MEMBER_REMOVE,
      PERMISSIONS.OFFICE_MEMBER_ASSIGN_ROLE,
      PERMISSIONS.OFFICE_ROLE_READ,
      PERMISSIONS.SHARED_AUDIT_READ,
      PERMISSIONS.OFFICE_CUSTOM_FIELD_READ,
      PERMISSIONS.OFFICE_CLIENT_READ,
      PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ,
      PERMISSIONS.OFFICE_COMMERCE_VARIANT_READ,
      PERMISSIONS.OFFICE_COMMERCE_STOCK_READ,
      PERMISSIONS.OFFICE_COMMERCE_STOCK_READ_MOVEMENTS,
      PERMISSIONS.OFFICE_COMMERCE_ORDER_READ,
      PERMISSIONS.OFFICE_OPS_FILE_READ,
      PERMISSIONS.OFFICE_FINANCE_LEDGER_READ,
      PERMISSIONS.OFFICE_INVOICE_READ,
      PERMISSIONS.OFFICE_INVOICE_EXPORT,
      PERMISSIONS.OFFICE_INVOICE_TEMPLATE_READ,
    ],
  },
  office_member: {
    scopeType: 'office',
    name: 'Office Member',
    permissions: [
      PERMISSIONS.OFFICE_PROFILE_READ,
      PERMISSIONS.OFFICE_MEMBER_READ,
      PERMISSIONS.OFFICE_CUSTOM_FIELD_READ,
      PERMISSIONS.OFFICE_CLIENT_READ,
      PERMISSIONS.OFFICE_COMMERCE_PRODUCT_READ,
      PERMISSIONS.OFFICE_COMMERCE_VARIANT_READ,
      PERMISSIONS.OFFICE_COMMERCE_STOCK_READ,
      PERMISSIONS.OFFICE_COMMERCE_STOCK_READ_MOVEMENTS,
      PERMISSIONS.OFFICE_COMMERCE_ORDER_READ,
      PERMISSIONS.OFFICE_OPS_FILE_READ,
    ],
  },
};

export type ResourceScope =
  | { readonly kind: 'platform' }
  | { readonly kind: 'tenant'; readonly tenantId: TenantId }
  | { readonly kind: 'office'; readonly tenantId: TenantId; readonly officeId: OfficeId };

export interface TenantMemberActorIdentity {
  readonly membershipId: string;
  readonly tenantId: TenantId;
  readonly email: string;
  readonly name: string;
}

export type ActorPrincipal =
  | {
      readonly kind: 'universal_user';
      readonly identity: AuthenticatedIdentity;
    }
  | {
      readonly kind: 'tenant_member';
      readonly member: TenantMemberActorIdentity;
    };

export interface ActorSessionResolverPort {
  resolveActorForTenant(headers: Headers, tenantId: TenantId): Promise<ActorPrincipal | null>;
  requireActorForTenant(headers: Headers, tenantId: TenantId): Promise<ActorPrincipal>;
  resolveAnyActor(headers: Headers): Promise<ActorPrincipal | null>;
  requireAnyActor(headers: Headers): Promise<ActorPrincipal>;
}

/**
 * Proof token returned ONLY after AuthorizationEngine evaluates live DB state
 * for the target scope and operation. Never carries a cached permission set.
 */
export interface AuthorizationDecision<TScope extends ResourceScope = ResourceScope> {
  readonly actorKind: 'universal_user' | 'tenant_member';
  readonly actorUserId: TScope extends { readonly kind: 'platform' } ? UserId : UserId | null;
  readonly actorMembershipId: string | null;
  readonly actorEmail: string;
  readonly actorName: string;
  readonly scope: TScope;
  readonly verifiedPermission: Permission;
  readonly roleKey: string;
  readonly membershipId: string | null;
}

export interface AuthorizationEnginePort {
  authorize<TScope extends ResourceScope>(
    input:
      | {
          readonly identity: AuthenticatedIdentity;
          readonly actor?: never;
          readonly scope: TScope;
          readonly permission: Permission;
        }
      | {
          readonly actor: ActorPrincipal;
          readonly identity?: never;
          readonly scope: TScope;
          readonly permission: Permission;
        },
  ): Promise<AuthorizationDecision<TScope>>;
  resolveAccessContext(identity: AuthenticatedIdentity): Promise<AccessContext>;
  isPlatformMfaRequired(): Promise<boolean>;
  assertCustomerPrincipal(identity: AuthenticatedIdentity): Promise<void>;
}

export interface ActiveTenantMembershipRecord {
  readonly membershipId: string;
  readonly roleId: string;
  readonly additionalRoleIds?: readonly string[];
}

export interface ActiveOfficeAccessRecord {
  readonly membershipId: string;
  readonly tenantRoleId: string;
  readonly tenantAdditionalRoleIds?: readonly string[];
  readonly officeRoleId: string | null;
  readonly officeAdditionalRoleIds?: readonly string[];
}

export interface UserScopeBinding {
  readonly tenantId: TenantId;
  readonly membershipId: string;
  readonly tenantRoleId: string;
  readonly tenantAdditionalRoleIds?: readonly string[];
  readonly activeOfficeIds: readonly OfficeId[];
}

/**
 * Outbound port implemented by modules/tenancy to query live active tenant/office scope membership.
 */
export interface TenantScopeMembershipLookupPort {
  hasAnyTenantMembership(userId: UserId, tx?: TransactionContext): Promise<boolean>;
  findActiveTenantMembership(
    userId: UserId,
    tenantId: TenantId,
    tx?: TransactionContext,
  ): Promise<ActiveTenantMembershipRecord | null>;
  findActiveTenantMembershipById(
    membershipId: string,
    tenantId: TenantId,
    tx?: TransactionContext,
  ): Promise<ActiveTenantMembershipRecord | null>;
  findActiveOfficeAccess(
    userId: UserId,
    tenantId: TenantId,
    officeId: OfficeId,
    tx?: TransactionContext,
  ): Promise<ActiveOfficeAccessRecord | null>;
  findActiveOfficeAccessByMembership(
    membershipId: string,
    tenantId: TenantId,
    officeId: OfficeId,
    tx?: TransactionContext,
  ): Promise<ActiveOfficeAccessRecord | null>;
  listUserScopeBindings(userId: UserId): Promise<readonly UserScopeBinding[]>;
}

/**
 * The engine's membership lookups plus what is needed to enumerate every scope of an actor.
 */
export interface AccessSnapshotLookupPort extends TenantScopeMembershipLookupPort {
  findTenantBySlug(slug: string): Promise<{ readonly id: TenantId } | null>;
  /** Active (not archived) offices only. */
  listOfficesByTenant(tenantId: TenantId): Promise<readonly { readonly id: OfficeId }[]>;
}

/** Outbound port implemented by modules/tenancy: the module keys enabled per office. */
export interface OfficeModuleLookupPort {
  listEnabledModulesByTenant(tenantId: TenantId): Promise<ReadonlyMap<OfficeId, readonly string[]>>;
  isModuleEnabled(
    office: { readonly tenantId: TenantId; readonly officeId: OfficeId },
    moduleKey: string,
  ): Promise<boolean>;
  isOfficeAdminRoleManagementEnabled(office: {
    readonly tenantId: TenantId;
    readonly officeId: OfficeId;
  }): Promise<boolean>;
  listOfficeAdminRoleManagementByTenant(
    tenantId: TenantId,
  ): Promise<ReadonlyMap<OfficeId, boolean>>;
}

export const OFFICE_CONFIG_MODULE_KEY = 'office_config';

/**
 * Office-scope permissions gated by the `office_config` module (Office Configuration Center).
 * Checked by `AuthorizationEngine.authorize` and `GetAccessSnapshotUseCase` (#90 / #84).
 * `OFFICE_ROLE_READ` is intentionally excluded so Office Admin can list roles for assignment (#92).
 */
export const OFFICE_CONFIG_GATED_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  PERMISSIONS.OFFICE_ROLE_CREATE,
  PERMISSIONS.OFFICE_ROLE_UPDATE,
  PERMISSIONS.OFFICE_ROLE_DELETE,
  PERMISSIONS.OFFICE_ROLE_GRANT_PERMISSION,
  PERMISSIONS.OFFICE_ROLE_REVOKE_PERMISSION,
  PERMISSIONS.OFFICE_CUSTOM_FIELD_READ,
  PERMISSIONS.OFFICE_CUSTOM_FIELD_CREATE,
  PERMISSIONS.OFFICE_CUSTOM_FIELD_UPDATE,
  PERMISSIONS.OFFICE_CUSTOM_FIELD_RETIRE,
  PERMISSIONS.OFFICE_MODULE_ENABLE,
  PERMISSIONS.OFFICE_MODULE_DISABLE,
  PERMISSIONS.OFFICE_THEME_READ,
  PERMISSIONS.OFFICE_THEME_UPDATE,
  PERMISSIONS.OFFICE_DASHBOARD_CONFIG_READ,
  PERMISSIONS.OFFICE_DASHBOARD_CONFIG_UPDATE,
  PERMISSIONS.OFFICE_INVOICE_TEMPLATE_READ,
  PERMISSIONS.OFFICE_INVOICE_TEMPLATE_CREATE,
  PERMISSIONS.OFFICE_INVOICE_TEMPLATE_ARCHIVE,
  PERMISSIONS.OFFICE_INVOICE_TEMPLATE_PUBLISH,
  PERMISSIONS.OFFICE_INVOICE_TEMPLATE_NUMBERING,
  PERMISSIONS.OFFICE_INVOICE_TEMPLATE_LAYOUT,
  PERMISSIONS.OFFICE_INVOICE_TEMPLATE_ROWS,
  PERMISSIONS.OFFICE_INVOICE_TEMPLATE_RESERVED_ITEMS,
  PERMISSIONS.OFFICE_INVOICE_TEMPLATE_HEADER_FIELDS,
]);

/**
 * Office-scope role write permissions subject to `offices.office_admin_role_management` (#92).
 * When the flag is false, the actor must also hold `PERMISSIONS.OFFICE_SETTINGS_UPDATE`.
 */
export const OFFICE_ROLE_WRITE_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  PERMISSIONS.OFFICE_ROLE_CREATE,
  PERMISSIONS.OFFICE_ROLE_UPDATE,
  PERMISSIONS.OFFICE_ROLE_DELETE,
  PERMISSIONS.OFFICE_ROLE_GRANT_PERMISSION,
  PERMISSIONS.OFFICE_ROLE_REVOKE_PERMISSION,
]);

/**
 * Outbound port implemented by modules/tenancy to validate office existence
 * and active role usage before creating/deleting custom roles.
 */
export interface RoleTenantContextPort {
  officeExistsInTenant(
    tenantId: TenantId,
    officeId: OfficeId,
    tx?: TransactionContext,
  ): Promise<boolean>;
  isRoleInUse(roleId: string, tx?: TransactionContext): Promise<boolean>;
}

export interface PlatformAssignmentRecord {
  readonly id: string;
  readonly userId: UserId;
  readonly roleKey: PlatformRoleKey;
  readonly status: 'active' | 'revoked';
  readonly createdAt: Date;
}

export interface PlatformSecuritySettingsRecord {
  readonly requirePlatformMfa: boolean;
  readonly updatedAt: Date;
}

export interface PermissionCatalogRecord {
  readonly id: string;
  readonly catalogCode: string;
  readonly key: string;
  readonly scopeType: 'platform' | 'tenant' | 'office' | 'shared';
  readonly moduleKey: string;
  readonly description: string;
  readonly isActive: boolean;
}

export interface RoleWithPermissionsRecord {
  readonly id: string;
  readonly tenantId: TenantId | null;
  readonly officeId: OfficeId | null;
  readonly scopeType: 'platform' | 'tenant' | 'office';
  readonly key: string;
  readonly name: string;
  readonly isSystem: boolean;
  readonly permissions: readonly string[];
  readonly createdAt: Date;
}

export interface AuditLogRecord {
  readonly id: string;
  readonly actorUserId: UserId | null;
  readonly tenantId: TenantId | null;
  readonly officeId: OfficeId | null;
  readonly scopeType: 'authn' | 'platform' | 'tenant' | 'office';
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
}

export interface AuthzRepositoryPort {
  findRoleWithPermissions(
    roleId: string,
  ): Promise<{ readonly key: string; readonly permissions: readonly string[] } | null>;
  findRolesWithPermissionsByIds(
    roleIds: readonly string[],
    tx?: TransactionContext,
  ): Promise<
    ReadonlyMap<string, { readonly key: string; readonly permissions: readonly string[] }>
  >;
  findRoleById(roleId: string, tx?: TransactionContext): Promise<RoleWithPermissionsRecord | null>;
  findRoleByScopeKey(
    input: {
      readonly tenantId: TenantId | null;
      readonly officeId: OfficeId | null;
      readonly scopeType: 'platform' | 'tenant' | 'office';
      readonly key: string;
    },
    tx?: TransactionContext,
  ): Promise<RoleWithPermissionsRecord | null>;
  listRolesForTenant(
    tenantId: TenantId,
    officeId?: OfficeId,
  ): Promise<readonly RoleWithPermissionsRecord[]>;
  listRolesForOffice(
    tenantId: TenantId,
    officeId: OfficeId,
  ): Promise<readonly RoleWithPermissionsRecord[]>;
  insertCustomRole(
    input: {
      readonly tenantId: TenantId;
      readonly officeId: OfficeId | null;
      readonly scopeType: 'tenant' | 'office';
      readonly key: string;
      readonly name: string;
      readonly permissions: readonly string[];
    },
    tx?: TransactionContext,
  ): Promise<RoleWithPermissionsRecord>;
  updateCustomRole(
    input: {
      readonly roleId: string;
      readonly name?: string;
      readonly permissions?: readonly string[];
    },
    tx?: TransactionContext,
  ): Promise<RoleWithPermissionsRecord>;
  deleteCustomRole(roleId: string, tx?: TransactionContext): Promise<void>;
  listPermissionCatalog(): Promise<readonly PermissionCatalogRecord[]>;
  listAuditLogs(input: {
    readonly tenantId?: TenantId;
    readonly officeId?: OfficeId;
    readonly scopeType?: 'authn' | 'platform' | 'tenant' | 'office';
    readonly action?: string;
    readonly limit?: number;
  }): Promise<readonly AuditLogRecord[]>;
  findRoleKeysByIds(roleIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  ensureSystemRolesSeeded(
    tx?: TransactionContext,
  ): Promise<Readonly<Record<SystemTenantRoleKey, string>>>;
  findActivePlatformAssignment(
    userId: UserId,
    tx?: TransactionContext,
  ): Promise<PlatformAssignmentRecord | null>;
  findPlatformAssignmentByUserId(
    userId: UserId,
    tx?: TransactionContext,
  ): Promise<PlatformAssignmentRecord | null>;
  findPlatformAssignmentById(
    assignmentId: string,
    tx?: TransactionContext,
  ): Promise<PlatformAssignmentRecord | null>;
  findActiveSuperAdmin(tx?: TransactionContext): Promise<PlatformAssignmentRecord | null>;
  listPlatformAssignments(): Promise<readonly PlatformAssignmentRecord[]>;
  insertPlatformAssignment(
    input: {
      readonly userId: UserId;
      readonly roleKey: PlatformRoleKey;
      readonly grantedByUserId: UserId | null;
    },
    tx?: TransactionContext,
  ): Promise<PlatformAssignmentRecord>;
  updatePlatformAssignmentStatus(
    input: {
      readonly assignmentId: string;
      readonly status: 'active' | 'revoked';
    },
    tx?: TransactionContext,
  ): Promise<PlatformAssignmentRecord>;
  findPlatformSecuritySettings(
    tx?: TransactionContext,
  ): Promise<PlatformSecuritySettingsRecord | null>;
  upsertPlatformSecuritySettings(
    input: {
      readonly requirePlatformMfa: boolean;
      readonly updatedByUserId: UserId;
    },
    tx?: TransactionContext,
  ): Promise<PlatformSecuritySettingsRecord>;
}
