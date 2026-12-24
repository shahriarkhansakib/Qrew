import { describe, expect, it } from 'vitest';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { NewLedgerEntry } from '../domain/ledger.js';
import type { OfficeDecision } from './decision.js';
import {
  AdjustLedgerUseCase,
  GetFinanceSummaryUseCase,
  type LedgerUseCaseDeps,
  RecordPaymentUseCase,
  VoidPaymentUseCase,
} from './ledger.js';

const decision = {
  scope: { tenantId: 't', officeId: 'o' },
  actorUserId: null,
  actorMembershipId: 'm',
} as unknown as OfficeDecision;

function setup(now: Date) {
  const posted: NewLedgerEntry[] = [];
  let summaryMonth: { from: string; before: string } | undefined;
  const deps = {
    ledger: {
      findPayment: async () => ({
        id: 'p',
        clientId: 'c',
        number: 'MR-0001',
        amountMinor: 100,
        status: 'recorded',
      }),
      insertPayment: async (_office: unknown, payment: object) => ({ createdAt: now, ...payment }),
      markPaymentVoided: async () => ({ id: 'p' }),
      summary: async (_office: unknown, month: { from: string; before: string }) => {
        summaryMonth = month;
        return [];
      },
    },
    ledgerService: {
      post: async (_tx: unknown, _office: unknown, entry: NewLedgerEntry) => {
        posted.push(entry);
        return { id: 'e', createdAt: now, ...entry };
      },
    },
    currencies: {
      findCurrency: async () => 'BDT',
      lockCurrencyForRead: async () => 'BDT',
    },
    clients: { lockClient: async () => ({ id: 'c' }) },
    methods: { find: async () => ({ id: 'm', name: 'Cash', status: 'active' }) },
    moduleConfig: { findModuleConfig: async () => null },
    numbering: { take: async () => ({ number: 'MR-0001' }) },
    unitOfWork: { execute: <T>(fn: (tx: TransactionContext) => Promise<T>) => fn({} as never) },
    idempotentWrites: {
      execute: <T>(_once: unknown, write: (tx: TransactionContext) => Promise<T>) =>
        write({} as never),
    },
    auditLog: { record: async () => undefined },
    now: () => now,
  } as unknown as LedgerUseCaseDeps;
  return { deps, posted, month: () => summaryMonth };
}

// 19:00 UTC on 9 March is 01:00 on 10 March in Dhaka (UTC+6).
const JUST_AFTER_DHAKA_MIDNIGHT = new Date('2026-03-09T19:00:00Z');

describe('server-dated ledger entries use Dhaka office time', () => {
  describe('happy paths', () => {
    it('dates a reversal on the Dhaka day, not the UTC day', async () => {
      const { deps, posted } = setup(JUST_AFTER_DHAKA_MIDNIGHT);
      await new VoidPaymentUseCase(deps).execute({
        decision,
        paymentId: 'p',
        void: { reason: 'Bounced' },
      });
      expect(posted[0]).toMatchObject({ kind: 'payment_reversal', occurredOn: '2026-03-10' });
    });

    it('dates an adjustment on the Dhaka day by default', async () => {
      const { deps, posted } = setup(JUST_AFTER_DHAKA_MIDNIGHT);
      await new AdjustLedgerUseCase(deps).execute({
        decision,
        clientId: 'c',
        adjustment: { amountMinor: 5, reason: 'Fix' },
      });
      expect(posted[0]?.occurredOn).toBe('2026-03-10');
    });
  });

  describe('edge cases', () => {
    it('accepts an adjustment dated today in Dhaka even though that is tomorrow in UTC', async () => {
      const { deps, posted } = setup(JUST_AFTER_DHAKA_MIDNIGHT);
      await new AdjustLedgerUseCase(deps).execute({
        decision,
        clientId: 'c',
        adjustment: { amountMinor: 5, reason: 'Fix', occurredOn: '2026-03-10' },
      });
      expect(posted[0]?.occurredOn).toBe('2026-03-10');
    });

    it('accepts a payment dated today in Dhaka just after midnight', async () => {
      const { deps, posted } = setup(JUST_AFTER_DHAKA_MIDNIGHT);
      await new RecordPaymentUseCase(deps).execute({
        decision,
        clientId: 'c',
        payment: { amountMinor: 5, methodId: 'm', paidOn: '2026-03-10' },
      });
      expect(posted[0]).toMatchObject({ kind: 'payment', occurredOn: '2026-03-10' });
    });

    it('takes "this month" from Dhaka time at a month boundary', async () => {
      // 20:00 UTC on 31 January is already 1 February in Dhaka.
      const { deps, month } = setup(new Date('2026-01-31T20:00:00Z'));
      await new GetFinanceSummaryUseCase(deps).execute({ decision });
      expect(month()).toEqual({ from: '2026-02-01', before: '2026-03-01' });
    });

    it('rolls December over to January', async () => {
      const { deps, month } = setup(new Date('2026-12-15T10:00:00Z'));
      await new GetFinanceSummaryUseCase(deps).execute({ decision });
      expect(month()).toEqual({ from: '2026-12-01', before: '2027-01-01' });
    });
  });

  describe('error cases', () => {
    it('rejects a payment dated after today in Dhaka', async () => {
      const { deps, posted } = setup(JUST_AFTER_DHAKA_MIDNIGHT);
      await expect(
        new RecordPaymentUseCase(deps).execute({
          decision,
          clientId: 'c',
          payment: { amountMinor: 5, methodId: 'm', paidOn: '2026-03-11' },
        }),
      ).rejects.toMatchObject({ statusCode: 422 });
      expect(posted).toHaveLength(0);
    });

    it('rejects an adjustment dated after today in Dhaka', async () => {
      const { deps, posted } = setup(JUST_AFTER_DHAKA_MIDNIGHT);
      await expect(
        new AdjustLedgerUseCase(deps).execute({
          decision,
          clientId: 'c',
          adjustment: { amountMinor: 5, reason: 'Fix', occurredOn: '2026-03-11' },
        }),
      ).rejects.toMatchObject({ statusCode: 422 });
      expect(posted).toHaveLength(0);
    });
  });
});
