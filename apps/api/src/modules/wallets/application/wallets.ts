import type {
  AdjustWalletRequest,
  CreateWalletRequest,
  SettleWalletRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ForbiddenError, ValidationError } from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { FileLookupPort } from '../../files/index.js';
import { type IdempotentWrites, personalRequest } from '../../idempotency/index.js';
import {
  type OfficeCurrencyPort,
  type PageQuery,
  settlementAmount,
  type WalletQuery,
  type WalletRepositoryPort,
  walletNotFound,
} from '../domain/wallets.js';
import type { OfficeDecision } from './decision.js';
import { toTransactionDto } from './dto.js';
import type { NumberDeps } from './numbers.js';
import { findVisibleWallet, moneyView, type VisibilityDeps } from './visibility.js';
import type { WalletLedger } from './wallet-ledger.js';

export interface WalletUseCaseDeps extends NumberDeps {
  readonly access: VisibilityDeps['access'];
  readonly wallets: WalletRepositoryPort;
  readonly ledger: WalletLedger;
  readonly files: FileLookupPort;
  readonly currencies: OfficeCurrencyPort;
  readonly unitOfWork: UnitOfWorkPort;
  readonly idempotentWrites: IdempotentWrites;
  readonly auditLog: AuditLogPort;
}

function audit(
  deps: WalletUseCaseDeps,
  decision: OfficeDecision,
  action: string,
  targetId: string,
  metadata: Record<string, unknown>,
  tx: Parameters<AuditLogPort['record']>[1],
) {
  return deps.auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId: decision.scope.tenantId,
      officeId: decision.scope.officeId,
      scopeType: 'office',
      action,
      targetType: 'wallet',
      targetId,
      metadata: { actorMembershipId: decision.actorMembershipId, ...metadata },
    },
    tx,
  );
}

export class CreateWalletUseCase {
  constructor(private readonly deps: WalletUseCaseDeps) {}

  async execute(input: { decision: OfficeDecision; request: CreateWalletRequest }) {
    const { decision, request } = input;
    const office = decision.scope;
    if (!(await this.deps.wallets.isOfficeMember(office, request.ownerMembershipId))) {
      throw new ValidationError('Request validation failed', [
        {
          field: 'ownerMembershipId',
          message: 'Not an active member of this office',
          code: 'not_office_member',
        },
      ]);
    }
    return this.deps.unitOfWork.execute(async (tx) => {
      const wallet = await this.deps.wallets.insertWallet(
        office,
        {
          ownerMembershipId: request.ownerMembershipId,
          name: request.name ?? 'Wallet',
        },
        tx,
      );
      if (!wallet) {
        throw new ConflictError('WALLET_EXISTS', 'This member already has a wallet in this office');
      }
      await audit(
        this.deps,
        decision,
        'office.wallet.created',
        wallet.id,
        {
          ownerMembershipId: wallet.ownerMembershipId,
        },
        tx,
      );
      return { ...wallet, balanceMinor: 0 };
    });
  }
}

export class ListWalletsUseCase {
  constructor(private readonly deps: WalletUseCaseDeps) {}

  async execute(input: { decision: OfficeDecision; query: WalletQuery }) {
    const view = await moneyView(this.deps, input.decision, 'wallet');
    return this.deps.wallets.listWallets(input.decision.scope, view, input.query);
  }
}

export class GetWalletUseCase {
  constructor(private readonly deps: WalletUseCaseDeps) {}

  async execute(input: { decision: OfficeDecision; walletId: string }) {
    const office = input.decision.scope;
    const wallet = await findVisibleWallet(this.deps, input.decision, input.walletId);
    const balanceMinor = await this.deps.wallets.getBalance(office, wallet.id);
    return { ...wallet, balanceMinor };
  }
}

export class GetWalletStatementUseCase {
  constructor(private readonly deps: WalletUseCaseDeps) {}

  async execute(input: { decision: OfficeDecision; walletId: string; query: PageQuery }) {
    const office = input.decision.scope;
    const wallet = await findVisibleWallet(this.deps, input.decision, input.walletId);
    const [page, balanceMinor] = await Promise.all([
      this.deps.wallets.listTransactions(office, wallet.id, input.query),
      this.deps.wallets.getBalance(office, wallet.id),
    ]);
    return { ...page, balanceMinor };
  }
}

export class SettleWalletUseCase {
  constructor(private readonly deps: WalletUseCaseDeps) {}

  async execute(input: {
    decision: OfficeDecision;
    walletId: string;
    request: SettleWalletRequest;
    idempotencyKey?: string;
  }) {
    const { decision, walletId, request } = input;
    await findVisibleWallet(this.deps, decision, walletId);
    const target = { walletId, request };
    const once = personalRequest(decision, 'wallet_settlement', input.idempotencyKey, target);
    return this.deps.idempotentWrites.execute(once, async (tx) => {
      const entry = await this.deps.ledger.post(tx, decision.scope, {
        walletId,
        kind: request.kind,
        amountMinor: settlementAmount(request.kind, request.amountMinor),
        note: request.note ?? null,
        performedBy: decision.actorMembershipId,
      });
      await audit(
        this.deps,
        decision,
        `office.wallet.${request.kind}`,
        walletId,
        {
          transactionId: entry.id,
          amountMinor: entry.amountMinor,
        },
        tx,
      );
      return toTransactionDto(entry);
    });
  }
}

export class AdjustWalletUseCase {
  constructor(private readonly deps: WalletUseCaseDeps) {}

  async execute(input: {
    decision: OfficeDecision;
    walletId: string;
    request: AdjustWalletRequest;
    idempotencyKey?: string;
  }) {
    const { decision, walletId, request } = input;
    await findVisibleWallet(this.deps, decision, walletId);
    const target = { walletId, request };
    const once = personalRequest(decision, 'wallet_adjustment', input.idempotencyKey, target);
    return this.deps.idempotentWrites.execute(once, async (tx) => {
      const entry = await this.deps.ledger.post(tx, decision.scope, {
        walletId,
        kind: 'adjustment',
        amountMinor: request.amountMinor,
        reason: request.reason,
        performedBy: decision.actorMembershipId,
      });
      await audit(
        this.deps,
        decision,
        'office.wallet.adjusted',
        walletId,
        {
          transactionId: entry.id,
          amountMinor: entry.amountMinor,
          reason: request.reason,
        },
        tx,
      );
      return toTransactionDto(entry);
    });
  }
}

/**
 * The actor's wallet for a requisition or expense. With `walletId` it must be their own
 * (`403 NOT_WALLET_OWNER`); without, their wallet in this office is used and opened on
 * first use. The unique index on `(office, owner)` makes two first requests safe: the
 * loser of the insert reads the winner's row. Locks the wallet row.
 */
export async function ensureOwnWallet(
  deps: Pick<WalletUseCaseDeps, 'wallets' | 'auditLog'>,
  decision: OfficeDecision,
  walletId: string | undefined,
  tx: TransactionContext,
) {
  const owner = decision.actorMembershipId;
  if (walletId) {
    const wallet = await deps.wallets.findWallet(decision.scope, walletId, tx);
    if (!wallet) {
      throw walletNotFound();
    }
    if (wallet.ownerMembershipId !== owner) {
      throw new ForbiddenError('NOT_WALLET_OWNER', 'You can only use your own wallet');
    }
    return wallet;
  }
  if (!owner) {
    throw new ForbiddenError('NOT_WALLET_OWNER', 'Only an office member has a wallet');
  }
  const existing = await deps.wallets.findWalletByOwner(decision.scope, owner, tx);
  if (existing) {
    return existing;
  }
  const created = await deps.wallets.insertWallet(
    decision.scope,
    { ownerMembershipId: owner, name: 'Wallet' },
    tx,
  );
  if (created) {
    await deps.auditLog.record(
      {
        actorUserId: decision.actorUserId,
        tenantId: decision.scope.tenantId,
        officeId: decision.scope.officeId,
        scopeType: 'office',
        action: 'office.wallet.created',
        targetType: 'wallet',
        targetId: created.id,
        metadata: { actorMembershipId: owner, ownerMembershipId: owner, firstUse: true },
      },
      tx,
    );
  }
  // Lost the race: the other transaction's wallet exists once it commits, and this read waits for it.
  const wallet = created ?? (await deps.wallets.findWalletByOwner(decision.scope, owner, tx));
  if (!wallet) {
    throw walletNotFound();
  }
  return wallet;
}
