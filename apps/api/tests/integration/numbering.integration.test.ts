import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DrizzleUnitOfWork } from '../../src/db/client.js';
import type { NumberingService } from '../../src/modules/numbering/index.js';
import type { TransactionContext } from '../../src/shared/unit-of-work.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

describe('Numbering service', () => {
  let harness: TestHarness;
  let numbering: NumberingService;

  beforeAll(async () => {
    harness = await createTestHarness();
    numbering = harness.container.numbering;
  });

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness.close();
  });

  async function seedOffice(slug: string) {
    const { tenancyRepo } = harness.container;
    const tenant = await tenancyRepo.insertTenant({ name: slug, slug });
    const office = await tenancyRepo.insertOffice({
      tenantId: tenant.id,
      name: 'Main',
      slug: 'main',
    });
    return { tenantId: tenant.id, officeId: office.id };
  }

  function inTx<T>(fn: (tx: TransactionContext) => Promise<T>): Promise<T> {
    return new DrizzleUnitOfWork(harness.container.db).execute(fn);
  }

  const invoice = (scope: string, now: Date, resetPeriod?: 'never' | 'yearly' | 'monthly') => ({
    scope,
    format: 'INV-{YYYY}-{SEQ:4}',
    resetPeriod,
    now,
  });
  const JAN_2026 = new Date('2026-01-15T10:00:00Z');

  describe('happy paths', () => {
    it('takes INV-2026-0001, then 0002', async () => {
      const office = await seedOffice('happy-1');
      const req = invoice('invoices', JAN_2026);

      const first = await inTx((tx) => numbering.take(office, req, tx));
      const second = await inTx((tx) => numbering.take(office, req, tx));

      expect([first.number, second.number]).toEqual(['INV-2026-0001', 'INV-2026-0002']);
    });

    it('starts again at 1 in the new year with a yearly reset', async () => {
      const office = await seedOffice('happy-2');
      await inTx((tx) => numbering.take(office, invoice('invoices', JAN_2026, 'yearly'), tx));
      await inTx((tx) => numbering.take(office, invoice('invoices', JAN_2026, 'yearly'), tx));

      const next = await inTx((tx) =>
        numbering.take(office, invoice('invoices', new Date('2027-01-02T00:00:00Z'), 'yearly'), tx),
      );

      expect(next.number).toBe('INV-2027-0001');
    });

    it('keeps two counters on one owner independent', async () => {
      const office = await seedOffice('happy-3');
      const draft = { scope: 'invoice_template:t1:draft', format: 'DR-{SEQ:3}', now: JAN_2026 };
      const issued = { scope: 'invoice_template:t1:issued', format: 'INV-{SEQ:3}', now: JAN_2026 };

      await inTx((tx) => numbering.take(office, draft, tx));
      await inTx((tx) => numbering.take(office, draft, tx));
      const firstIssued = await inTx((tx) => numbering.take(office, issued, tx));
      const thirdDraft = await inTx((tx) => numbering.take(office, draft, tx));

      expect(firstIssued.number).toBe('INV-001');
      expect(thirdDraft.number).toBe('DR-003');
    });

    it('previews the next number without taking it', async () => {
      const office = await seedOffice('happy-4');
      const req = invoice('invoices', JAN_2026);
      await inTx((tx) => numbering.take(office, req, tx));

      const preview = await numbering.previewNext(office, req);
      const taken = await inTx((tx) => numbering.take(office, req, tx));

      expect(preview.number).toBe('INV-2026-0002');
      expect(taken.number).toBe('INV-2026-0002');
    });
  });

  describe('edge cases', () => {
    it('gives 50 parallel takes 50 distinct, gapless numbers', async () => {
      const office = await seedOffice('edge-1');
      const req = { scope: 'orders', format: '{SEQ}', now: JAN_2026 };

      const taken = await Promise.all(
        Array.from({ length: 50 }, () => inTx((tx) => numbering.take(office, req, tx))),
      );

      expect(taken.map((t) => t.seq).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 50 }, (_, i) => i + 1),
      );
    });

    it('continues the sequence when the format changes mid-year', async () => {
      const office = await seedOffice('edge-2');
      await inTx((tx) => numbering.take(office, invoice('invoices', JAN_2026, 'yearly'), tx));
      await inTx((tx) => numbering.take(office, invoice('invoices', JAN_2026, 'yearly'), tx));

      const next = await inTx((tx) =>
        numbering.take(
          office,
          { scope: 'invoices', format: 'BILL/{YY}/{SEQ:3}', resetPeriod: 'yearly', now: JAN_2026 },
          tx,
        ),
      );

      expect(next.number).toBe('BILL/26/003');
    });

    it('grows past its padding instead of truncating', async () => {
      const office = await seedOffice('edge-3');
      const req = { scope: 'files', format: 'F{SEQ:1}', now: JAN_2026 };
      const numbers: string[] = [];
      for (let i = 0; i < 11; i += 1) {
        numbers.push((await inTx((tx) => numbering.take(office, req, tx))).number);
      }
      expect(numbers.slice(-2)).toEqual(['F10', 'F11']);
    });

    it('does not reuse numbers when the reset period changes to never', async () => {
      const office = await seedOffice('edge-4');
      const yearly = {
        scope: 'orders',
        format: '{YYYY}-{SEQ}',
        resetPeriod: 'yearly' as const,
        now: JAN_2026,
      };
      await inTx((tx) => numbering.take(office, yearly, tx));
      await inTx((tx) => numbering.take(office, yearly, tx));

      const next = await inTx((tx) =>
        numbering.take(office, { ...yearly, resetPeriod: 'never' }, tx),
      );

      expect(next.seq).toBe(3);
    });

    it('does not reuse numbers on a never -> yearly -> never round trip', async () => {
      const office = await seedOffice('edge-4b');
      const base = { scope: 'orders', format: '{YYYY}-{SEQ}', now: JAN_2026 };
      for (let i = 0; i < 2; i += 1) {
        await inTx((tx) => numbering.take(office, { ...base, resetPeriod: 'never' }, tx));
      }
      for (let i = 0; i < 5; i += 1) {
        await inTx((tx) => numbering.take(office, { ...base, resetPeriod: 'yearly' }, tx));
      }

      const back = await inTx((tx) =>
        numbering.take(office, { ...base, resetPeriod: 'never' }, tx),
      );
      const preview = await numbering.previewNext(office, { ...base, resetPeriod: 'never' });

      expect(back.seq).toBe(6);
      expect(preview.seq).toBe(7);
    });

    it('keeps offices apart', async () => {
      const a = await seedOffice('edge-5a');
      const b = await seedOffice('edge-5b');
      const req = { scope: 'orders', format: '{SEQ}', now: JAN_2026 };

      await inTx((tx) => numbering.take(a, req, tx));
      const first = await inTx((tx) => numbering.take(b, req, tx));

      expect(first.seq).toBe(1);
    });
  });

  describe('error cases', () => {
    it.each([
      ['no {SEQ}', 'INV-{YYYY}'],
      ['two {SEQ}', '{SEQ}{SEQ}'],
      ['an unknown token', '{SEQ}-{WHAT}'],
    ])('answers 400 for %s', async (_name, format) => {
      const office = await seedOffice('err-1');
      await expect(
        inTx((tx) => numbering.take(office, { scope: 'orders', format }, tx)),
      ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_NUMBER_FORMAT' });
    });

    it.each([
      ['yearly', 'ORD-{SEQ}'],
      ['monthly', 'ORD-{YYYY}-{SEQ}'],
    ] as const)(
      'answers 400 for a %s reset the format cannot show',
      async (resetPeriod, format) => {
        const office = await seedOffice('err-reset');
        await expect(
          inTx((tx) => numbering.take(office, { scope: 'orders', format, resetPeriod }, tx)),
        ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_NUMBER_FORMAT' });
      },
    );

    it('answers 400 when {FILE_NO} is not supplied', async () => {
      const office = await seedOffice('err-2');
      await expect(
        inTx((tx) => numbering.take(office, { scope: 'files', format: '{FILE_NO}-{SEQ}' }, tx)),
      ).rejects.toMatchObject({ statusCode: 400, code: 'NUMBER_FILE_NO_REQUIRED' });
    });

    it('does not consume the number when the transaction rolls back', async () => {
      const office = await seedOffice('err-3');
      const req = { scope: 'orders', format: '{SEQ}', now: JAN_2026 };
      await inTx((tx) => numbering.take(office, req, tx));

      await expect(
        inTx(async (tx) => {
          await numbering.take(office, req, tx);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      const next = await inTx((tx) => numbering.take(office, req, tx));

      expect(next.seq).toBe(2);
    });
  });
});
