import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DrizzleOldRecordsAdapter } from '../../src/composition/old-records-adapter.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
import { idempotencyKeys } from '../../src/modules/idempotency/infrastructure/schema.js';
import {
  tenantMemberPasswordResets,
  tenantMemberSessions,
} from '../../src/modules/tenancy/infrastructure/schema.js';
import { RemoveOldRecords } from '../../src/shared/data-retention.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

describe('Removing old records (#194)', () => {
  let harness: TestHarness;
  let scope: { tenantId: string; officeId: string };
  let membershipId: string;
  const logger = { info: vi.fn(), error: vi.fn() };

  beforeAll(async () => {
    harness = await createTestHarness();
  }, 60_000);

  beforeEach(async () => {
    vi.clearAllMocks();
    await harness.resetDatabase();
    const { tenancyRepo } = harness.container;
    const tenant = await tenancyRepo.insertTenant({ name: 'Alpha', slug: 'alpha' });
    const tenantId = asTenantId(tenant.id);
    const office = await tenancyRepo.insertOffice({ tenantId, name: 'Main', slug: 'main' });
    scope = { tenantId, officeId: asOfficeId(office.id) };
    const member = await tenancyRepo.insertMembership({
      tenantId,
      userId: null,
      email: 'member@alpha.test',
      name: 'Member',
      roleId: null,
    });
    membershipId = member.id;
  });

  afterAll(async () => {
    await harness.close();
  });

  const db = () => harness.container.db;
  const cleanUp = (batchSize?: number) =>
    new RemoveOldRecords(new DrizzleOldRecordsAdapter(db()), logger, batchSize);

  const addAudit = (targetIds: readonly string[], createdAt: Date) =>
    db()
      .insert(auditLogs)
      .values(
        targetIds.map((targetId) => ({
          tenantId: scope.tenantId,
          scopeType: 'tenant' as const,
          action: 'test',
          targetType: 'test',
          targetId,
          createdAt,
        })),
      );
  const auditTargets = async () =>
    (await db().select().from(auditLogs)).map((row) => row.targetId).sort();

  describe('happy paths', () => {
    it('removes an audit entry of 366 days and keeps one of 364', async () => {
      await addAudit(['old'], daysAgo(366));
      await addAudit(['young'], daysAgo(364));

      expect(await cleanUp().executeIfDue()).toMatchObject({ auditEntries: 1 });
      expect(await auditTargets()).toEqual(['young']);
    });

    it('removes expired sessions, reset links a week later, and idempotency keys after 30 days', async () => {
      const token = (tokenHash: string, expiresAt: Date) => ({
        tenantId: scope.tenantId,
        membershipId,
        tokenHash,
        expiresAt,
      });
      await db()
        .insert(tenantMemberSessions)
        .values([token('old', daysAgo(1)), token('live', daysAgo(-1))]);
      await db()
        .insert(tenantMemberPasswordResets)
        .values([token('old', daysAgo(8)), token('expired', daysAgo(6))]);
      await db()
        .insert(idempotencyKeys)
        .values([
          { ...scope, key: 'old', requestHash: 'x', createdAt: daysAgo(31) },
          { ...scope, key: 'live', requestHash: 'x', createdAt: daysAgo(29) },
        ]);

      expect(await cleanUp().executeIfDue()).toEqual({
        auditEntries: 0,
        idempotencyKeys: 1,
        memberSessions: 1,
        passwordResets: 1,
      });
      expect((await db().select().from(tenantMemberSessions)).map((r) => r.tokenHash)).toEqual([
        'live',
      ]);
      expect(
        (await db().select().from(tenantMemberPasswordResets)).map((r) => r.tokenHash),
      ).toEqual(['expired']);
      expect((await db().select().from(idempotencyKeys)).map((r) => r.key)).toEqual(['live']);
    });
  });

  describe('edge cases', () => {
    it('removes each row once when two runs meet', async () => {
      const targets = Array.from({ length: 57 }, (_, index) => `old-${index}`);
      await addAudit(targets, daysAgo(400));
      await addAudit(['young'], daysAgo(1));

      const [first, second] = await Promise.all([
        cleanUp(5).executeIfDue(),
        cleanUp(5).executeIfDue(),
      ]);
      await cleanUp(5).executeIfDue();

      expect(logger.error).not.toHaveBeenCalled();
      expect((first?.auditEntries ?? 0) + (second?.auditEntries ?? 0)).toBeLessThanOrEqual(57);
      expect(await auditTargets()).toEqual(['young']);
    });

    it('has nothing to do in an empty database', async () => {
      expect(await harness.container.removeOldRecords.executeIfDue()).toEqual({
        auditEntries: 0,
        idempotencyKeys: 0,
        memberSessions: 0,
        passwordResets: 0,
      });
      expect(await harness.container.removeOldRecords.executeIfDue()).toBeNull();
    });
  });

  describe('error cases', () => {
    it('keeps going when one table fails, and removes its rows on the next run', async () => {
      await addAudit(['old'], daysAgo(366));
      const adapter = new DrizzleOldRecordsAdapter(db());
      vi.spyOn(adapter, 'deleteAuditEntries').mockRejectedValueOnce(new Error('connection lost'));
      const run = new RemoveOldRecords(adapter, logger);

      expect(await run.executeIfDue()).toMatchObject({ auditEntries: 0 });
      expect(logger.error).toHaveBeenCalledOnce();
      expect(await run.executeIfDue()).toMatchObject({ auditEntries: 1 });
    });
  });
});
