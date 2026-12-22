import { resolveCname } from 'node:dns/promises';
import { request } from 'node:https';
import type { DomainProbePort, DomainProbeResult } from '../domain/client-domains.js';

const HTTPS_TIMEOUT_MS = 10_000;

export interface HttpsAnswer {
  readonly status: number;
  /** Vercel's `x-vercel-error`, e.g. `DEPLOYMENT_NOT_FOUND`. */
  readonly vercelError?: string;
}

export interface DomainProbeIo {
  resolveCname(hostname: string): Promise<readonly string[]>;
  /** Rejects when the connection fails or the certificate is not valid for the host. */
  head(hostname: string): Promise<HttpsAnswer>;
}

function head(hostname: string): Promise<HttpsAnswer> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: hostname,
        servername: hostname,
        method: 'HEAD',
        path: '/',
        // Whatever `NODE_TLS_REJECT_UNAUTHORIZED` says: the certificate is what is being checked.
        rejectUnauthorized: true,
        signal: AbortSignal.timeout(HTTPS_TIMEOUT_MS),
      },
      (res) => {
        res.resume();
        const vercelError = res.headers['x-vercel-error'];
        resolve({
          status: res.statusCode ?? 0,
          ...(typeof vercelError === 'string' ? { vercelError } : {}),
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function errorCode(error: unknown): string {
  const { code, name } = error as { code?: string; name?: string };
  return code ?? name ?? 'unknown error';
}

const normalize = (name: string) => name.toLowerCase().replace(/\.$/, '');

/** DNS first, so HTTPS is only tried on a host that already points at the app's hosting. */
export class DnsHttpsDomainProbe implements DomainProbePort {
  private readonly targets: readonly string[];

  constructor(
    cnameTargets: readonly string[],
    private readonly io: DomainProbeIo = { resolveCname, head },
  ) {
    this.targets = cnameTargets.map(normalize);
  }

  async probe(hostname: string): Promise<DomainProbeResult> {
    if (this.targets.length === 0) {
      return fail('CLIENT_DOMAIN_CNAME_TARGETS is not set');
    }
    const expected = this.targets.join(' or ');
    let records: readonly string[];
    try {
      records = (await this.io.resolveCname(hostname)).map(normalize);
    } catch (error) {
      return fail(`DNS has no CNAME record for it (${errorCode(error)}); expected ${expected}`);
    }
    if (!records.some((record) => this.targets.includes(record))) {
      return fail(`DNS points to ${records.join(', ') || 'nothing'}; expected ${expected}`);
    }

    let answer: HttpsAnswer;
    try {
      answer = await this.io.head(hostname);
    } catch (error) {
      return fail(`HTTPS did not answer with a valid certificate (${errorCode(error)})`);
    }
    if (answer.vercelError) {
      return fail(`Vercel answered ${answer.vercelError}; add the domain to the Vercel project`);
    }
    if (answer.status >= 500) {
      return fail(`HTTPS answered with status ${answer.status}`);
    }
    return { ok: true };
  }
}

function fail(reason: string): DomainProbeResult {
  return { ok: false, reason };
}
