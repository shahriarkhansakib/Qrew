import { setTimeout as delay } from 'node:timers/promises';
import type { ErrorTracker } from './error-tracker.js';
import { safeParts } from './log-serializers.js';
import type { AppLogger } from './logger.js';

const CODE = /^[A-Z0-9_]+$/;

/**
 * What went wrong, in words that are safe to log: error types and codes only. A mail server's
 * message can repeat the address, and a query error its values.
 */
export function describeFailure(error: unknown, depth = 0): string {
  if (!(error instanceof Error)) return 'unknown';
  const { code } = error as { code?: unknown };
  const name = error.constructor.name;
  const known = typeof code === 'string' && CODE.test(code) ? `${name} ${code}` : name;
  return error.cause instanceof Error && depth < 3
    ? `${known} < ${describeFailure(error.cause, depth + 1)}`
    : known;
}

/**
 * Work that goes on after a request is answered, such as sending a mail whose success the caller
 * must not learn. It lives in this process only: a crash loses it, so use it for work a person can
 * simply ask for again.
 */
export class BackgroundTasks {
  private readonly running = new Set<Promise<void>>();

  constructor(
    private readonly logger: Pick<AppLogger, 'error'>,
    private readonly errorTracker: Pick<ErrorTracker, 'captureException'>,
  ) {}

  /** Starts `work` once the current request is answered. A failure is logged and tracked, never thrown. */
  run(task: string, work: () => Promise<void>): void {
    const started = new Promise<void>((resolve) => setImmediate(resolve))
      .then(work)
      .catch((error: unknown) => {
        const failure = describeFailure(error);
        this.logger.error({ task, failure, details: safeParts(error) }, 'background_task_failed');
        this.errorTracker.captureException(new Error(`${task} failed: ${failure}`), {
          requestId: 'background',
          route: task,
        });
      })
      .finally(() => this.running.delete(started));
    this.running.add(started);
  }

  /** Resolves when nothing is running, including work that running work started. */
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all(this.running);
  }

  /** `idle` for a shutdown: gives up after `limitMs`, so stuck work can't keep the process alive. */
  async drain(limitMs: number): Promise<void> {
    await Promise.race([this.idle(), delay(limitMs, undefined, { ref: false })]);
  }
}
