import { createHash, timingSafeEqual } from 'node:crypto';

/** The only header Better Auth reads the client address from. Set here, never taken from a caller. */
export const CLIENT_IP_HEADER = 'x-qrew-client-ip';
/** The client app's proxy proves itself with `PROXY_SHARED_SECRET` in this header. */
export const PROXY_SECRET_HEADER = 'x-qrew-proxy-secret';

export interface ClientIpConfig {
  /** `x-forwarded-for` entry, counted from the right, that holds the client. Unset trusts none. */
  readonly trustedProxyHops?: number;
  /** Only requests carrying it get a client address. Unset trusts none. */
  readonly proxySharedSecret?: string;
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function forwardedChain(headers: Headers): string[] {
  return (headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** The `x-forwarded-for` entry `hops` from the right, for calls that arrive without the proxy. */
export function resolveForwardedIp(headers: Headers, hops: number): string | undefined {
  return forwardedChain(headers).at(-hops);
}

/** Proxies append to `x-forwarded-for`, so only entries counted from the right can be trusted. */
export function resolveClientIp(headers: Headers, config: ClientIpConfig): string | undefined {
  const { trustedProxyHops, proxySharedSecret } = config;
  // Without the secret a direct caller could write the entry at that position.
  if (!trustedProxyHops || !proxySharedSecret) return undefined;
  if (!timingSafeEqual(digest(headers.get(PROXY_SECRET_HEADER) ?? ''), digest(proxySharedSecret))) {
    return undefined;
  }
  return forwardedChain(headers).at(-trustedProxyHops);
}

/** Headers for Better Auth: the resolved client address, and no proxy secret. */
export function withClientIp(source: Headers, config: ClientIpConfig): Headers {
  const headers = new Headers(source);
  headers.delete(CLIENT_IP_HEADER);
  headers.delete(PROXY_SECRET_HEADER);
  const ip = resolveClientIp(source, config);
  if (ip) headers.set(CLIENT_IP_HEADER, ip);
  return headers;
}

/** What is needed to choose `TRUSTED_PROXY_HOPS`: header names and the chain length, no values. */
export function describeForwarding(headers: Headers) {
  return {
    headerNames: [...headers.keys()],
    forwardedForEntries: forwardedChain(headers).length,
  };
}
