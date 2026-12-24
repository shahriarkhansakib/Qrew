import { describe, expect, it, vi } from 'vitest';
import { BackgroundTasks, describeFailure } from './background-tasks.js';

function setup() {
  const logger = { error: vi.fn() };
  const tracker = { captureException: vi.fn() };
  return { logger, tracker, tasks: new BackgroundTasks(logger, tracker) };
}

describe('BackgroundTasks', () => {
  describe('happy paths', () => {
    it('returns before the work starts, and idle waits for it', async () => {
      const { tasks } = setup();
      const steps: string[] = [];
      tasks.run('mail', async () => {
        steps.push('worked');
      });
      steps.push('answered');
      await tasks.idle();
      expect(steps).toEqual(['answered', 'worked']);
    });
  });

  describe('edge cases', () => {
    it('is idle at once with nothing to do', async () => {
      await expect(setup().tasks.idle()).resolves.toBeUndefined();
    });

    it('waits for work that running work started', async () => {
      const { tasks } = setup();
      const inner = vi.fn(async () => {});
      tasks.run('outer', async () => tasks.run('inner', inner));
      await tasks.idle();
      expect(inner).toHaveBeenCalledOnce();
    });
  });

  describe('error cases', () => {
    it('stops waiting for stuck work when it shuts down', async () => {
      const { tasks } = setup();
      tasks.run('stuck', () => new Promise(() => {}));
      const keepAlive = setTimeout(() => {}, 5_000);
      await expect(tasks.drain(20)).resolves.toBeUndefined();
      clearTimeout(keepAlive);
    });

    it('logs and tracks a failure by type and code, never with its message', async () => {
      const { logger, tracker, tasks } = setup();
      const refused = Object.assign(new Error('550 <someone@example.test> refused'), {
        code: 'EENVELOPE',
      });
      tasks.run('mail', async () => {
        throw refused;
      });
      await tasks.idle();
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ task: 'mail', failure: 'Error EENVELOPE' }),
        'background_task_failed',
      );
      expect(tracker.captureException).toHaveBeenCalledWith(
        new Error('mail failed: Error EENVELOPE'),
        { requestId: 'background', route: 'mail' },
      );
      expect(JSON.stringify(logger.error.mock.calls)).not.toContain('someone@example.test');
    });

    it('names the cause, and ignores a code that is not a plain word', () => {
      const cause = Object.assign(new TypeError('x'), { code: 'ECONNREFUSED' });
      expect(describeFailure(new Error('y', { cause }))).toBe('Error < TypeError ECONNREFUSED');
      expect(describeFailure(Object.assign(new Error('z'), { code: 'to a@b.test' }))).toBe('Error');
      expect(describeFailure('text')).toBe('unknown');
    });
  });
});
