import { HostnameSchema } from '@qrew/contracts';
import { describe, expect, it } from 'vitest';
import { DnsHttpsDomainProbe, type DomainProbeIo } from './domain-probe.js';

const TARGET = 'abc.vercel-dns-017.com';

function probe(io: Partial<DomainProbeIo>) {
  return new DnsHttpsDomainProbe([TARGET], {
    resolveCname: async () => [`${TARGET.toUpperCase()}.`],
    head: async () => ({ status: 200 }),
    ...io,
  }).probe('app.client.com');
}

const withCode = (code: string) => async () => {
  throw Object.assign(new Error(code), { code });
};

describe('DnsHttpsDomainProbe', () => {
  describe('happy paths', () => {
    it('passes on the expected CNAME and a certified answer', async () => {
      expect(await probe({})).toEqual({ ok: true });
    });
  });

  describe('edge cases', () => {
    it('accepts a sign-in style status from the app', async () => {
      expect(await probe({ head: async () => ({ status: 404 }) })).toEqual({ ok: true });
    });
  });

  describe('error cases', () => {
    it.each([
      ['no CNAME', { resolveCname: withCode('ENOTFOUND') }, 'ENOTFOUND'],
      ['another target', { resolveCname: async () => ['cname.other.net'] }, 'cname.other.net'],
      ['a bad certificate', { head: withCode('CERT_HAS_EXPIRED') }, 'CERT_HAS_EXPIRED'],
      [
        'a domain Vercel does not know',
        { head: async () => ({ status: 404, vercelError: 'DEPLOYMENT_NOT_FOUND' }) },
        'DEPLOYMENT_NOT_FOUND',
      ],
      ['a server error', { head: async () => ({ status: 502 }) }, '502'],
    ])('fails on %s and says why', async (_name, io, why) => {
      expect(await probe(io)).toEqual({ ok: false, reason: expect.stringContaining(why) });
    });

    it('passes nothing while no CNAME target is configured', async () => {
      const unset = new DnsHttpsDomainProbe([], {
        resolveCname: async () => ['cname.vercel-dns.com'],
        head: async () => ({ status: 200 }),
      });
      expect(await unset.probe('app.client.com')).toMatchObject({ ok: false });
    });

    it('does not open HTTPS before DNS points at the app', async () => {
      let opened = false;
      await probe({
        resolveCname: async () => ['internal.example'],
        head: async () => {
          opened = true;
          return { status: 200 };
        },
      });
      expect(opened).toBe(false);
    });
  });
});

describe('HostnameSchema', () => {
  it('lowercases and drops a trailing dot', () => {
    expect(HostnameSchema.parse(' App.Client.COM. ')).toBe('app.client.com');
  });

  it.each([
    'localhost',
    '127.0.0.1',
    'https://app.client.com',
    'app.client.com:443',
    'app.client.com/x',
    '*.client.com',
    'app_1.client.com',
    '-app.client.com',
    'app..client.com',
  ])('refuses %s', (value) => {
    expect(HostnameSchema.safeParse(value).success).toBe(false);
  });
});
