import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runOnboard } from '../../src/cli/onboarding/run-onboard.js';
import { asTenantId } from '../../src/modules/authz/index.js';
import {
  createTestHarness,
  extractFirstUrl,
  TestCookieJar,
  type TestHarness,
} from '../helpers/test-harness.js';

const PASSWORD = 'Password#2026!';
const OWNER = 'rahim@example.test';
const SHOP = [
  ['tenant-name', 'Rahim Traders'],
  ['tenant-slug', 'rahim-traders'],
  ['office-name', 'Main Shop'],
  ['office-slug', 'main-shop'],
  ['currency', 'USD'],
  ['owner-email', OWNER],
  ['owner-name', 'Rahim'],
  ['template', 'ecommerce-basic'],
].flatMap(([flag, value]) => [`--${flag}`, value as string]);

async function createHarness(enabled: 'true' | 'false'): Promise<TestHarness> {
  vi.stubEnv('PUBLIC_SIGN_UP_ENABLED', enabled);
  vi.stubEnv('SELF_SERVICE_TENANTS_ENABLED', enabled);
  try {
    return await createTestHarness();
  } finally {
    vi.unstubAllEnvs();
  }
}

function post(harness: TestHarness, route: string, body: unknown, jar?: TestCookieJar) {
  return harness.app.request(route, {
    method: 'POST',
    headers: {
      cookie: jar?.toHeader() ?? '',
      origin: harness.env.WEB_PUBLIC_ORIGIN,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

function signUp(harness: TestHarness, email: string) {
  return post(harness, '/api/auth/sign-up/email', {
    name: 'Stranger',
    email,
    password: PASSWORD,
  });
}

async function signIn(harness: TestHarness, email: string): Promise<TestCookieJar> {
  const res = await post(harness, '/api/auth/sign-in/email', { email, password: PASSWORD });
  expect(res.status).toBe(200);
  const jar = new TestCookieJar();
  jar.ingest(res);
  return jar;
}

async function count(harness: TestHarness, table: 'user' | 'tenants'): Promise<number> {
  const result = await harness.container.db.execute<{ total: number }>(
    sql`SELECT count(*)::int AS total FROM ${sql.identifier(table)}`,
  );
  return result.rows[0]?.total ?? -1;
}

/** Onboards the shop and sets the owner's password through the emailed link. */
async function onboardOwner(harness: TestHarness): Promise<TestCookieJar> {
  const result = await runOnboard(SHOP, {
    container: harness.container,
    emailFailed: () => false,
  });
  expect(result).toMatchObject({ status: 'created', ownerAccount: 'new', setupEmail: 'sent' });

  const link = new URL(extractFirstUrl(harness.emailSpy.sent[0]?.text ?? ''));
  const opened = await harness.app.request(`${link.pathname}${link.search}`);
  const token = new URL(opened.headers.get('location') ?? '').searchParams.get('token');
  const reset = await post(harness, '/api/auth/reset-password', { token, newPassword: PASSWORD });
  expect(reset.status).toBe(200);
  return signIn(harness, OWNER);
}

describe('Provisioning flags', () => {
  describe('switched off', () => {
    let harness: TestHarness;

    beforeAll(async () => {
      harness = await createHarness('false');
    });

    beforeEach(async () => {
      await harness.resetDatabase();
    });

    afterAll(async () => {
      await harness.close();
    });

    describe('happy paths', () => {
      it('onboards a shop whose owner sets a password, signs in and invites a member', async () => {
        const owner = await onboardOwner(harness);
        const tenants = await harness.app.request('/api/v1/tenants', {
          headers: { cookie: owner.toHeader() },
        });
        const [tenant] = (await tenants.json()) as { id: string }[];
        await harness.container.authzRepo.ensureSystemRolesSeeded();
        const role = await harness.container.authzRepo.insertCustomRole({
          tenantId: asTenantId(tenant?.id ?? ''),
          officeId: null,
          scopeType: 'tenant',
          key: 'viewer',
          name: 'Viewer',
          permissions: ['tenant.read'],
        });
        harness.emailSpy.clear();

        const invite = await post(
          harness,
          `/api/v1/tenants/${tenant?.id}/invitations`,
          { email: 'alice@example.test', roleId: role.id },
          owner,
        );
        expect(invite.status).toBe(201);
        const token = new URL(
          extractFirstUrl(harness.emailSpy.sent[0]?.text ?? ''),
        ).searchParams.get('token');
        const accept = await post(harness, '/api/v1/t/rahim-traders/invitations/accept', {
          token,
          name: 'Alice',
          password: PASSWORD,
        });
        expect(accept.status).toBe(200);
        const login = await post(harness, '/api/v1/t/rahim-traders/auth/login', {
          email: 'alice@example.test',
          password: PASSWORD,
        });
        expect(login.status).toBe(200);
      });
    });

    describe('edge cases', () => {
      it('still sends verification and reset email to an existing account', async () => {
        const { userDirectory, passwordHasher, db } = harness.container;
        await userDirectory.provisionVerifiedCredentialUser({
          email: OWNER,
          name: 'Rahim',
          passwordHash: await passwordHasher.hash(PASSWORD),
        });
        await db.execute(sql`UPDATE "user" SET email_verified = false`);

        const verification = await post(harness, '/api/auth/send-verification-email', {
          email: OWNER,
        });
        const reset = await post(harness, '/api/auth/request-password-reset', { email: OWNER });

        expect(verification.status).toBe(200);
        expect(reset.status).toBe(200);
        expect(harness.emailSpy.sent.map((mail) => mail.to)).toEqual([OWNER, OWNER]);
      });
    });

    describe('error cases', () => {
      it('refuses sign-up and creates no user', async () => {
        const res = await signUp(harness, 'stranger@example.test');

        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: 'EMAIL_PASSWORD_SIGN_UP_DISABLED' });
        expect(await count(harness, 'user')).toBe(0);
        expect(harness.emailSpy.sent).toHaveLength(0);
      });

      it('creates no user for an unknown Google account', async () => {
        const { socialProviders } = await harness.container.auth.$context;
        const google = socialProviders.find((provider) => provider.id === 'google');
        if (!google) throw new Error('Google provider is not registered');
        // Only the signature check is replaced: the token stands for a genuine Google user.
        const original = google.idToken;
        google.idToken = { verify: async () => true };
        const claims = {
          sub: 'google-stranger',
          email: 'stranger@example.test',
          email_verified: true,
          name: 'Stranger',
        };
        const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
        try {
          const res = await post(harness, '/api/auth/sign-in/social', {
            provider: 'google',
            idToken: { token: `${part({ alg: 'RS256' })}.${part(claims)}.signature` },
            requestSignUp: true,
          });

          expect(res.status).toBe(401);
          expect(await res.json()).toMatchObject({ code: 'OAUTH_LINK_ERROR' });
          expect(await count(harness, 'user')).toBe(0);
        } finally {
          google.idToken = original;
        }
      });

      it('refuses a verified owner who creates a tenant', async () => {
        const owner = await onboardOwner(harness);

        const res = await post(
          harness,
          '/api/v1/tenants',
          { name: 'Second Shop', slug: 'second-shop' },
          owner,
        );

        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({
          error: { code: 'TENANT_SELF_SERVICE_DISABLED' },
        });
        expect(await count(harness, 'tenants')).toBe(1);
      });
    });
  });

  describe('switched on', () => {
    let harness: TestHarness;

    beforeAll(async () => {
      harness = await createHarness('true');
    });

    beforeEach(async () => {
      await harness.resetDatabase();
    });

    afterAll(async () => {
      await harness.close();
    });

    describe('happy paths', () => {
      it('lets a new account sign up, verify and create a tenant', async () => {
        expect((await signUp(harness, OWNER)).status).toBe(200);
        const link = new URL(extractFirstUrl(harness.emailSpy.sent[0]?.text ?? ''));
        const verified = await harness.app.request(`${link.pathname}${link.search}`);
        const jar = new TestCookieJar();
        jar.ingest(verified);

        const res = await post(
          harness,
          '/api/v1/tenants',
          { name: 'Own Shop', slug: 'own-shop' },
          jar,
        );

        expect(res.status).toBe(201);
      });
    });
  });
});
