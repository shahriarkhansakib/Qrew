import { describe, expect, it } from 'vitest';
import {
  CLIENT_IP_HEADER,
  type ClientIpConfig,
  describeForwarding,
  PROXY_SECRET_HEADER,
  withClientIp,
} from './client-ip.js';

const secret = 'a-proxy-shared-secret';

/** A request from the client app's proxy, unless `headers` says otherwise. */
function clientIp(headers: Record<string, string>, config: ClientIpConfig) {
  const sent = new Headers({ [PROXY_SECRET_HEADER]: secret, ...headers });
  return withClientIp(sent, { proxySharedSecret: secret, ...config }).get(CLIENT_IP_HEADER);
}

describe('withClientIp', () => {
  describe('happy', () => {
    it('takes the entry at the configured position from the right', () => {
      const headers = { 'x-forwarded-for': '203.0.113.1, 10.0.0.1, 10.0.0.2' };
      expect(clientIp(headers, { trustedProxyHops: 3 })).toBe('203.0.113.1');
      expect(clientIp(headers, { trustedProxyHops: 1 })).toBe('10.0.0.2');
    });

    it('accepts a request carrying the proxy secret and does not pass the secret on', () => {
      const headers = withClientIp(
        new Headers({ 'x-forwarded-for': '203.0.113.1', [PROXY_SECRET_HEADER]: secret }),
        { trustedProxyHops: 1, proxySharedSecret: secret },
      );
      expect(headers.get(CLIENT_IP_HEADER)).toBe('203.0.113.1');
      expect(headers.has(PROXY_SECRET_HEADER)).toBe(false);
    });
  });

  describe('edge', () => {
    it('resolves nothing without a header, a long enough chain or a hop count', () => {
      expect(clientIp({}, { trustedProxyHops: 1 })).toBeNull();
      expect(clientIp({ 'x-forwarded-for': '203.0.113.1' }, { trustedProxyHops: 2 })).toBeNull();
      expect(clientIp({ 'x-forwarded-for': '203.0.113.1' }, {})).toBeNull();
    });

    it('reports header names and the chain length, never values', () => {
      const headers = new Headers({ 'x-forwarded-for': '203.0.113.1, 10.0.0.1' });
      expect(describeForwarding(headers)).toEqual({
        headerNames: ['x-forwarded-for'],
        forwardedForEntries: 2,
      });
    });
  });

  describe('error', () => {
    it('drops an address the caller wrote into the internal header', () => {
      expect(clientIp({ [CLIENT_IP_HEADER]: '198.51.100.1' }, {})).toBeNull();
    });

    it('trusts no chain while no secret is configured', () => {
      const headers = { 'x-forwarded-for': '198.51.100.1, 203.0.113.1' };
      expect(clientIp(headers, { trustedProxyHops: 2, proxySharedSecret: undefined })).toBeNull();
    });

    it.each([undefined, '', 'wrong'])('ignores the chain when the secret is %s', (given) => {
      const headers: Record<string, string> = { 'x-forwarded-for': '203.0.113.1' };
      if (given !== undefined) headers[PROXY_SECRET_HEADER] = given;
      const config = { trustedProxyHops: 1, proxySharedSecret: secret };
      expect(withClientIp(new Headers(headers), config).get(CLIENT_IP_HEADER)).toBeNull();
    });
  });
});
