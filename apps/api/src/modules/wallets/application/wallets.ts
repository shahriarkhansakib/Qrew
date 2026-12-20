import type {
  AdjustWalletRequest,
  CreateWalletRequest,
  SettleWalletRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ForbiddenError, ValidationError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import {
  type PageQuery,
  settlementAmount,
  type WalletRepositoryPort,
  walletNotFound,
} from '../domain/wallets.js';
import type { OfficeDecision } from './decision.js';
import type { WalletLedger } from './wallet-ledger.js';

export interface WalletUseCaseDeps {
  readonly wallets: WalletRepositoryPort;
  readonly ledger: WalletLedger;
  readonly unitOfWork: UnitOfWorkPort;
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

  execute(input: { decision: OfficeDecision; query: PageQuery }) {
    return this.deps.wallets.listWallets(input.decision.scope, input.query);
  }
}

export class GetWalletUseCase {
  constructor(private readonly deps: WalletUseCaseDeps) {}

  async execute(input: { decision: OfficeDecision; walletId: string }) {
    const office = input.decision.scope;
    const wallet = await this.deps.wallets.findWallet(office, input.walletId);
    if (!wallet) {
      throw walletNotFound();
    }
    const balanceMinor = await this.deps.wallets.getBalance(office, wallet.id);
    return { ...wallet, balanceMinor };
  }
}

export class GetWalletStatementUseCase {
  constructor(private readonly deps: WalletUseCaseDeps) {}

  async execute(input: { decision: OfficeDecision; walletId: string; query: PageQuery }) {
    const office = input.decision.scope;
    const wallet = await this.deps.wallets.findWallet(office, input.walletId);
    if (!wallet) {
      throw walletNotFound();
    }
    const [page, balanceMinor] = await Promise.all([
      this.deps.wallets.listTransactions(office, wallet.id, input.query),
      this.deps.wallets.getBalance(office, wallet.id),
    ]);
    return { ...page, balanceMinor };
  }
}

export class SettleWalletUseCase {
  constructor(private readonly deps: WalletUseCaseDeps) {}

  execute(input: { decision: OfficeDecision; walletId: string; request: SettleWalletRequest }) {
    const { decision, walletId, request } = input;
    return this.deps.unitOfWork.execute(async (tx) => {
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
      return entry;
    });
  }
}

export class AdjustWalletUseCase {
  constructor(private readonly deps: WalletUseCaseDeps) {}

  execute(input: { decision: OfficeDecision; walletId: string; request: AdjustWalletRequest }) {
    const { decision, walletId, request } = input;
    return this.deps.unitOfWork.execute(async (tx) => {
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
      return entry;
    });
  }
}

/** The wallet must belong to the actor: requisitions and expenses are made on one's own wallet. */
export async function requireOwnWallet(
  wallets: WalletRepositoryPort,
  decision: OfficeDecision,
  walletId: string,
  tx?: Parameters<WalletRepositoryPort['findWallet']>[2],
) {
  const wallet = await wallets.findWallet(decision.scope, walletId, tx);
  if (!wallet) {
    throw walletNotFound();
  }
  if (wallet.ownerMembershipId !== decision.actorMembershipId) {
    throw new ForbiddenError('NOT_WALLET_OWNER', 'You can only use your own wallet');
  }
  return wallet;
}
