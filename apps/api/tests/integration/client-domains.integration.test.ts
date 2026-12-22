import { ApiErrorSchema, PublicHostDtoSchema } from '@qrew/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runDomains } from '../../src/cli/domains/run-domains.js';
import { asTenantId, PERMISSION_CATALOG_BY_KEY } from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
import type { DomainProbeResult } from '../../src/modules/tenancy/index.js';
import { tenantDomains, tenants } from '../../src/modules/tenancy/infrastructure/schema.js';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

const HOST = 'app.client.com';
const SECOND = 'staff.client.com';

describe('Client domains', () => {
  let harness: TestHarness;
  /** Hosts the fake probe fails, with its reason. */
  const unresolved = new Map<string, string>();
  let sequence = 0;
  let ip = '';

  beforeAll(async () => {
    harness = await createTestHarness({
      domainProbe: {
        probe: async (hostname): Promise<DomainProbeResult> => {
          const reason = unresolved.get(hostname);
          return reason ? { ok: false, reason } : { ok: true };
        },
      },
    });
  });

  beforeEach(async () => {
    await harness.resetDatabase();
    harness.container.clientOrigins.invalidate();
    unresolved.clear();
    ip = `198.51.100.${++sequence}`;
    await harness.container.db.insert(tenants).values([
      { name: 'Client Ltd', slug: 'client' },
      { name: 'Other Ltd', slug: 'other' },
    ]);
  });

  afterAll(async () => {
    await harness.close();
  });

  const cli = (...argv: string[]) => runDomains(argv, { container: harness.container });

  async function activate(hostname: string, slug = 'client') {
    await cli('add', slug, hostname);
    await cli('check', hostname);
  }

  const lookup = (hostname: string) =>
    harness.app.request(`/api/v1/public/hosts/${hostname}`, {
      headers: { 'x-forwarded-for': ip },
    });

  /** A state-changing `/api/v1` request; anything but `INVALID_ORIGIN` passed the CSRF check. */
  async function csrfCode(origin: string): Promise<string> {
    const res = await harness.app.request('/api/v1/t/client/auth/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ email: 'nobody@client.com', password: 'Password#2026!' }),
    });
    return ApiErrorSchema.parse(await res.json()).error.code;
  }

  const signIn = (origin: string, path = '/api/auth/sign-in/email', body?: unknown) =>
    harness.app.request(path, {
      method: 'POST',
      headers: {
        origin,
        cookie: 'qrew.probe=1',
        'content-type': 'application/json',
        'sec-fetch-site': 'same-origin',
      },
      body: JSON.stringify(body ?? { email: 'nobody@client.com', password: 'Password#2026!' }),
    });

  const preflight = async (origin: string) =>
    (
      await harness.app.request('/api/v1/me', {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'POST' },
      })
    ).headers.get('access-control-allow-origin');

  describe('happy paths', () => {
    it('activates a checked address, serves its lookup and trusts its origin', async () => {
      const added = await cli('add', 'client', HOST);
      expect(added.domains[0]).toMatchObject({ status: 'pending', isPrimary: false });

      const checked = await cli('check', HOST);
      expect(checked).toMatchObject({ passed: true, domains: [{ status: 'active' }] });

      const res = await lookup(HOST);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('public, max-age=60');
      expect(PublicHostDtoSchema.parse(await res.json())).toEqual({
        hostname: HOST,
        tenantSlug: 'client',
        brand: { displayName: 'Client Ltd', logoUrl: null, iconUrl: null },
        primaryHost: null,
        isPrimary: false,
      });

      const origin = `https://${HOST}`;
      expect(await csrfCode(origin)).not.toBe('INVALID_ORIGIN');
      expect((await signIn(origin)).status).toBe(401);
      expect(await preflight(origin)).toBe(origin);
    });

    it('moves the primary flag', async () => {
      await activate(HOST);
      await activate(SECOND);
      await cli('primary', HOST);
      await cli('primary', SECOND);

      const old = PublicHostDtoSchema.parse(await (await lookup(HOST)).json());
      expect(old).toMatchObject({ isPrimary: false, primaryHost: SECOND });
      const current = PublicHostDtoSchema.parse(await (await lookup(SECOND)).json());
      expect(current).toMatchObject({ isPrimary: true, primaryHost: SECOND });
    });

    it('sets and clears the brand, keeping fields that were not given', async () => {
      await activate(HOST);
      await cli(
        'brand',
        'client',
        '--name',
        'Client Office',
        '--logo',
        'https://cdn.client.com/logo.png',
      );
      await cli('brand', 'client', '--icon', 'https://cdn.client.com/icon.png');

      const branded = PublicHostDtoSchema.parse(await (await lookup(HOST)).json());
      expect(branded.brand).toEqual({
        displayName: 'Client Office',
        logoUrl: 'https://cdn.client.com/logo.png',
        iconUrl: 'https://cdn.client.com/icon.png',
      });

      await cli('brand', 'client', '--name', '');
      const cleared = PublicHostDtoSchema.parse(await (await lookup(HOST)).json());
      expect(cleared.brand.displayName).toBe('Client Ltd');
    });

    it('audits every change as a platform entry', async () => {
      await activate(HOST);
      await cli('primary', HOST);
      await cli('brand', 'client', '--name', 'Client Office');
      await cli('remove', HOST);

      const rows = await harness.container.db
        .select({ action: auditLogs.action })
        .from(auditLogs)
        .where(eq(auditLogs.scopeType, 'platform'));
      expect(rows.map((row) => row.action).sort()).toEqual([
        'tenant.brand.updated',
        'tenant.domain.added',
        'tenant.domain.checked',
        'tenant.domain.primary_set',
        'tenant.domain.removed',
      ]);
    });
  });

  describe('edge cases', () => {
    it('stores hostnames lowercase', async () => {
      await cli('add', 'client', 'App.Client.com');
      await cli('check', 'APP.CLIENT.COM');
      expect((await cli('list')).domains).toMatchObject([{ hostname: HOST, status: 'active' }]);
      expect((await lookup('App.Client.Com')).status).toBe(200);
      await expect(cli('add', 'client', HOST)).rejects.toMatchObject({ code: 'DOMAIN_TAKEN' });
    });

    it('keeps a tenant without a domain on the web origin', async () => {
      const [tenant] = await harness.container.db
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.slug, 'client'));
      const tenantId = asTenantId(tenant?.id ?? '');
      const own = harness.env.WEB_PUBLIC_ORIGIN;

      expect(await harness.container.clientDomains.tenantPublicOrigin(tenantId)).toBe(own);
      expect(await preflight(own)).toBe(own);
      expect(await csrfCode(own)).not.toBe('INVALID_ORIGIN');

      await activate(HOST);
      await cli('primary', HOST);
      expect(await harness.container.clientDomains.tenantPublicOrigin(tenantId)).toBe(
        `https://${HOST}`,
      );
    });

    it('gives a removed hostname to another tenant as pending', async () => {
      await activate(HOST);
      await cli('remove', HOST);
      const reused = await cli('add', 'other', HOST);
      expect(reused.domains[0]).toMatchObject({ tenantSlug: 'other', status: 'pending' });
    });

    it('keeps an active address active when a later check fails', async () => {
      await activate(HOST);
      unresolved.set(HOST, 'HTTPS answered with status 502');
      const result = await cli('check', HOST);
      expect(result).toMatchObject({
        passed: false,
        domains: [{ status: 'active', lastCheckResult: 'HTTPS answered with status 502' }],
      });
    });

    it('refuses an address removed by another process on the very next request', async () => {
      await activate(HOST);
      const origin = `https://${HOST}`;
      expect(await preflight(origin)).toBe(origin);

      // Straight to the table: what the CLI process does is invisible to this process's cache.
      await harness.container.db
        .update(tenantDomains)
        .set({ status: 'removed' })
        .where(eq(tenantDomains.hostname, HOST));

      expect(await preflight(origin)).toBeNull();
      expect(await csrfCode(origin)).toBe('INVALID_ORIGIN');
      expect((await signIn(origin)).status).toBe(403);
      expect((await lookup(HOST)).status).toBe(404);
    });
  });

  describe('error cases', () => {
    it('refuses the same hostname for a second tenant', async () => {
      await cli('add', 'client', HOST);
      await expect(cli('add', 'other', HOST)).rejects.toMatchObject({ code: 'DOMAIN_TAKEN' });
      await cli('check', HOST);
      await expect(cli('add', 'other', HOST)).rejects.toMatchObject({ code: 'DOMAIN_TAKEN' });
    });

    it('leaves an address pending when its check fails, and says why', async () => {
      unresolved.set(HOST, 'DNS points to elsewhere.example');
      await cli('add', 'client', HOST);
      const result = await cli('check', HOST);
      expect(result).toMatchObject({
        passed: false,
        domains: [{ status: 'pending', lastCheckResult: 'DNS points to elsewhere.example' }],
      });
      await expect(cli('primary', HOST)).rejects.toMatchObject({ code: 'DOMAIN_NOT_ACTIVE' });
    });

    it('keeps the old primary when the new one is not active', async () => {
      await activate(HOST);
      await cli('primary', HOST);
      await cli('add', 'client', SECOND);
      await expect(cli('primary', SECOND)).rejects.toMatchObject({ code: 'DOMAIN_NOT_ACTIVE' });
      const host = PublicHostDtoSchema.parse(await (await lookup(HOST)).json());
      expect(host.isPrimary).toBe(true);
    });

    it('does not trust or reveal pending, removed or unknown hosts', async () => {
      await cli('add', 'client', 'pending.client.com');
      await activate(HOST);
      await cli('remove', HOST);

      for (const host of ['pending.client.com', HOST, 'unknown.client.com', 'not a host']) {
        const res = await lookup(encodeURIComponent(host));
        expect(res.status).toBe(404);
        expect(ApiErrorSchema.parse(await res.json()).error).toMatchObject({
          code: 'NOT_FOUND',
          message: 'Requested resource was not found',
        });
      }
      for (const host of ['pending.client.com', HOST, 'unknown.client.com']) {
        const origin = `https://${host}`;
        expect(await preflight(origin)).toBeNull();
        expect(await csrfCode(origin)).toBe('INVALID_ORIGIN');
        expect((await signIn(origin)).status).toBe(403);
      }
    });

    it('never redirects a password reset to a client address', async () => {
      await activate(HOST);
      const reset = (origin: string, redirectTo: string) =>
        signIn(origin, '/api/auth/request-password-reset', {
          email: 'nobody@client.com',
          redirectTo,
        });
      const own = harness.env.WEB_PUBLIC_ORIGIN;

      for (const origin of [own, `https://${HOST}`]) {
        for (const target of [
          `https://${HOST}/reset-password`,
          'https://evil.example/reset-password',
          '//evil.example/reset-password',
        ]) {
          expect((await reset(origin, target)).status).toBe(403);
        }
        expect((await reset(origin, '/reset-password')).status).toBe(200);
      }
    });

    it('trusts a callback link to an active host only', async () => {
      await activate(HOST);
      await cli('add', 'client', 'pending.client.com');
      // A link opened from an email: no `Origin`, only the callback in the query.
      const open = async (callbackURL: string) =>
        (
          await harness.app.request(
            `/api/auth/reset-password/some-token?callbackURL=${encodeURIComponent(callbackURL)}`,
          )
        ).status;

      expect(await open(`https://${HOST}/reset-password`)).toBe(302);
      for (const refused of [
        'https://pending.client.com/reset-password',
        `https://${HOST}.evil.example/reset-password`,
        `http://${HOST}/reset-password`,
      ]) {
        expect(await open(refused)).toBe(403);
      }
    });

    it('lets only one of two tenants claim a hostname at the same time', async () => {
      const results = await Promise.allSettled([
        cli('add', 'client', HOST),
        cli('add', 'other', HOST),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect((await cli('list')).domains).toHaveLength(1);
    });

    it('leaves one primary after two changes at the same time', async () => {
      await activate(HOST);
      await activate(SECOND);
      await Promise.all([cli('primary', HOST), cli('primary', SECOND)]);
      const primaries = (await cli('list')).domains.filter((domain) => domain.isPrimary);
      expect(primaries).toHaveLength(1);
    });

    it('does not check or remove a removed address', async () => {
      await activate(HOST);
      await cli('remove', HOST);
      await expect(cli('check', HOST)).rejects.toMatchObject({ code: 'DOMAIN_REMOVED' });
      await expect(cli('remove', HOST)).rejects.toMatchObject({ code: 'DOMAIN_REMOVED' });
    });

    it('refuses Google sign-in from a client address only', async () => {
      await activate(HOST);
      const body = { provider: 'google', callbackURL: '/' };

      const refused = await signIn(`https://${HOST}`, '/api/auth/sign-in/social', body);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: 'GOOGLE_SIGN_IN_UNAVAILABLE' });

      const own = await signIn(harness.env.WEB_PUBLIC_ORIGIN, '/api/auth/sign-in/social', body);
      expect(own.status).toBe(200);
    });

    it('refuses Qrew’s own host and unknown tenants', async () => {
      await expect(cli('add', 'nobody', HOST)).rejects.toMatchObject({ code: 'TENANT_NOT_FOUND' });
      await expect(cli('check', HOST)).rejects.toMatchObject({ code: 'DOMAIN_NOT_FOUND' });
      await expect(cli('brand', 'client')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      await expect(cli('brand', 'client', '--logo', 'http://x.com/a.png')).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
    });

    it('rate limits the lookup per caller', async () => {
      let status = 0;
      for (let i = 0; i <= 600; i += 1) {
        status = (await lookup('unknown.client.com')).status;
      }
      expect(status).toBe(429);
    });

    it('no longer offers the tenant domain permissions', () => {
      for (const action of ['read', 'add', 'verify', 'remove']) {
        expect(PERMISSION_CATALOG_BY_KEY.get(`tenant.domain.${action}`)?.isActive).toBe(false);
      }
    });
  });
});
