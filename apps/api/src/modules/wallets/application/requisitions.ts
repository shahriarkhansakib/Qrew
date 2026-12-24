import type { CreateRequisitionRequest } from '@qrew/contracts';
import { ConflictError } from '../../../shared/errors.js';
import { assertFileLinkValid } from '../../files/index.js';
import {
  type RequisitionQuery,
  type RequisitionRecord,
  requisitionNotFound,
  requisitionStateConflict,
} from '../domain/wallets.js';
import type { OfficeDecision } from './decision.js';
import { takeNumber } from './numbers.js';
import { type FlaggedRequisition, flagRequisition, readControls } from './requisition-flags.js';
import { findVisibleWallet, moneyView } from './visibility.js';
import { ensureOwnWallet, type WalletUseCaseDeps } from './wallets.js';

/** Only the first step exists today; a chain adds steps, so every decision names its step. */
const FIRST_STEP = 1;

function audit(
  deps: WalletUseCaseDeps,
  decision: OfficeDecision,
  action: string,
  requisitionId: string,
  metadata: Record<string, unknown>,
  tx: Parameters<WalletUseCaseDeps['auditLog']['record']>[1],
) {
  return deps.auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId: decision.scope.tenantId,
      officeId: decision.scope.officeId,
      scopeType: 'office',
      action,
      targetType: 'requisition',
      targetId: requisitionId,
      metadata: { actorMembershipId: decision.actorMembershipId, ...metadata },
    },
    tx,
  );
}

/** What the audit log keeps about a decision, whatever the switches say. */
function decisionFacts(decision: OfficeDecision, requisition: RequisitionRecord) {
  return {
    walletId: requisition.walletId,
    requestedAmountMinor: requisition.requestedAmountMinor,
    actorIsRequester:
      requisition.requestedBy !== null && requisition.requestedBy === decision.actorMembershipId,
  };
}

/** Runs the change, then adds the flags whose switch is on. */
async function flagged(
  deps: WalletUseCaseDeps,
  decision: OfficeDecision,
  change: Promise<RequisitionRecord>,
): Promise<FlaggedRequisition> {
  const requisition = await change;
  return flagRequisition(requisition, await readControls(deps, decision.scope));
}

export class CreateRequisitionUseCase {
  constructor(private readonly deps: WalletUseCaseDeps) {}

  async execute(input: { decision: OfficeDecision; request: CreateRequisitionRequest }) {
    const { decision, request } = input;
    if (request.walletId) {
      await findVisibleWallet(this.deps, decision, request.walletId);
    }
    const created = this.deps.unitOfWork.execute(async (tx) => {
      const wallet = await ensureOwnWallet(this.deps, decision, request.walletId, tx);
      if (request.fileId) {
        await assertFileLinkValid(this.deps.files, decision.scope, { fileId: request.fileId }, tx);
      }
      const number = await takeNumber(
        this.deps,
        'requisition',
        decision.scope,
        (candidate) => this.deps.wallets.isRequisitionNumberUsed(decision.scope, candidate, tx),
        tx,
      );
      const requisition = await this.deps.wallets.insertRequisition(
        decision.scope,
        {
          number,
          walletId: wallet.id,
          fileId: request.fileId ?? null,
          requestedBy: decision.actorMembershipId,
          requestedAmountMinor: request.amountMinor,
          purpose: request.purpose,
        },
        tx,
      );
      await audit(
        this.deps,
        decision,
        'office.requisition.created',
        requisition.id,
        {
          number,
          walletId: wallet.id,
          fileId: request.fileId ?? null,
          amountMinor: request.amountMinor,
        },
        tx,
      );
      return requisition;
    });
    return flagged(this.deps, decision, created);
  }
}

export class ListRequisitionsUseCase {
  constructor(private readonly deps: WalletUseCaseDeps) {}

  async execute({ decision, query }: { decision: OfficeDecision; query: RequisitionQuery }) {
    const view = await moneyView(this.deps, decision, 'requisition');
    const [page, controls] = await Promise.all([
      this.deps.wallets.listRequisitions(decision.scope, view, query),
      readControls(this.deps, decision.scope),
    ]);
    return { ...page, items: page.items.map((item) => flagRequisition(item, controls)) };
  }
}

abstract class DecideRequisition {
  constructor(protected readonly deps: WalletUseCaseDeps) {}

  protected decide(
    decision: OfficeDecision,
    requisitionId: string,
    outcome: 'approve' | 'reject',
    reason: string | null,
    approvedAmountMinor: number | null = null,
  ) {
    const decided = this.deps.unitOfWork.execute(async (tx) => {
      const requisition = await this.deps.wallets.findRequisition(
        decision.scope,
        requisitionId,
        tx,
      );
      if (!requisition) {
        throw requisitionNotFound();
      }
      // Approving needs a pending requisition; rejecting also works until it is disbursed.
      const decidable =
        requisition.status === 'pending' ||
        (outcome === 'reject' && requisition.status === 'approved');
      if (!decidable) {
        throw requisitionStateConflict(outcome, requisition.status);
      }
      await this.deps.wallets.recordDecision(
        decision.scope,
        requisitionId,
        {
          step: requisition.decisions.length + FIRST_STEP,
          decision: outcome,
          decidedBy: decision.actorMembershipId,
          reason,
          approvedAmountMinor,
        },
        outcome === 'approve' ? 'approved' : 'rejected',
        tx,
      );
      await audit(
        this.deps,
        decision,
        `office.requisition.${outcome === 'approve' ? 'approved' : 'rejected'}`,
        requisitionId,
        {
          ...decisionFacts(decision, requisition),
          approvedAmountMinor:
            outcome === 'approve'
              ? (approvedAmountMinor ?? requisition.requestedAmountMinor)
              : null,
          reason,
        },
        tx,
      );
      const updated = await this.deps.wallets.findRequisition(decision.scope, requisitionId, tx);
      if (!updated) {
        throw requisitionNotFound();
      }
      return updated;
    });
    return flagged(this.deps, decision, decided);
  }
}

export class ApproveRequisitionUseCase extends DecideRequisition {
  execute(input: {
    decision: OfficeDecision;
    requisitionId: string;
    note?: string;
    approvedAmountMinor?: number;
  }) {
    return this.decide(
      input.decision,
      input.requisitionId,
      'approve',
      input.note ?? null,
      input.approvedAmountMinor ?? null,
    );
  }
}

export class RejectRequisitionUseCase extends DecideRequisition {
  execute(input: { decision: OfficeDecision; requisitionId: string; reason: string }) {
    return this.decide(input.decision, input.requisitionId, 'reject', input.reason);
  }
}

export class DisburseRequisitionUseCase {
  constructor(private readonly deps: WalletUseCaseDeps) {}

  execute(input: { decision: OfficeDecision; requisitionId: string }) {
    const { decision, requisitionId } = input;
    const paid = this.deps.unitOfWork.execute(async (tx) => {
      const requisition = await this.deps.wallets.findRequisition(
        decision.scope,
        requisitionId,
        tx,
      );
      if (!requisition) {
        throw requisitionNotFound();
      }
      if (requisition.status !== 'approved') {
        throw requisitionStateConflict('disburse', requisition.status);
      }
      const payout = requisition.approvedAmountMinor ?? requisition.requestedAmountMinor;
      const entry = await this.deps.ledger.post(tx, decision.scope, {
        walletId: requisition.walletId,
        kind: 'disbursement',
        amountMinor: payout,
        requisitionId,
        performedBy: decision.actorMembershipId,
      });
      await this.deps.wallets.markDisbursed(
        decision.scope,
        requisitionId,
        decision.actorMembershipId,
        tx,
      );
      await audit(
        this.deps,
        decision,
        'office.requisition.disbursed',
        requisitionId,
        {
          ...decisionFacts(decision, requisition),
          approvedAmountMinor: payout,
          amountMinor: payout,
          transactionId: entry.id,
        },
        tx,
      );
      const updated = await this.deps.wallets.findRequisition(decision.scope, requisitionId, tx);
      if (!updated) {
        throw new ConflictError('REQUISITION_STATE_CONFLICT', 'Requisition changed');
      }
      return updated;
    });
    return flagged(this.deps, decision, paid);
  }
}
