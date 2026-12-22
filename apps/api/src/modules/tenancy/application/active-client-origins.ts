import type { ClientDomainRepositoryPort } from '../domain/client-domains.js';

const REFRESH_MS = 5 * 60_000;
/** An unknown host reloads the list at most this often, so random origins cost little. */
const MISS_RELOAD_MS = 10_000;

/**
 * The client addresses CSRF, CORS and Better Auth trust. The list only rules hosts out: a listed
 * host is confirmed in the database on every use, because the `domains` CLI removes addresses
 * from another process and a removal must apply at once. There is no timer; reloads happen on use,
 * so an idle API lets PostgreSQL sleep.
 */
export class ActiveClientOrigins {
  private hosts: ReadonlySet<string> = new Set();
  private loadedAt = Number.NEGATIVE_INFINITY;
  private loading: Promise<void> | null = null;
  private generation = 0;

  constructor(
    private readonly domains: Pick<
      ClientDomainRepositoryPort,
      'listActiveHostnames' | 'isActiveHostname'
    >,
    private readonly now: () => number = Date.now,
  ) {}

  /** True only for exactly `https://<active hostname>`. */
  async isActiveOrigin(origin: string): Promise<boolean> {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      return false;
    }
    if (url.protocol !== 'https:' || url.port !== '' || url.origin !== origin) {
      return false;
    }
    return this.isActiveHost(url.hostname);
  }

  /** Call after changing addresses in this process. */
  invalidate(): void {
    this.generation += 1;
    this.loadedAt = Number.NEGATIVE_INFINITY;
    this.loading = null;
  }

  private async isActiveHost(hostname: string): Promise<boolean> {
    const age = this.now() - this.loadedAt;
    if (age >= REFRESH_MS || (!this.hosts.has(hostname) && age >= MISS_RELOAD_MS)) {
      await this.reload();
    }
    return this.hosts.has(hostname) && (await this.domains.isActiveHostname(hostname));
  }

  private reload(): Promise<void> {
    if (this.loading) return this.loading;
    const generation = this.generation;
    const loading = this.domains
      .listActiveHostnames()
      .then((hostnames) => {
        // A change made while this query ran must not be hidden by its older answer.
        if (generation !== this.generation) return;
        this.hosts = new Set(hostnames);
        this.loadedAt = this.now();
      })
      .finally(() => {
        if (this.loading === loading) this.loading = null;
      });
    this.loading = loading;
    return loading;
  }
}
