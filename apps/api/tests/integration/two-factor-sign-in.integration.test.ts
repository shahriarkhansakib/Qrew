import { generateKeyPairSync, sign } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  authAccounts,
  authSessions,
  authUsers,
} from '../../src/modules/authn/infrastructure/schema.js';
import {
  needsTwoFactorStep,
  TWO_FACTOR_RETURN_PATH,
} from '../../src/modules/authn/infrastructure/two-factor-gate.js';
import { generateId } from '../../src/shared/id.js';
import {
  createTestHarness,
  extractFirstUrl,
  TestCookieJar,
  type TestHarness,
} from '../helpers/test-harness.js';
import { generateTotpCodeFromUri } from '../helpers/totp.js';

const PASSWORD = 'StrongPassword#2026!';

/**
 * Every route of the installed auth library: what it does about a session. A route missing here
 * fails the test below, so a library update that adds a way in gets looked at.
 */
const AUTH_ROUTES = {
  opensSession: ['/callback/:id', '/sign-in/email', '/sign-in/social', '/verify-email'],
  /** Opens one only after a session or a code was already given. */
  opensSessionAfterProof: [
    '/change-password',
    '/two-factor/disable',
    '/two-factor/enable',
    '/two-factor/verify-backup-code',
    '/two-factor/verify-otp',
    '/two-factor/verify-totp',
  ],
  /** Opens none here: an account must verify its email first. */
  opensNone: [
    '/account-info',
    '/change-email',
    '/delete-user',
    '/delete-user/callback',
    '/error',
    '/get-access-token',
    '/get-session',
    '/link-social',
    '/list-accounts',
    '/list-sessions',
    '/ok',
    '/refresh-token',
    '/request-password-reset',
    '/reset-password',
    '/reset-password/:token',
    '/revoke-other-sessions',
    '/revoke-session',
    '/revoke-sessions',
    '/send-verification-email',
    '/sign-out',
    '/sign-up/email',
    '/two-factor/generate-backup-codes',
    '/two-factor/get-totp-uri',
    '/two-factor/send-otp',
    '/unlink-account',
    '/update-session',
    '/update-user',
    '/verify-password',
  ],
} as const;

const googleKey = generateKeyPairSync('rsa', { modulusLength: 2048 });

interface Account {
  readonly id: string;
  readonly email: string;
  readonly jar: TestCookieJar;
}

describe('Two-factor on every sign-in method', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await harness.close();
  });

  async function request(
    jar: TestCookieJar,
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<Response> {
    const res = await harness.app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: jar.toHeader(),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    jar.ingest(res);
    return res;
  }

  async function verificationLink(): Promise<string> {
    const url = new URL(extractFirstUrl(harness.emailSpy.sent.at(-1)!.text));
    return `${url.pathname}${url.search}`;
  }

  /** A verified, signed-in account with a linked Google identity. */
  async function createAccount(email: string): Promise<Account> {
    const jar = new TestCookieJar();
    const signUp = await request(jar, '/api/auth/sign-up/email', {
      body: { name: 'Two Factor', email, password: PASSWORD },
    });
    const { user } = (await signUp.json()) as { user: { id: string } };
    await request(jar, await verificationLink());
    await harness.container.db.insert(authAccounts).values({
      id: generateId(),
      accountId: `google-${email}`,
      providerId: 'google',
      userId: user.id,
    });
    return { id: user.id, email, jar };
  }

  /** Turns two-factor on and signs every session of the account out. */
  async function enableTwoFactor(account: Account, body: { password?: string } = {}) {
    const enable = await request(account.jar, '/api/auth/two-factor/enable', { body });
    expect(enable.status).toBe(200);
    const { totpURI, backupCodes } = (await enable.json()) as {
      totpURI: string;
      backupCodes: string[];
    };
    const verified = await request(account.jar, '/api/auth/two-factor/verify-totp', {
      body: { code: generateTotpCodeFromUri(totpURI) },
    });
    expect(verified.status).toBe(200);
    await harness.container.db.delete(authSessions);
    return { totpURI, backupCodes };
  }

  function idTokenFor(email: string): string {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      sub: `google-${email}`,
      email,
      email_verified: true,
      name: 'Two Factor',
      aud: harness.env.GOOGLE_CLIENT_ID,
      iss: 'https://accounts.google.com',
      iat: now,
      exp: now + 3600,
    };
    const unsigned = `${part({ alg: 'RS256', kid: 'test' })}.${part(claims)}`;
    const signature = sign('sha256', Buffer.from(unsigned), googleKey.privateKey);
    return `${unsigned}.${signature.toString('base64url')}`;
  }

  /** Runs the whole Google redirect against a stubbed token endpoint. */
  async function signInWithGoogle(email: string, jar = new TestCookieJar()) {
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith('https://oauth2.googleapis.com/token')) {
        throw new Error(`Unexpected request to ${url}`);
      }
      return Response.json({
        access_token: 'access',
        token_type: 'Bearer',
        expires_in: 3600,
        id_token: idTokenFor(email),
      });
    });
    const start = await request(jar, '/api/auth/sign-in/social', {
      body: { provider: 'google', callbackURL: '/auth/landing' },
    });
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get('state');
    const res = await request(jar, `/api/auth/callback/google?code=code&state=${state}`);
    vi.unstubAllGlobals();
    return { jar, status: res.status, location: res.headers.get('location') };
  }

  /** Signs in with an id token the app already has, checked against stubbed Google keys. */
  async function signInWithGoogleIdToken(email: string) {
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith('https://www.googleapis.com/oauth2/v3/certs')) {
        throw new Error(`Unexpected request to ${url}`);
      }
      const jwk = googleKey.publicKey.export({ format: 'jwk' });
      return Response.json({ keys: [{ ...jwk, kid: 'test', alg: 'RS256', use: 'sig' }] });
    });
    const jar = new TestCookieJar();
    const res = await request(jar, '/api/auth/sign-in/social', {
      body: { provider: 'google', idToken: { token: idTokenFor(email) } },
    });
    vi.unstubAllGlobals();
    return { jar, status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  async function sessionsOf(account: Account): Promise<number> {
    const rows = await harness.container.db
      .select({ id: authSessions.id })
      .from(authSessions)
      .where(eq(authSessions.userId, account.id));
    return rows.length;
  }

  async function expectNoAccess(account: Account, jar: TestCookieJar): Promise<void> {
    expect(await sessionsOf(account)).toBe(0);
    for (const path of ['/api/v1/me', '/api/v1/platform/summary', '/api/v1/tenants']) {
      expect((await request(jar, path)).status, path).toBe(401);
    }
  }

  describe('happy paths', () => {
    it('signs in with Google and the code', async () => {
      const account = await createAccount('owner@qrew.test');
      const { totpURI } = await enableTwoFactor(account, { password: PASSWORD });

      const { jar, status, location } = await signInWithGoogle(account.email);
      expect(status).toBe(302);
      expect(location).toBe(TWO_FACTOR_RETURN_PATH);
      await expectNoAccess(account, jar);

      const verified = await request(jar, '/api/auth/two-factor/verify-totp', {
        body: { code: generateTotpCodeFromUri(totpURI) },
      });
      expect(verified.status).toBe(200);
      expect((await request(jar, '/api/v1/me')).status).toBe(200);
    });

    it('signs in with Google at once when two-factor is off', async () => {
      const account = await createAccount('plain@qrew.test');
      const { jar, location } = await signInWithGoogle(account.email);
      expect(location).toBe('/auth/landing');
      expect((await request(jar, '/api/v1/me')).status).toBe(200);
    });
  });

  describe('edge cases', () => {
    it('lets a Google-only account finish with a backup code', async () => {
      const account = await createAccount('google-only@qrew.test');
      await harness.container.db
        .delete(authAccounts)
        .where(eq(authAccounts.providerId, 'credential'));
      const { backupCodes } = await enableTwoFactor(account);

      const { jar } = await signInWithGoogle(account.email);
      await expectNoAccess(account, jar);
      const verified = await request(jar, '/api/auth/two-factor/verify-backup-code', {
        body: { code: backupCodes[0] },
      });
      expect(verified.status).toBe(200);
      expect((await request(jar, '/api/v1/me')).status).toBe(200);
    });

    it('asks a platform admin for the code before any platform route answers', async () => {
      const account = await createAccount('admin@qrew.test');
      await harness.container.bootstrapSuperAdmin.execute({ email: account.email });
      const { totpURI } = await enableTwoFactor(account, { password: PASSWORD });

      const { jar } = await signInWithGoogle(account.email);
      await expectNoAccess(account, jar);
      await request(jar, '/api/auth/two-factor/verify-totp', {
        body: { code: generateTotpCodeFromUri(totpURI) },
      });
      expect((await request(jar, '/api/v1/platform/summary')).status).toBe(200);
    });

    it('asks a tenant owner for the code before any tenant route answers', async () => {
      const account = await createAccount('tenant-owner@qrew.test');
      const { authzRepo, tenancyRepo } = harness.container;
      const roles = await authzRepo.ensureSystemRolesSeeded();
      const tenant = await tenancyRepo.insertTenant({ name: 'Owned', slug: 'owned' });
      await tenancyRepo.insertMembership({
        tenantId: tenant.id,
        userId: account.id as never,
        email: account.email,
        name: 'Tenant Owner',
        roleId: roles.tenant_owner,
        status: 'active',
      });
      const { totpURI } = await enableTwoFactor(account, { password: PASSWORD });
      const summary = `/api/v1/tenants/${tenant.id}/summary`;

      const { jar } = await signInWithGoogle(account.email);
      await expectNoAccess(account, jar);
      expect((await request(jar, summary)).status).toBe(401);
      await request(jar, '/api/auth/two-factor/verify-totp', {
        body: { code: generateTotpCodeFromUri(totpURI) },
      });
      expect((await request(jar, summary)).status).toBe(200);
    });

    it('asks for the code after a Google id token', async () => {
      const account = await createAccount('id-token@qrew.test');
      const plain = await signInWithGoogleIdToken(account.email);
      expect(plain.status).toBe(200);
      expect((await request(plain.jar, '/api/v1/me')).status).toBe(200);

      const { totpURI } = await enableTwoFactor(account, { password: PASSWORD });
      const { jar, body } = await signInWithGoogleIdToken(account.email);
      expect(body.twoFactorRedirect).toBe(true);
      await expectNoAccess(account, jar);
      await request(jar, '/api/auth/two-factor/verify-totp', {
        body: { code: generateTotpCodeFromUri(totpURI) },
      });
      expect((await request(jar, '/api/v1/me')).status).toBe(200);
    });

    it('asks for the code after an email verification link', async () => {
      const account = await createAccount('verify@qrew.test');
      await enableTwoFactor(account, { password: PASSWORD });
      await harness.container.db
        .update(authUsers)
        .set({ emailVerified: false })
        .where(eq(authUsers.id, account.id));

      const jar = new TestCookieJar();
      await request(jar, '/api/auth/send-verification-email', {
        body: { email: account.email, callbackURL: '/dashboard' },
      });
      const res = await request(jar, await verificationLink());
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(TWO_FACTOR_RETURN_PATH);
      await expectNoAccess(account, jar);
    });

    it('keeps a signed-in person signed in through a password change', async () => {
      const account = await createAccount('change@qrew.test');
      const { totpURI } = await enableTwoFactor(account, { password: PASSWORD });
      const jar = new TestCookieJar();
      await request(jar, '/api/auth/sign-in/email', {
        body: { email: account.email, password: PASSWORD },
      });
      await request(jar, '/api/auth/two-factor/verify-totp', {
        body: { code: generateTotpCodeFromUri(totpURI) },
      });

      const changed = await request(jar, '/api/auth/change-password', {
        body: {
          currentPassword: PASSWORD,
          newPassword: 'AnotherPassword#2026!',
          revokeOtherSessions: true,
        },
      });
      expect(changed.status).toBe(200);
      expect((await request(jar, '/api/v1/me')).status).toBe(200);
    });

    it('links a Google account while signed in without asking again', async () => {
      const account = await createAccount('link@qrew.test');
      await harness.container.db.delete(authAccounts).where(eq(authAccounts.providerId, 'google'));
      const { totpURI } = await enableTwoFactor(account, { password: PASSWORD });
      const jar = new TestCookieJar();
      await request(jar, '/api/auth/sign-in/email', {
        body: { email: account.email, password: PASSWORD },
      });
      await request(jar, '/api/auth/two-factor/verify-totp', {
        body: { code: generateTotpCodeFromUri(totpURI) },
      });

      vi.stubGlobal('fetch', async () =>
        Response.json({
          access_token: 'access',
          token_type: 'Bearer',
          expires_in: 3600,
          id_token: idTokenFor(account.email),
        }),
      );
      const start = await request(jar, '/api/auth/link-social', {
        body: { provider: 'google', callbackURL: '/settings/security?linked=google' },
      });
      const { url } = (await start.json()) as { url: string };
      const state = new URL(url).searchParams.get('state');
      const res = await request(jar, `/api/auth/callback/google?code=code&state=${state}`);
      expect(res.headers.get('location')).toBe('/settings/security?linked=google');
      expect((await request(jar, '/api/v1/me')).status).toBe(200);
    });
  });

  describe('error cases', () => {
    it('gives no session for a wrong code', async () => {
      const account = await createAccount('wrong@qrew.test');
      await enableTwoFactor(account, { password: PASSWORD });
      const { jar } = await signInWithGoogle(account.email);
      const res = await request(jar, '/api/auth/two-factor/verify-totp', {
        body: { code: '000000' },
      });
      expect(res.status).toBe(401);
      await expectNoAccess(account, jar);
    });

    it('gives no session for an expired code', async () => {
      const account = await createAccount('expired@qrew.test');
      const { totpURI } = await enableTwoFactor(account, { password: PASSWORD });
      const { jar } = await signInWithGoogle(account.email);
      const res = await request(jar, '/api/auth/two-factor/verify-totp', {
        body: { code: generateTotpCodeFromUri(totpURI, Date.now() - 10 * 60 * 1000) },
      });
      expect(res.status).toBe(401);
      await expectNoAccess(account, jar);
    });

    it('knows every route of the auth library, and asks on each that opens a session', () => {
      const routes = Object.values(harness.container.auth.api)
        .map((endpoint) => (endpoint as { path?: string }).path)
        .filter((path) => path !== undefined);
      expect(routes.sort()).toEqual(Object.values(AUTH_ROUTES).flat().sort());

      const session = { token: 'just-opened' };
      const asked = routes.filter((path) =>
        needsTwoFactorStep({
          path,
          context: { newSession: { session, user: { twoFactorEnabled: true } } },
        }),
      );
      expect(asked).toEqual(expect.arrayContaining([...AUTH_ROUTES.opensSession]));
      for (const path of AUTH_ROUTES.opensNone.filter((p) => !p.startsWith('/two-factor/'))) {
        expect(asked, path).toContain(path);
      }
    });

    it('gives no session when the challenge cookie is missing', async () => {
      const account = await createAccount('nocookie@qrew.test');
      const { totpURI } = await enableTwoFactor(account, { password: PASSWORD });
      await signInWithGoogle(account.email);
      const jar = new TestCookieJar();
      const res = await request(jar, '/api/auth/two-factor/verify-totp', {
        body: { code: generateTotpCodeFromUri(totpURI) },
      });
      expect(res.status).toBe(401);
      await expectNoAccess(account, jar);
    });
  });
});
