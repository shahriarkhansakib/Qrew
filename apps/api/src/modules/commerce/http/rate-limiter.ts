/** Above this many tracked keys, expired windows are dropped. */
const PRUNE_AT = 10_000;

/**
 * A fixed-window counter in this process's memory: enough for the single API instance. A second
 * instance would allow each its own quota, and a restart forgets every count.
 */
export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Seconds to wait when the key is over `limit` in this window, else 0. */
  hit(key: string, limit: number, windowMs: number): number {
    const at = this.now();
    let window = this.windows.get(key);
    if (!window || window.resetAt <= at) {
      if (this.windows.size >= PRUNE_AT) {
        this.prune(at);
      }
      window = { count: 0, resetAt: at + windowMs };
      this.windows.set(key, window);
    }
    window.count += 1;
    return window.count > limit ? Math.ceil((window.resetAt - at) / 1000) : 0;
  }

  private prune(at: number): void {
    for (const [key, window] of this.windows) {
      if (window.resetAt <= at) {
        this.windows.delete(key);
      }
    }
  }
}
