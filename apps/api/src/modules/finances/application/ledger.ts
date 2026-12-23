import type {
  AdjustLedgerRequest,
  ListBalancesQuery,
  ListPaymentsQuery,
  RecordPaymentRequest,
  VoidPaymentRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ValidationError } from '../../../shared/errors.js';
import { addCalendarDays, getTodayDateString } from '../../../shared/timezone.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import { assertFileLinkValid, type FileLookupPort } from '../../files/index.js';
import type { WalletCollectionPort } from '../../wallets/index.js';
import {
  availableCredit,
  type ClientDirectoryPort,
  clientNotFound,
  type LedgerEntryView,
  type LedgerRepositoryPort,
  methodNotFound,
  type OfficeCurrencyReaderPort,
  type PaymentMethodRepositoryPort,
  type PaymentView,
  paymentNotFound,
  type StatementQuery,
} from '../domain/ledger.js';
import { requireOfficeCurrency, storedCurrency } from './currency.js';
import type { OfficeDecision, PaymentMethodActor } from './decision.js';
import type { LedgerService } from './ledger-service.js';
import { type NumberDeps, takePaymentNumber } from './numbers.js';

export type { OfficeDecision };

export interface LedgerUseCaseDeps extends NumberDeps {
  readonly ledger: LedgerRepositoryPort;
  readonly ledgerService: LedgerService;
  readonly clients: ClientDirectoryPort;
  readonly methods: PaymentMethodRepositoryPort;
  readonly files: FileLookupPort;
  readonly walletCollections: WalletCollectionPort;
  readonly currencies: OfficeCurrencyReaderPort;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
  /** The clock; replaced in tests. */
  readonly now?: () => Date;
}

export interface PaymentResult {
  readonly payment: PaymentView;
  readonly entry: LedgerEntryView;
}

/** Today's date in office time (`Asia/Dhaka` until offices have their own time zone). */
function today(deps: LedgerUseCaseDeps): string {
  return getTodayDateString((deps.now ?? (() => new Date()))());
}

export function auditChange(
  deps: { readonly auditLog: AuditLogPort },
  decision: PaymentMethodActor,
  event: {
    readonly action: string;
    readonly targetType: string;
    readonly targetId: string;
    readonly metadata: Record<string, unknown>;
  },
  tx: TransactionContext,
): Promise<void> {
  const scopeType = 'scopeType' in decision ? decision.scopeType : 'office';
  return deps.auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId: decision.scope.tenantId,
      officeId: decision.scope.officeId,
      scopeType,
      action: event.action,
      targetType: event.targetType,
      targetId: event.targetId,
      metadata: {
        ...(decision.actorMembershipId ? { actorMembershipId: decision.actorMembershipId } : {}),
        ...event.metadata,
      },
    },
    tx,
  );
}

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
    const officeCurrency = await requireOfficeCurrency(this.deps.currencies, scope);
    const currency = query.currency ?? officeCurrency;
    const [statement, found] = await Promise.all([
      this.deps.ledger.statement(scope, clientId, { ...query, currency, officeCurrency }),
      this.deps.ledger.balances(scope, clientId, officeCurrency),
    ]);
    /* The office currency and the one asked for are listed even with no entry. */
    const balances = [...new Set([officeCurrency, currency, ...found.map((row) => row.currency)])]
      .map(
        (code) => found.find((row) => row.currency === code) ?? { currency: code, balanceMinor: 0 },
      )
      .map((row) => ({ ...row, availableCreditMinor: availableCredit(row.balanceMinor) }));
    const balanceMinor = balances.find((row) => row.currency === currency)?.balanceMinor ?? 0;
    return {
      ...statement,
      entries: statement.entries.map((entry) => ({ ...entry, currency })),
      currency,
      balances,
      balanceMinor,
      availableCreditMinor: availableCredit(balanceMinor),
    };
  }
}

export class ListBalancesUseCase {
  constructor(private readonly deps: LedgerUseCaseDeps) {}

  async execute(input: { readonly decision: OfficeDecision; readonly query: ListBalancesQuery }) {
    const { scope } = input.decision;
    const officeCurrency = await requireOfficeCurrency(this.deps.currencies, scope);
    const { items, totalItems } = await this.deps.ledger.listBalances(scope, {
      ...input.query,
      officeCurrency,
    });
    return {
      items: items.map((row) => ({
        ...row,
        availableCreditMinor: availableCredit(row.balanceMinor),
        balances: row.balances.map((balance) => ({
          ...balance,
          availableCreditMinor: availableCredit(balance.balanceMinor),
        })),
      })),
      totalItems,
    };
  }
}

export class ListPaymentsUseCase {
  constructor(private readonly deps: LedgerUseCaseDeps) {}

  async execute(input: { readonly decision: OfficeDecision; readonly query: ListPaymentsQuery }) {
    const { scope } = input.decision;
    const officeCurrency = await requireOfficeCurrency(this.deps.currencies, scope);
    const { items, totalItems, totals } = await this.deps.ledger.listPayments(scope, {
      ...input.query,
      officeCurrency,
    });
    const shown = input.query.currency ?? officeCurrency;
    return {
      items: items.map((item) => ({ ...item, currency: item.currency ?? officeCurrency })),
      totalItems,
      totalMinor: totals.find((total) => total.currency === shown)?.totalMinor ?? 0,
      totals: [...totals],
    };
  }
}

export class GetFinanceSummaryUseCase {
  constructor(private readonly deps: LedgerUseCaseDeps) {}

  async execute(input: { readonly decision: OfficeDecision }) {
    const { scope } = input.decision;
    const from = `${today(this.deps).slice(0, 7)}-01`;
    // 31 days past the first of the month always lands in the next month; snap back to its 1st.
    const before = `${addCalendarDays(from, 31).slice(0, 7)}-01`;
    const officeCurrency = await requireOfficeCurrency(this.deps.currencies, scope);
    const found = await this.deps.ledger.summary(scope, { from, before }, officeCurrency);
    const byCurrency = [...new Set([officeCurrency, ...found.map((row) => row.currency)])].map(
      (currency) => {
        const row = found.find((candidate) => candidate.currency === currency);
        return {
          currency,
          totalOwedMinor: row?.totalOwedMinor ?? 0,
          totalCreditMinor: row?.totalCreditMinor ?? 0,
          collectedThisMonthMinor: row?.collectedMinor ?? 0,
        };
      },
    );
    const [office] = byCurrency;
    return {
      totalOwedMinor: office?.totalOwedMinor ?? 0,
      totalCreditMinor: office?.totalCreditMinor ?? 0,
      collectedThisMonthMinor: office?.collectedThisMonthMinor ?? 0,
      byCurrency,
    };
  }
}

export class RecordPaymentUseCase {
  constructor(private readonly deps: LedgerUseCaseDeps) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly clientId: string;
    readonly payment: RecordPaymentRequest;
  }): Promise<PaymentResult> {
    const { decision, clientId, payment: request } = input;
    const { scope } = decision;
    const { deps } = this;
    if (request.receivedBy) {
      await deps.walletCollections.assertCanCollect(scope, request.receivedBy);
    }
    return deps.unitOfWork.execute(async (tx) => {
      const officeCurrency = await requireOfficeCurrency(deps.currencies, scope, tx, 'lock');
      const currency = storedCurrency(request.currency, officeCurrency);
      if (request.receivedBy && currency !== officeCurrency) {
        throw new ValidationError('Request validation failed', [
          {
            field: 'receivedBy',
            message: `Cash collections into a staff wallet must use the office currency (${officeCurrency})`,
            code: 'custom',
          },
        ]);
      }
      /* Lock order: file (if any) -> client -> wallet (settlements lock wallet only, never client). */
      if (request.fileId) await deps.files.findFile(scope, request.fileId, tx);
      if (!(await deps.clients.lockClient(scope, clientId, tx))) {
        throw clientNotFound();
      }
      const method = await deps.methods.find(scope, request.methodId, tx);
      if (!method) {
        throw methodNotFound();
      }
      if (method.status === 'archived') {
        throw new ConflictError(
          'PAYMENT_METHOD_ARCHIVED',
          'This payment method is archived and cannot be used for new payments',
        );
      }
      if (request.fileId) {
        await assertFileLinkValid(
          deps.files,
          scope,
          { fileId: request.fileId, expectedClientId: clientId },
          tx,
        );
      }
      const number = await takePaymentNumber(
        deps,
        scope,
        (candidate) => deps.ledger.isPaymentNumberUsed(scope, candidate, tx),
        tx,
      );
      const payment = await deps.ledger.insertPayment(
        scope,
        {
          clientId,
          number,
          fileId: request.fileId ?? null,
          amountMinor: request.amountMinor,
          currency,
          paidOn: request.paidOn,
          methodId: method.id,
          methodName: method.name,
          reference: request.reference ?? null,
          note: request.note ?? null,
          recordedBy: decision.actorMembershipId,
          receivedBy: request.receivedBy ?? null,
        },
        tx,
      );
      const entry = await deps.ledgerService.post(tx, scope, {
        clientId,
        kind: 'payment',
        amountMinor: -request.amountMinor,
        currency,
        occurredOn: request.paidOn,
        paymentId: payment.id,
        createdBy: decision.actorMembershipId,
      });
      if (request.receivedBy) {
        await deps.walletCollections.recordCollection(tx, scope, {
          memberId: request.receivedBy,
          paymentId: payment.id,
          amountMinor: request.amountMinor,
          performedBy: decision.actorMembershipId,
          actorUserId: decision.actorUserId,
          note: request.note ?? null,
        });
      }
      await auditChange(
        deps,
        decision,
        {
          action: 'office.finance.payment.recorded',
          targetType: 'payment',
          targetId: payment.id,
          metadata: {
            clientId,
            number,
            entryId: entry.id,
            amountMinor: request.amountMinor,
            currency: entry.currency,
            method: method.name,
            ...(request.receivedBy ? { receivedBy: request.receivedBy } : {}),
          },
        },
        tx,
      );
      return { payment: { ...payment, currency: entry.currency }, entry };
    });
  }
}

export class VoidPaymentUseCase {
  constructor(private readonly deps: LedgerUseCaseDeps) {}

  execute(input: {
    readonly decision: OfficeDecision;
    readonly paymentId: string;
    readonly void: VoidPaymentRequest;
  }): Promise<PaymentResult> {
    const { decision, paymentId, void: request } = input;
    const { scope } = decision;
    const { deps } = this;
    return deps.unitOfWork.execute(async (tx) => {
      // Locks the payment, so two voids at once make one reversal.
      const existing = await deps.ledger.findPayment(scope, paymentId, tx);
      if (!existing) {
        throw paymentNotFound();
      }
      if (existing.status === 'voided') {
        throw new ConflictError('PAYMENT_ALREADY_VOIDED', 'This payment is already voided');
      }
      await deps.clients.lockClient(scope, existing.clientId, tx);
      const payment = await deps.ledger.markPaymentVoided(
        scope,
        paymentId,
        { voidedBy: decision.actorMembershipId, reason: request.reason },
        tx,
      );
      const entry = await deps.ledgerService.post(tx, scope, {
        clientId: existing.clientId,
        kind: 'payment_reversal',
        amountMinor: existing.amountMinor,
        currency: existing.currency,
        occurredOn: today(deps),
        reason: request.reason,
        paymentId,
        createdBy: decision.actorMembershipId,
      });
      if (existing.receivedBy) {
        await deps.walletCollections.reverseCollection(tx, scope, {
          memberId: existing.receivedBy,
          paymentId,
          amountMinor: existing.amountMinor,
          performedBy: decision.actorMembershipId,
          reason: request.reason,
        });
      }
      await auditChange(
        deps,
        decision,
        {
          action: 'office.finance.payment.voided',
          targetType: 'payment',
          targetId: paymentId,
          metadata: {
            clientId: existing.clientId,
            number: existing.number,
            entryId: entry.id,
            amountMinor: existing.amountMinor,
          },
        },
        tx,
      );
      return { payment: { ...payment, currency: entry.currency }, entry };
    });
  }
}

export class AdjustLedgerUseCase {
  constructor(private readonly deps: LedgerUseCaseDeps) {}

  execute(input: {
    readonly decision: OfficeDecision;
    readonly clientId: string;
    readonly adjustment: AdjustLedgerRequest;
  }): Promise<LedgerEntryView> {
    const { decision, clientId, adjustment } = input;
    const { scope } = decision;
    const { deps } = this;
    return deps.unitOfWork.execute(async (tx) => {
      const todayDate = today(deps);
      if (adjustment.occurredOn && adjustment.occurredOn > todayDate) {
        throw new ValidationError('Request validation failed', [
          {
            field: 'occurredOn',
            message: 'The date cannot be in the future',
            code: 'too_big',
          },
        ]);
      }
      const officeCurrency = await requireOfficeCurrency(deps.currencies, scope, tx, 'lock');
      if (!(await deps.clients.lockClient(scope, clientId, tx))) {
        throw clientNotFound();
      }
      const entry = await deps.ledgerService.post(tx, scope, {
        clientId,
        kind: 'adjustment',
        amountMinor: adjustment.amountMinor,
        currency: storedCurrency(adjustment.currency, officeCurrency),
        occurredOn: adjustment.occurredOn ?? todayDate,
        reason: adjustment.reason,
        createdBy: decision.actorMembershipId,
      });
      await auditChange(
        deps,
        decision,
        {
          action: 'office.finance.ledger.adjusted',
          targetType: 'client',
          targetId: clientId,
          metadata: {
            entryId: entry.id,
            amountMinor: adjustment.amountMinor,
            currency: entry.currency,
          },
        },
        tx,
      );
      return entry;
    });
  }
}
