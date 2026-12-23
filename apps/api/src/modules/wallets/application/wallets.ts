import type {
  AdjustWalletRequest,
  CreateWalletRequest,
  SettleWalletRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ForbiddenError, ValidationError } from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthorizationEnginePort } from '../../authz/index.js';
import type { FileLookupPort } from '../../files/index.js';
import {
  type OfficeRef,
  type PageQuery,
  settlementAmount,
  type WalletCollectionPort,
  type WalletRepositoryPort,
  walletNotFound,
} from '../domain/wallets.js';
import type { OfficeDecision } from './decision.js';
import type { NumberDeps } from './numbers.js';
import type { WalletLedger } from './wallet-ledger.js';

export interface WalletUseCaseDeps extends NumberDeps {
  readonly wallets: WalletRepositoryPort;
  readonly ledger: WalletLedger;
  readonly files: FileLookupPort;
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

/**
 * Credits or reverses a staff member's wallet when they collect cash on a client payment.
 * Lock order when called from finances: `file` -> `client` -> `wallet` (here).
 */
export class WalletCollectionService implements WalletCollectionPort {
  constructor(
    private readonly deps: {
      readonly wallets: WalletRepositoryPort;
      readonly ledger: WalletLedger;
      readonly auditLog: AuditLogPort;
      readonly authorizationEngine: Pick<AuthorizationEnginePort, 'isModuleUsable'>;
    },
  ) {}

  async assertCanCollect(office: OfficeRef, memberId: string): Promise<void> {
    if (
      !(await this.deps.authorizationEngine.isModuleUsable(
        {
          tenantId: office.tenantId as Parameters<
            AuthorizationEnginePort['isModuleUsable']
          >[0]['tenantId'],
          officeId: office.officeId as Parameters<
            AuthorizationEnginePort['isModuleUsable']
          >[0]['officeId'],
        },
        'wallets',
      ))
    ) {
      throw new ConflictError(
        'WALLETS_MODULE_DISABLED',
        'The wallets module is not enabled for this office',
      );
    }
    if (!(await this.deps.wallets.isOfficeMember(office, memberId))) {
      throw new ValidationError('Request validation failed', [
        {
          field: 'receivedBy',
          message: 'Staff member must be an active member of this office',
          code: 'custom',
        },
      ]);
    }
  }

  async recordCollection(
    tx: TransactionContext,
    office: OfficeRef,
    input: {
      readonly memberId: string;
      readonly paymentId: string;
      readonly amountMinor: number;
      readonly performedBy: string | null;
      readonly actorUserId: string | null;
      readonly note?: string | null;
    },
  ): Promise<void> {
    let wallet = await this.deps.wallets.findWalletByOwner(office, input.memberId, tx);
    if (!wallet) {
      const created = await this.deps.wallets.insertWallet(
        office,
        { ownerMembershipId: input.memberId, name: 'Wallet' },
        tx,
      );
      if (created) {
        await this.deps.auditLog.record(
          {
            actorUserId: input.actorUserId,
            tenantId: office.tenantId,
            officeId: office.officeId,
            scopeType: 'office',
            action: 'office.wallet.created',
            targetType: 'wallet',
            targetId: created.id,
            metadata: {
              actorMembershipId: input.performedBy,
              ownerMembershipId: input.memberId,
              firstUse: true,
            },
          },
          tx,
        );
      }
      wallet = created ?? (await this.deps.wallets.findWalletByOwner(office, input.memberId, tx));
      if (!wallet) {
        throw walletNotFound();
      }
    }

    await this.deps.ledger.post(tx, office, {
      walletId: wallet.id,
      kind: 'collection',
      amountMinor: input.amountMinor,
      paymentId: input.paymentId,
      note: input.note ?? null,
      performedBy: input.performedBy,
    });
  }

  async reverseCollection(
    tx: TransactionContext,
    office: OfficeRef,
    input: {
      readonly memberId: string;
      readonly paymentId: string;
      readonly amountMinor: number;
      readonly performedBy: string | null;
      readonly reason: string;
    },
  ): Promise<void> {
    const wallet = await this.deps.wallets.findWalletByOwner(office, input.memberId, tx);
    if (!wallet) {
      return;
    }
    await this.deps.ledger.post(tx, office, {
      walletId: wallet.id,
      kind: 'collection_reversal',
      amountMinor: -input.amountMinor,
      paymentId: input.paymentId,
      reason: input.reason,
      performedBy: input.performedBy,
    });
  }
}
