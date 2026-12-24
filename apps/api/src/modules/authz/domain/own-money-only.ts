import { PERMISSIONS } from './policy.js';

/** Built-in role that keeps every key; custom roles can't take its name (`RESERVED_ROLE_KEY`). */
const OFFICE_OWNER_ROLE_KEY = 'office_owner';

const MONEY_READ_ALL: ReadonlySet<string> = new Set([
  PERMISSIONS.OFFICE_WALLET_READ_ALL,
  PERMISSIONS.OFFICE_EXPENSE_READ_ALL,
]);

/**
 * Whether a role's key counts for nothing while the office's `ownMoneyOnly` switch is on: seeing
 * everyone's wallets and expenses is then left to the Office Owner. Requisitions stay readable for
 * those who hold the key, because approving needs them. The engine and the snapshot both ask here.
 */
export function withheldByOwnMoneyOnly(roleKey: string, permission: string): boolean {
  return MONEY_READ_ALL.has(permission) && roleKey !== OFFICE_OWNER_ROLE_KEY;
}
