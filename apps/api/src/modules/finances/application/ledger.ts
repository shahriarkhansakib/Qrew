import type {
  AdjustLedgerRequest,
  ApplyCreditRequest,
  RecordPaymentRequest,
  VoidPaymentRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthorizationDecision, OfficeId, TenantId } from '../../authz/index.js';
import {
  availableCredit,
  type ClientDirectoryPort,
  clientNotFound,
  type LedgerEntryView,
  type LedgerRepositoryPort,
  type PaymentRecord,
  paymentNotFound,
  type StatementQuery,
} from '../domain/ledger.js';
import type { LedgerService } from './ledger-service.js';

export type OfficeDecision = AuthorizationDecision<{
  readonly kind: 'office';
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}>;

export interface LedgerUseCaseDeps {
  readonly ledger: LedgerRepositoryPort;
  readonly ledgerService: LedgerService;
  readonly clients: ClientDirectoryPort;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
  /** Today's statement date; replaced in tests. */
  readonly today?: () => string;
}

export interface PaymentResult {
  readonly payment: PaymentRecord;
  readonly entry: LedgerEntryView;
}

const todayUtc = () => new Date().toISOString().slice(0, 10);

export class GetClientLedgerUseCase {
  constructor(private readonly deps: LedgerUseCaseDeps) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly clientId: string;
    readonly query: StatementQuery;
  }) {
    const { decision, clientId, query } = input;
    const { scope } = decision;
    if (!(await this.deps.clients.clientExists(scope, clientId))) {
      throw clientNotFound();
    }
    const [statement, totals] = await Promise.all([
      this.deps.ledger.statement(scope, clientId, query),
      this.deps.ledger.totals(scope, clientId),
    ]);
    return {
      ...statement,
      balanceMinor: totals.balanceMinor,
      availableCreditMinor: availableCredit(totals),
    };
  }
}

abstract class LedgerWriteUseCase {
  constructor(protected readonly deps: LedgerUseCaseDeps) {}

  protected today(): string {
    return (this.deps.today ?? todayUtc)();
  }

  protected audit(
    decision: OfficeDecision,
    action: string,
    targetType: 'payment' | 'client',
    targetId: string,
    metadata: Record<string, unknown>,
    tx: Parameters<AuditLogPort['record']>[1],
  ): Promise<void> {
    return this.deps.auditLog.record(
      {
        actorUserId: decision.actorUserId,
        tenantId: decision.scope.tenantId,
        officeId: decision.scope.officeId,
        scopeType: 'office',
        action,
        targetType,
        targetId,
        metadata: { actorMembershipId: decision.actorMembershipId, ...metadata },
      },
      tx,
    );
  }
}

export class RecordPaymentUseCase extends LedgerWriteUseCase {
  execute(input: {
    readonly decision: OfficeDecision;
    readonly clientId: string;
    readonly payment: RecordPaymentRequest;
  }): Promise<PaymentResult> {
    const { decision, clientId, payment: request } = input;
    const { scope } = decision;
    return this.deps.unitOfWork.execute(async (tx) => {
      if (!(await this.deps.clients.lockClient(scope, clientId, tx))) {
        throw clientNotFound();
      }
      const payment = await this.deps.ledger.insertPayment(
        scope,
        {
          clientId,
          amountMinor: request.amountMinor,
          paidOn: request.paidOn,
          method: request.method,
          reference: request.reference ?? null,
          note: request.note ?? null,
          recordedBy: decision.actorMembershipId,
        },
        tx,
      );
      const entry = await this.deps.ledgerService.post(tx, scope, {
        clientId,
        kind: 'payment',
        amountMinor: -request.amountMinor,
        occurredOn: request.paidOn,
        paymentId: payment.id,
        createdBy: decision.actorMembershipId,
      });
      await this.audit(
        decision,
        'office.finance.payment.recorded',
        'payment',
        payment.id,
        {
          clientId,
          entryId: entry.id,
          amountMinor: request.amountMinor,
          method: request.method,
        },
        tx,
      );
      return { payment, entry };
    });
  }
}

export class VoidPaymentUseCase extends LedgerWriteUseCase {
  execute(input: {
    readonly decision: OfficeDecision;
    readonly paymentId: string;
    readonly void: VoidPaymentRequest;
  }): Promise<PaymentResult> {
    const { decision, paymentId, void: request } = input;
    const { scope } = decision;
    return this.deps.unitOfWork.execute(async (tx) => {
      // Locks the payment, so two voids at once make one reversal.
      const existing = await this.deps.ledger.findPayment(scope, paymentId, tx);
      if (!existing) {
        throw paymentNotFound();
      }
      if (existing.status === 'voided') {
        throw new ConflictError('PAYMENT_ALREADY_VOIDED', 'This payment is already voided');
      }
      await this.deps.clients.lockClient(scope, existing.clientId, tx);
      // Voiding removes credit; it cannot take back credit that is already set aside.
      const totals = await this.deps.ledger.totals(scope, existing.clientId, tx);
      const creditAfter = Math.max(0, -(totals.balanceMinor + existing.amountMinor));
      if (totals.appliedMinor > creditAfter) {
        throw new ConflictError(
          'PAYMENT_CREDIT_ALREADY_APPLIED',
          'Credit from this payment has already been applied',
        );
      }
      const payment = await this.deps.ledger.markPaymentVoided(
        scope,
        paymentId,
        { voidedBy: decision.actorMembershipId, reason: request.reason },
        tx,
      );
      const entry = await this.deps.ledgerService.post(tx, scope, {
        clientId: existing.clientId,
        kind: 'payment_reversal',
        amountMinor: existing.amountMinor,
        occurredOn: this.today(),
        reason: request.reason,
        paymentId,
        createdBy: decision.actorMembershipId,
      });
      await this.audit(
        decision,
        'office.finance.payment.voided',
        'payment',
        paymentId,
        { clientId: existing.clientId, entryId: entry.id, amountMinor: existing.amountMinor },
        tx,
      );
      return { payment, entry };
    });
  }
}

export class ApplyCreditUseCase extends LedgerWriteUseCase {
  execute(input: {
    readonly decision: OfficeDecision;
    readonly clientId: string;
    readonly credit: ApplyCreditRequest;
  }): Promise<LedgerEntryView> {
    const { decision, clientId, credit } = input;
    const { scope } = decision;
    return this.deps.unitOfWork.execute(async (tx) => {
      if (!(await this.deps.clients.lockClient(scope, clientId, tx))) {
        throw clientNotFound();
      }
      const available = availableCredit(await this.deps.ledger.totals(scope, clientId, tx));
      if (credit.amountMinor > available) {
        throw new ConflictError(
          'INSUFFICIENT_CREDIT',
          'The client has less credit than the amount to apply',
          undefined,
          { availableCreditMinor: available },
        );
      }
      const entry = await this.deps.ledgerService.post(tx, scope, {
        clientId,
        kind: 'credit_applied',
        amountMinor: 0,
        appliedMinor: credit.amountMinor,
        occurredOn: this.today(),
        reason: credit.note ?? null,
        createdBy: decision.actorMembershipId,
      });
      await this.audit(
        decision,
        'office.finance.credit.applied',
        'client',
        clientId,
        { entryId: entry.id, appliedMinor: credit.amountMinor },
        tx,
      );
      return entry;
    });
  }
}

export class AdjustLedgerUseCase extends LedgerWriteUseCase {
  execute(input: {
    readonly decision: OfficeDecision;
    readonly clientId: string;
    readonly adjustment: AdjustLedgerRequest;
  }): Promise<LedgerEntryView> {
    const { decision, clientId, adjustment } = input;
    const { scope } = decision;
    return this.deps.unitOfWork.execute(async (tx) => {
      if (!(await this.deps.clients.lockClient(scope, clientId, tx))) {
        throw clientNotFound();
      }
      const entry = await this.deps.ledgerService.post(tx, scope, {
        clientId,
        kind: 'adjustment',
        amountMinor: adjustment.amountMinor,
        occurredOn: this.today(),
        reason: adjustment.reason,
        createdBy: decision.actorMembershipId,
      });
      await this.audit(
        decision,
        'office.finance.ledger.adjusted',
        'client',
        clientId,
        { entryId: entry.id, amountMinor: adjustment.amountMinor },
        tx,
      );
      return entry;
    });
  }
}
