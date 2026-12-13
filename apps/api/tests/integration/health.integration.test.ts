import { HealthResponseSchema, LivenessResponseSchema } from '@qrew/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

describe('Health endpoints', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await harness.close();
  });

  describe('happy paths', () => {
    it('answers liveness with 200 and the liveness shape', async () => {
      const res = await harness.app.request('/api/health/live');
      expect(res.status).toBe(200);
      expect(LivenessResponseSchema.parse(await res.json()).status).toBe('ok');
    });

    it('answers readiness with a connected database', async () => {
      const res = await harness.app.request('/api/health');
      expect(res.status).toBe(200);
      expect(HealthResponseSchema.parse(await res.json()).database).toBe('connected');
    });
  });

  describe('edge cases', () => {
    it('does not query the database for liveness, while readiness does', async () => {
      const execute = vi.spyOn(harness.container.db, 'execute');
      await harness.app.request('/api/health/live');
      expect(execute).not.toHaveBeenCalled();
      await harness.app.request('/api/health');
      expect(execute).toHaveBeenCalledTimes(1);
    });
  });

  describe('error cases', () => {
    it('keeps liveness at 200 while the database is unreachable, and readiness answers 503', async () => {
      vi.spyOn(harness.container.db, 'execute').mockRejectedValue(new Error('connection refused'));
      expect((await harness.app.request('/api/health/live')).status).toBe(200);
      const res = await harness.app.request('/api/health');
      expect(res.status).toBe(503);
      expect(HealthResponseSchema.parse(await res.json()).database).toBe('disconnected');
    });
  });
});
