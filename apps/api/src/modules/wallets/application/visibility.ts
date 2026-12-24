import { ForbiddenError } from '../../../shared/errors.js';
import { type AuthorizationEnginePort, PERMISSIONS, type Permission } from '../../authz/index.js';
import {
  type ExpenseRecord,
  type ExpenseRepositoryPort,
  expenseNotFound,
} from '../domain/expenses.js';
import type { MoneyView } from '../domain/visibility.js';
import { type WalletRecord, type WalletRepositoryPort, walletNotFound } from '../domain/wallets.js';
import type { OfficeDecision } from './decision.js';

export interface VisibilityDeps {
  readonly wallets: Pick<WalletRepositoryPort, 'findWallet'>;
  readonly access: Pick<AuthorizationEnginePort, 'holdsAnyOfficePermission'>;
}

/** Any one of these shows everyone's records. Without them a person sees their own. */
const SEES_EVERYONE = {
  wallet: [PERMISSIONS.OFFICE_WALLET_READ_ALL],
  expense: [PERMISSIONS.OFFICE_EXPENSE_READ_ALL],
  /** Deciding on requests is impossible without seeing them. */
  requisition: [
    PERMISSIONS.OFFICE_REQUISITION_READ_ALL,
    PERMISSIONS.OFFICE_REQUISITION_APPROVE,
    PERMISSIONS.OFFICE_REQUISITION_REJECT,
    PERMISSIONS.OFFICE_REQUISITION_DISBURSE,
  ],
} as const satisfies Record<string, readonly Permission[]>;

/**
 * The one place that decides whose money the actor sees. "Own" is: a wallet they own, an expense
 * paid from it, a requisition they asked for. Lists pass the answer to the repository.
 */
export async function moneyView(
  deps: Pick<VisibilityDeps, 'access'>,
  decision: OfficeDecision,
  kind: keyof typeof SEES_EVERYONE,
): Promise<MoneyView> {
  if (await deps.access.holdsAnyOfficePermission(decision, SEES_EVERYONE[kind])) {
    return { everyone: true };
  }
  if (!decision.actorMembershipId) {
    throw new ForbiddenError('FORBIDDEN', 'Only an office member has their own money records');
  }
  return { everyone: false, membershipId: decision.actorMembershipId };
}

/**
 * The wallet, or the same 404 as an unknown id when it is a colleague's the actor may not see.
 * Call it before opening a transaction: an owner never changes, so the answer stays true.
 */
export async function findVisibleWallet(
  deps: VisibilityDeps,
  decision: OfficeDecision,
  walletId: string,
): Promise<WalletRecord> {
  const wallet = await deps.wallets.findWallet(decision.scope, walletId);
  if (!wallet) {
    throw walletNotFound();
  }
  const own = wallet.ownerMembershipId === decision.actorMembershipId;
  if (!own && !(await moneyView(deps, decision, 'wallet')).everyone) {
    throw walletNotFound();
  }
  return wallet;
}

/** The same for an expense, which belongs to the owner of the wallet that paid it. */
export async function findVisibleExpense(
  deps: VisibilityDeps & { readonly expenses: Pick<ExpenseRepositoryPort, 'findExpense'> },
  decision: OfficeDecision,
  expenseId: string,
): Promise<ExpenseRecord> {
  const expense = await deps.expenses.findExpense(decision.scope, expenseId);
  if (!expense) {
    throw expenseNotFound();
  }
  const view = await moneyView(deps, decision, 'expense');
  if (!view.everyone) {
    const wallet = await deps.wallets.findWallet(decision.scope, expense.walletId);
    if (wallet?.ownerMembershipId !== view.membershipId) {
      throw expenseNotFound();
    }
  }
  return expense;
}
