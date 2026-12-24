import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asTenantId } from '../../src/modules/authz/index.js';
import { PORTAL_AUTH_RATE_LIMITS } from '../../src/modules/tenancy/http/portal-routes.js';
import { FastTestPasswordHasher } from '../helpers/fast-password-hasher.js';
import { createTestHarness, TestCookieJar, type TestHarness } from '../helpers/test-harness.js';

const PASSWORD = 'StrongPassword#2026!';
const PROXY_SECRET = 'portal-rate-limit-proxy-secret-2026';

describe('Tenant portal auth rate limiting (#118)', () => {
  let harness: TestHarness;
  let nowMs = 1_700_000_000_000;

  beforeAll(async () => {
    process.env.TRUSTED_PROXY_HOPS = '2';
    process.env.PROXY_SHARED_SECRET = PROXY_SECRET;
    harness = await createTestHarness({
      enableRateLimit: true,
      rateLimitNow: () => nowMs,
    });
  }, 60_000);

  beforeEach(async () => {
    await harness.container.backgroundTasks.idle();
    await harness.resetDatabase();
    nowMs += 2 * 60 * 60_000;
  });

  afterAll(async () => {
    delete process.env.TRUSTED_PROXY_HOPS;
    delete process.env.PROXY_SHARED_SECRET;
    await harness?.close();
  });

  function post(path: string, body: unknown, headers: Record<string, string> = {}) {
    return harness.app.request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  }

  async function seedTenantWithMember(slug: string, email: string) {
    const signUp = await post('/api/auth/sign-up/email', {
      name: 'Owner',
      email: `owner-${slug}@qrew.test`,
      password: PASSWORD,
    });
    expect(signUp.status).toBe(200);
    const jar = new TestCookieJar();
    // Auto-verify is off in tests; verify via email spy
    const mailText = harness.emailSpy.sent.at(-1)?.text ?? '';
    const verifyUrl = new URL(mailText.match(/https?:\/\/\S+/)?.[0] ?? '');
    jar.ingest(await harness.app.request(`${verifyUrl.pathname}${verifyUrl.search}`));

    const tenantRes = await post(
      '/api/v1/tenants',
      { name: slug, slug },
      { cookie: jar.toHeader() },
    );
    expect(tenantRes.status).toBe(201);
    const tenant = (await tenantRes.json()) as { id: string; slug: string };

    await harness.container.tenancyRepo.insertMembership({
      tenantId: asTenantId(tenant.id),
      userId: null,
      email,
      name: 'Portal Member',
      passwordHash: await new FastTestPasswordHasher().hash(PASSWORD),
      roleId: null,
    });

    return tenant;
  }

  describe('happy paths', () => {
    it('allows requests under the limit, recovers after the window via injected clock, and isolates tenants', async () => {
      const alpha = await seedTenantWithMember('alpha-rl', 'member@qrew.test');
      const beta = await seedTenantWithMember('beta-rl', 'member@qrew.test');

      // 5 failed attempts on alpha-rl are allowed (401)
      for (let i = 0; i < PORTAL_AUTH_RATE_LIMITS.login.perTenantEmail.limit; i++) {
        const res = await post(`/api/v1/t/${alpha.slug}/auth/login`, {
          email: 'member@qrew.test',
          password: 'wrong-password',
        });
        expect(res.status).toBe(401);
      }

      // 6th attempt on alpha-rl is rate limited
      const blocked = await post(`/api/v1/t/${alpha.slug}/auth/login`, {
        email: 'member@qrew.test',
        password: PASSWORD,
      });
      expect(blocked.status).toBe(429);

      // Same email on beta-rl is unaffected
      const otherTenant = await post(`/api/v1/t/${beta.slug}/auth/login`, {
        email: 'member@qrew.test',
        password: PASSWORD,
      });
      expect(otherTenant.status).toBe(200);

      // Advance injected clock past the 15-minute window: alpha-rl works again
      nowMs += PORTAL_AUTH_RATE_LIMITS.login.perTenantEmail.windowMs + 1;
      const recovered = await post(`/api/v1/t/${alpha.slug}/auth/login`, {
        email: 'member@qrew.test',
        password: PASSWORD,
      });
      expect(recovered.status).toBe(200);
    });
  });

  describe('edge cases', () => {
    it('counts unknown emails, normalizes email case/whitespace, and keeps forgot-password responses identical', async () => {
      const alpha = await seedTenantWithMember('edge-rl', 'known@qrew.test');

      // Known and unknown emails return identical 200 bodies under the limit
      const knownRes = await post(`/api/v1/t/${alpha.slug}/auth/forgot-password`, {
        email: 'known@qrew.test',
      });
      const unknownRes = await post(`/api/v1/t/${alpha.slug}/auth/forgot-password`, {
        email: 'unknown@qrew.test',
      });
      expect(knownRes.status).toBe(200);
      expect(unknownRes.status).toBe(200);
      expect(await knownRes.json()).toEqual(await unknownRes.json());

      // Exhaust remaining 2 forgot-password tries for unknown@qrew.test with mixed case/whitespace
      for (const variant of ['  UNKNOWN@qrew.test ', 'Unknown@Qrew.Test']) {
        const res = await post(`/api/v1/t/${alpha.slug}/auth/forgot-password`, {
          email: variant,
        });
        expect(res.status).toBe(200);
      }

      // 4th attempt for unknown email is rate limited
      const blockedUnknown = await post(`/api/v1/t/${alpha.slug}/auth/forgot-password`, {
        email: 'unknown@qrew.test',
      });
      expect(blockedUnknown.status).toBe(429);
    });

    it('skips the IP bucket when x-qrew-proxy-secret is missing or invalid so callers do not share one bucket', async () => {
      const alpha = await seedTenantWithMember('noip-rl', 'user1@qrew.test');

      // Exhaust twoFactor IP limit count WITHOUT a valid proxy secret — should never trigger IP bucket
      for (let i = 0; i < PORTAL_AUTH_RATE_LIMITS.twoFactor.perIp.limit + 5; i++) {
        const res = await post(
          `/api/v1/t/${alpha.slug}/auth/two-factor`,
          { code: '123456', method: 'totp' },
          { 'x-forwarded-for': '198.51.100.1, 10.0.0.1', 'x-qrew-proxy-secret': 'wrong-secret' },
        );
        expect(res.status).not.toBe(429);
      }
    });
  });

  describe('error paths', () => {
    it('returns 429 RATE_LIMITED with Retry-After on login and forgot-password', async () => {
      const alpha = await seedTenantWithMember('err-rl', 'target@qrew.test');

      for (let i = 0; i < PORTAL_AUTH_RATE_LIMITS.login.perTenantEmail.limit; i++) {
        await post(`/api/v1/t/${alpha.slug}/auth/login`, {
          email: 'target@qrew.test',
          password: 'wrong',
        });
      }
      const login429 = await post(`/api/v1/t/${alpha.slug}/auth/login`, {
        email: 'target@qrew.test',
        password: 'wrong',
      });
      expect(login429.status).toBe(429);
      expect(Number(login429.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(((await login429.json()) as { error: { code: string } }).error.code).toBe(
        'RATE_LIMITED',
      );

      for (let i = 0; i < PORTAL_AUTH_RATE_LIMITS.forgotPassword.perTenantEmail.limit; i++) {
        await post(`/api/v1/t/${alpha.slug}/auth/forgot-password`, {
          email: 'target@qrew.test',
        });
      }
      const forgot429 = await post(`/api/v1/t/${alpha.slug}/auth/forgot-password`, {
        email: 'target@qrew.test',
      });
      expect(forgot429.status).toBe(429);
      expect(Number(forgot429.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(((await forgot429.json()) as { error: { code: string } }).error.code).toBe(
        'RATE_LIMITED',
      );
    });

    it('enforces per-IP limits with Retry-After on two-factor, reset-password, and invitations/accept when proxy secret is valid', async () => {
      const alpha = await seedTenantWithMember('ip-rl', 'ipuser@qrew.test');
      const attackerHeaders = {
        'x-forwarded-for': '203.0.113.50, 10.0.0.1',
        'x-qrew-proxy-secret': PROXY_SECRET,
      };
      const otherIpHeaders = {
        'x-forwarded-for': '203.0.113.51, 10.0.0.1',
        'x-qrew-proxy-secret': PROXY_SECRET,
      };

      // two-factor
      for (let i = 0; i < PORTAL_AUTH_RATE_LIMITS.twoFactor.perIp.limit; i++) {
        const res = await post(
          `/api/v1/t/${alpha.slug}/auth/two-factor`,
          { code: '123456', method: 'totp' },
          attackerHeaders,
        );
        expect(res.status).not.toBe(429);
      }
      const twoFactor429 = await post(
        `/api/v1/t/${alpha.slug}/auth/two-factor`,
        { code: '123456', method: 'totp' },
        attackerHeaders,
      );
      expect(twoFactor429.status).toBe(429);
      expect(Number(twoFactor429.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(
        (
          await post(
            `/api/v1/t/${alpha.slug}/auth/two-factor`,
            { code: '123456', method: 'totp' },
            otherIpHeaders,
          )
        ).status,
      ).not.toBe(429);

      // reset-password
      for (let i = 0; i < PORTAL_AUTH_RATE_LIMITS.resetPassword.perIp.limit; i++) {
        const res = await post(
          `/api/v1/t/${alpha.slug}/auth/reset-password`,
          { token: 'invalid-token-000000000000', password: PASSWORD },
          attackerHeaders,
        );
        expect(res.status).not.toBe(429);
      }
      const reset429 = await post(
        `/api/v1/t/${alpha.slug}/auth/reset-password`,
        { token: 'invalid-token-000000000000', password: PASSWORD },
        attackerHeaders,
      );
      expect(reset429.status).toBe(429);
      expect(Number(reset429.headers.get('retry-after'))).toBeGreaterThan(0);

      // invitations/accept
      for (let i = 0; i < PORTAL_AUTH_RATE_LIMITS.acceptInvitation.perIp.limit; i++) {
        const res = await post(
          `/api/v1/t/${alpha.slug}/invitations/accept`,
          { token: 'invalid-token-000000000000', name: 'Test User', password: PASSWORD },
          attackerHeaders,
        );
        expect(res.status).not.toBe(429);
      }
      const accept429 = await post(
        `/api/v1/t/${alpha.slug}/invitations/accept`,
        { token: 'invalid-token-000000000000', name: 'Test User', password: PASSWORD },
        attackerHeaders,
      );
      expect(accept429.status).toBe(429);
      expect(Number(accept429.headers.get('retry-after'))).toBeGreaterThan(0);
    });
  });
});
