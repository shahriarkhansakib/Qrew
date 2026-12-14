import type { AppLogger } from '../../../shared/logger.js';
import type { TurnstileVerifierPort } from '../domain/storefront.js';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 5000;

export interface TurnstileConfig {
  readonly secretKey?: string;
  /** Without a secret, production refuses every checkout and other environments accept it. */
  readonly required: boolean;
  readonly logger: AppLogger;
}

export class CloudflareTurnstileVerifier implements TurnstileVerifierPort {
  constructor(
    private readonly config: TurnstileConfig,
    private readonly send: typeof fetch = fetch,
  ) {}

  async verify(token: string | undefined, remoteIp: string | undefined): Promise<boolean> {
    const { secretKey, required, logger } = this.config;
    if (!secretKey) {
      if (required) {
        logger.error('turnstile_secret_missing');
      }
      return !required;
    }
    if (!token) {
      return false;
    }
    try {
      const response = await this.send(VERIFY_URL, {
        method: 'POST',
        body: new URLSearchParams({
          secret: secretKey,
          response: token,
          ...(remoteIp ? { remoteip: remoteIp } : {}),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const result = (await response.json()) as { success?: unknown };
      return result.success === true;
    } catch (error) {
      // The request holds the secret, so only the error's name is logged.
      logger.error(
        { type: error instanceof Error ? error.name : 'unknown' },
        'turnstile_unreachable',
      );
      return false;
    }
  }
}
