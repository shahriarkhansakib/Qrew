import { describe, expect, it, vi } from 'vitest';
import { type OldRecordsPort, RemoveOldRecords } from './data-retention.js';

const NOW = new Date('2027-12-31T00:00:00Z');
const later = (hours: number) => new Date(NOW.getTime() + hours * 60 * 60 * 1000);

function setup(batchSize = 2) {
  const records = {
    deleteAuditEntries: vi.fn<OldRecordsPort['deleteAuditEntries']>(async () => 0),
    deleteIdempotencyKeys: vi.fn<OldRecordsPort['deleteIdempotencyKeys']>(async () => 0),
    deleteMemberSessions: vi.fn<OldRecordsPort['deleteMemberSessions']>(async () => 0),
    deletePasswordResets: vi.fn<OldRecordsPort['deletePasswordResets']>(async () => 0),
  };
  const logger = { info: vi.fn(), error: vi.fn() };
  return { records, logger, cleanUp: new RemoveOldRecords(records, logger, batchSize) };
}

describe('RemoveOldRecords', () => {
  describe('happy paths', () => {
    it('asks for each period and logs how many rows went', async () => {
      const { records, logger, cleanUp } = setup();
      records.deleteAuditEntries.mockResolvedValueOnce(1);
      const removed = await cleanUp.executeIfDue(NOW);

      expect(records.deleteAuditEntries).toHaveBeenCalledWith(new Date('2026-12-31T00:00:00Z'), 2);
      expect(records.deleteIdempotencyKeys).toHaveBeenCalledWith(
        new Date('2027-12-01T00:00:00Z'),
        2,
      );
      expect(records.deleteMemberSessions).toHaveBeenCalledWith(NOW, 2);
      expect(records.deletePasswordResets).toHaveBeenCalledWith(
        new Date('2027-12-24T00:00:00Z'),
        2,
      );
      expect(removed).toEqual({
        auditEntries: 1,
        idempotencyKeys: 0,
        memberSessions: 0,
        passwordResets: 0,
      });
      expect(logger.info).toHaveBeenCalledWith({ removed, failed: false }, 'old_records_removed');
    });

    it('goes on in batches until one is not full', async () => {
      const { records, cleanUp } = setup();
      records.deleteAuditEntries.mockResolvedValueOnce(2).mockResolvedValueOnce(2);
      expect((await cleanUp.executeIfDue(NOW))?.auditEntries).toBe(4);
      expect(records.deleteAuditEntries).toHaveBeenCalledTimes(3);
    });
  });

  describe('edge cases', () => {
    it('leaves the database alone until a day has passed', async () => {
      const { records, cleanUp } = setup();
      await cleanUp.executeIfDue(NOW);
      expect(await cleanUp.executeIfDue(later(23))).toBeNull();
      expect(records.deleteAuditEntries).toHaveBeenCalledOnce();
      expect(await cleanUp.executeIfDue(later(24))).not.toBeNull();
    });

    it('does not start again while it is running', async () => {
      const { cleanUp } = setup();
      const first = cleanUp.executeIfDue(NOW);
      expect(await cleanUp.executeIfDue(NOW)).toBeNull();
      expect(await first).not.toBeNull();
    });
  });

  describe('error cases', () => {
    it('logs a failing batch, does the rest, and tries again at the next chance', async () => {
      const { records, logger, cleanUp } = setup();
      records.deleteAuditEntries.mockRejectedValueOnce(new Error('someone@example.test'));
      records.deletePasswordResets.mockResolvedValueOnce(1);

      expect(await cleanUp.executeIfDue(NOW)).toMatchObject({ auditEntries: 0, passwordResets: 1 });
      expect(logger.error).toHaveBeenCalledWith(
        { kind: 'auditEntries', failure: 'Error' },
        'old_records_not_removed',
      );
      expect(await cleanUp.executeIfDue(later(0.25))).not.toBeNull();
      expect(records.deleteAuditEntries).toHaveBeenCalledTimes(2);
    });
  });
});
