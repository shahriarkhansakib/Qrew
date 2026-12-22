import { createMiddleware } from 'hono/factory';
import { ForbiddenError } from '../../../shared/errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function parseOrigin(value: string): string | null {
  if (!value || value === 'null') {
    return null;
  }
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * Verifies Origin / Referer and Fetch Metadata headers on state-changing
 * requests to protect cookie-authenticated `/api/v1/*` routes against CSRF.
 */
export function createCsrfOriginMiddleware(
  trustedOrigins: readonly string[],
  /** Origins that come from data, asked on each request; see `ActiveClientOrigins`. */
  isAlsoTrusted: (origin: string) => Promise<boolean> = async () => false,
) {
  const allowedOrigins = new Set<string>();
  for (const candidate of trustedOrigins) {
    const origin = parseOrigin(candidate);
    if (origin) {
      allowedOrigins.add(origin);
    }
  }

  const isTrusted = async (origin: string) =>
    allowedOrigins.has(origin) || (await isAlsoTrusted(origin));

  return createMiddleware(async (c, next) => {
    if (SAFE_METHODS.has(c.req.method.toUpperCase())) {
      await next();
      return;
    }

    const secFetchSite = c.req.header('sec-fetch-site')?.trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
      throw new ForbiddenError(
        'INVALID_ORIGIN',
        'Cross-site state-changing requests are not allowed',
      );
    }

    const originHeader = c.req.header('origin');
    if (originHeader !== undefined) {
      const parsedOrigin = parseOrigin(originHeader.trim());
      if (!parsedOrigin || !(await isTrusted(parsedOrigin))) {
        throw new ForbiddenError('INVALID_ORIGIN', 'Untrusted request origin');
      }
      await next();
      return;
    }

    const refererHeader = c.req.header('referer');
    if (refererHeader !== undefined) {
      const parsedReferer = parseOrigin(refererHeader.trim());
      if (!parsedReferer || !(await isTrusted(parsedReferer))) {
        throw new ForbiddenError('INVALID_ORIGIN', 'Untrusted request referer');
      }
      await next();
      return;
    }

    if (c.req.header('cookie')) {
      throw new ForbiddenError(
        'INVALID_ORIGIN',
        'Missing Origin or Referer header for cookie-authenticated request',
      );
    }

    await next();
  });
}
