import { createHmac } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { authUsers } from '../../src/modules/authn/infrastructure/schema.js';
import { asOfficeId, asTenantId } from '../../src/modules/authz/index.js';
import { tenantMemberships, tenants } from '../../src/modules/tenancy/infrastructure/schema.js';
import { FastTestPasswordHasher } from '../helpers/fast-password-hasher.js';
import {
  createTestHarness,
  extractFirstUrl,
  TestCookieJar,
  type TestHarness,
} from '../helpers/test-harness.js';

const PASSWORD = 'StrongPassword#2026!';
const NEW_PASSWORD = 'ChangedPassword#2026!';
const OWNER = 'owner@alpha.test';

function totpCode(totpUri: string): string {
  const secret = new URL(totpUri).searchParams.get('secret') ?? '';
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret.toUpperCase().replace(/=+$/, '')]
    .map((char) => alphabet.indexOf(char).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)));
  const hmac = createHmac('sha1', key).update(counter).digest();
  const offset = (hmac.at(-1) ?? 0) & 0x0f;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

describe('Company sign-in page for linked universal accounts (#147)', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  }, 60_000);

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness.close();
  });

  function post(path: string, body: unknown, jar?: TestCookieJar) {
    return harness.app.request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(jar ? { cookie: jar.toHeader() } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  function get(path: string, jar: TestCookieJar) {
    return harness.app.request(path, { headers: { cookie: jar.toHeader() } });
  }

  async function errorCode(res: Response): Promise<string> {
    return ((await res.json()) as { error: { code: string } }).error.code;
  }

  async function registerUser(email: string) {
    harness.emailSpy.clear();
    const signUp = await post('/api/auth/sign-up/email', {
      name: 'Owner One',
      email,
      password: PASSWORD,
    });
    expect(signUp.status).toBe(200);
    const { user } = (await signUp.json()) as { user: { id: string } };
    const url = new URL(extractFirstUrl(harness.emailSpy.sent[0]?.text ?? ''));
    const jar = new TestCookieJar();
    jar.ingest(await harness.app.request(`${url.pathname}${url.search}`));
    return { jar, userId: user.id, email };
  }

  async function createTenant(jar: TestCookieJar, slug: string) {
    const res = await post('/api/v1/tenants', { name: slug, slug }, jar);
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; slug: string };
  }

  async function setUpOwner(email = OWNER) {
    const owner = await registerUser(email);
    const alpha = await createTenant(owner.jar, 'alpha-corp');
    const beta = await createTenant(owner.jar, 'beta-corp');
    return { owner, alpha, beta };
  }

  async function signIn(slug: string, email: string, password = PASSWORD) {
    const jar = new TestCookieJar();
    const res = await post(`/api/v1/t/${slug}/auth/login`, { email, password });
    jar.ingest(res);
    return { res, jar };
  }

  async function addLocalMember(tenantId: string, email: string) {
    return harness.container.tenancyRepo.insertMembership({
      tenantId: asTenantId(tenantId),
      userId: null,
      email,
      name: 'Local Member',
      passwordHash: await new FastTestPasswordHasher().hash(PASSWORD),
      roleId: null,
    });
  }

  async function enableTwoFactor(jar: TestCookieJar) {
    const enabled = await post('/api/auth/two-factor/enable', { password: PASSWORD }, jar);
    expect(enabled.status).toBe(200);
    const { totpURI, backupCodes } = (await enabled.json()) as {
      totpURI: string;
      backupCodes: string[];
    };
    const verified = await post(
      '/api/auth/two-factor/verify-totp',
      { code: totpCode(totpURI) },
      jar,
    );
    expect(verified.status).toBe(200);
    jar.ingest(verified);
    return { totpURI, backupCodes };
  }

  describe('happy paths', () => {
    it('signs a Tenant Owner in to the dashboard and an office of theirs', async () => {
      const { owner, alpha } = await setUpOwner();
      const office = await post(
        `/api/v1/tenants/${alpha.id}/offices`,
        { name: 'Dhaka', slug: 'dhaka' },
        owner.jar,
      );
      const { id: officeId } = (await office.json()) as { id: string };
      const roles = await harness.container.authzRepo.ensureSystemRolesSeeded();
      const membership = await harness.container.tenancyRepo.findMembershipByTenantAndEmail(
        asTenantId(alpha.id),
        OWNER,
      );
      await harness.container.tenancyRepo.insertOfficeAssignment({
        tenantId: asTenantId(alpha.id),
        officeId: asOfficeId(officeId),
        membershipId: membership?.id ?? '',
        roleId: roles.office_owner,
      });

      const { res, jar } = await signIn(alpha.slug, OWNER);

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        actorKind: 'tenant_member',
        canReturnToUniversalHub: false,
        membership: { accountType: 'universal', userId: owner.userId },
        defaultRedirectPath: `/t/${alpha.slug}/dashboard`,
      });
      expect(res.headers.getSetCookie().join()).not.toContain('session_token');
      expect((await get(`/api/v1/t/${alpha.slug}/access-context`, jar)).status).toBe(200);
      expect((await get(`/api/v1/tenants/${alpha.id}/offices`, jar)).status).toBe(200);
      expect(
        (await get(`/api/v1/tenants/${alpha.id}/offices/${officeId}/members`, jar)).status,
      ).toBe(200);
    });

    it('asks a two-factor account for its code before the session starts', async () => {
      const { owner, alpha } = await setUpOwner();
      const { totpURI, backupCodes } = await enableTwoFactor(owner.jar);
      const path = `/api/v1/t/${alpha.slug}/auth/two-factor`;

      const first = await signIn(alpha.slug, OWNER);
      expect(await first.res.json()).toEqual({ twoFactorRequired: true });
      expect((await get(`/api/v1/t/${alpha.slug}/access-context`, first.jar)).status).toBe(401);

      const second = await post(path, { code: totpCode(totpURI) }, first.jar);
      expect(second.status).toBe(200);
      first.jar.ingest(second);
      expect((await get(`/api/v1/t/${alpha.slug}/access-context`, first.jar)).status).toBe(200);

      const again = await signIn(alpha.slug, OWNER);
      const withBackup = await post(
        path,
        { code: backupCodes[0], method: 'backup_code' },
        again.jar,
      );
      expect(withBackup.status).toBe(200);
    });

    it('changes the one shared password from the company page', async () => {
      const { owner, alpha, beta } = await setUpOwner();
      const onBeta = await signIn(beta.slug, OWNER);
      harness.emailSpy.clear();

      await post(`/api/v1/t/${alpha.slug}/auth/forgot-password`, { email: OWNER });
      await harness.container.backgroundTasks.idle();
      expect(harness.emailSpy.sent.map((m) => m.to)).toEqual([OWNER]);
      const token = new URL(extractFirstUrl(harness.emailSpy.sent[0]?.text ?? '')).searchParams.get(
        'token',
      );
      const reset = await post(`/api/v1/t/${alpha.slug}/auth/reset-password`, {
        token,
        password: NEW_PASSWORD,
      });
      expect(reset.status).toBe(200);

      expect((await get('/api/v1/me', owner.jar)).status).toBe(401);
      expect((await get(`/api/v1/t/${beta.slug}/access-context`, onBeta.jar)).status).toBe(401);
      expect((await signIn(beta.slug, OWNER)).res.status).toBe(401);
      expect((await signIn(beta.slug, OWNER, NEW_PASSWORD)).res.status).toBe(200);
      const universal = await post('/api/auth/sign-in/email', {
        email: OWNER,
        password: NEW_PASSWORD,
      });
      expect(universal.status).toBe(200);
    });

    it('copies a changed account name onto every membership', async () => {
      const { owner } = await setUpOwner();

      const res = await post('/api/auth/update-user', { name: 'Renamed Owner' }, owner.jar);

      expect(res.status).toBe(200);
      const rows = await harness.container.db
        .select({ name: tenantMemberships.name, email: tenantMemberships.email })
        .from(tenantMemberships)
        .where(eq(tenantMemberships.userId, owner.userId));
      expect(rows).toEqual([
        { name: 'Renamed Owner', email: OWNER },
        { name: 'Renamed Owner', email: OWNER },
      ]);
    });

    it('copies a changed account email, except where another member holds it', async () => {
      const { owner, alpha, beta } = await setUpOwner();
      await addLocalMember(beta.id, 'new@alpha.test');

      await harness.container.tenancyRepo.syncMembershipProfile(owner.userId as never, {
        name: 'Owner One',
        email: 'new@alpha.test',
      });

      const emailIn = async (tenantId: string) =>
        (
          await harness.container.tenancyRepo.findMembershipByTenantAndUser(
            asTenantId(tenantId),
            owner.userId as never,
          )
        )?.email;
      expect(await emailIn(alpha.id)).toBe('new@alpha.test');
      expect(await emailIn(beta.id)).toBe(OWNER);
    });
  });

  describe('edge cases', () => {
    it('lets the owner transfer ownership from a company session, but no one else', async () => {
      const { alpha } = await setUpOwner();
      const local = await addLocalMember(alpha.id, 'local@alpha.test');
      const path = `/api/v1/tenants/${alpha.id}/ownership/transfer`;
      const asLocal = await signIn(alpha.slug, 'local@alpha.test');
      const asOwner = await signIn(alpha.slug, OWNER);

      expect((await post(path, { targetMembershipId: local.id }, asLocal.jar)).status).toBe(403);
      expect((await post(path, { targetMembershipId: local.id }, asOwner.jar)).status).toBe(200);
    });

    it('ends company sessions and reset links after a universal password reset', async () => {
      const { alpha } = await setUpOwner();
      const { jar } = await signIn(alpha.slug, OWNER);
      const tokenFromLastEmail = () => {
        const url = new URL(extractFirstUrl(harness.emailSpy.sent.at(-1)?.text ?? ''));
        return url.searchParams.get('token') ?? url.pathname.split('/').at(-1);
      };
      harness.emailSpy.clear();
      await post(`/api/v1/t/${alpha.slug}/auth/forgot-password`, { email: OWNER });
      await harness.container.backgroundTasks.idle();
      const companyToken = tokenFromLastEmail();
      await post('/api/auth/request-password-reset', { email: OWNER });

      const reset = await post('/api/auth/reset-password', {
        token: tokenFromLastEmail(),
        newPassword: NEW_PASSWORD,
      });

      expect(reset.status).toBe(200);
      expect((await get(`/api/v1/t/${alpha.slug}/access-context`, jar)).status).toBe(401);
      const stale = await post(`/api/v1/t/${alpha.slug}/auth/reset-password`, {
        token: companyToken,
        password: PASSWORD,
      });
      expect(await errorCode(stale)).toBe('RESET_TOKEN_USED');
    });

    it('grants nothing in another tenant of the same owner', async () => {
      const { alpha, beta } = await setUpOwner();

      const { jar } = await signIn(alpha.slug, OWNER);

      expect((await get(`/api/v1/t/${beta.slug}/access-context`, jar)).status).toBe(403);
      expect((await get(`/api/v1/tenants/${beta.id}/offices`, jar)).status).toBe(403);
      expect((await get('/api/v1/tenants', jar)).status).toBe(401);
      expect((await get('/api/v1/me', jar)).status).toBe(401);
    });

    it('signs a tenant-local member in as before', async () => {
      const { alpha } = await setUpOwner();
      await addLocalMember(alpha.id, 'local@alpha.test');

      const { res } = await signIn(alpha.slug, 'local@alpha.test');

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        membership: { accountType: 'tenant_local', userId: null },
      });
    });

    it('ends company sessions when the password is changed on the account', async () => {
      const { owner, alpha } = await setUpOwner();
      const { jar } = await signIn(alpha.slug, OWNER);

      const res = await post(
        '/api/auth/change-password',
        { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
        owner.jar,
      );

      expect(res.status).toBe(200);
      expect((await get(`/api/v1/t/${alpha.slug}/access-context`, jar)).status).toBe(401);
    });
  });

  describe('error cases', () => {
    it('limits code attempts per challenge and locks the account after ten', async () => {
      const { owner, alpha } = await setUpOwner();
      const { totpURI } = await enableTwoFactor(owner.jar);
      const path = `/api/v1/t/${alpha.slug}/auth/two-factor`;
      const wrong = totpCode(totpURI) === '000000' ? '111111' : '000000';

      const codes: string[] = [];
      for (let challenge = 0; challenge < 3; challenge++) {
        const { jar } = await signIn(alpha.slug, OWNER);
        for (let attempt = 0; attempt < 6; attempt++) {
          const res = await post(path, { code: wrong }, jar);
          codes.push(`${res.status} ${await errorCode(res)}`);
        }
      }

      expect(codes).toContain('400 TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE');
      expect(codes).toContain('429 ACCOUNT_TEMPORARILY_LOCKED');
      const { jar } = await signIn(alpha.slug, OWNER);
      const locked = await post(path, { code: totpCode(totpURI) }, jar);
      expect(locked.status).toBe(429);
    });

    it('answers unknown email, wrong password and wrong tenant alike', async () => {
      const { alpha } = await setUpOwner();
      await registerUser('outsider@other.test');

      const attempts = [
        await signIn(alpha.slug, 'nobody@alpha.test'),
        await signIn(alpha.slug, OWNER, 'WrongPassword#2026!'),
        await signIn(alpha.slug, 'outsider@other.test'),
      ];

      const answers = await Promise.all(
        attempts.map(async ({ res }) => {
          const { error } = (await res.json()) as { error: { code: string; message: string } };
          return [res.status, error.code, error.message];
        }),
      );
      expect(new Set(answers.map((a) => a.join('|'))).size).toBe(1);
      expect(answers[0]?.slice(0, 2)).toEqual([401, 'INVALID_CREDENTIALS']);
    });

    it('refuses a wrong code and a code without a challenge', async () => {
      const { owner, alpha } = await setUpOwner();
      const { totpURI } = await enableTwoFactor(owner.jar);
      const path = `/api/v1/t/${alpha.slug}/auth/two-factor`;
      const { jar } = await signIn(alpha.slug, OWNER);
      const wrong = totpCode(totpURI) === '000000' ? '111111' : '000000';

      const wrongCode = await post(path, { code: wrong }, jar);
      expect(wrongCode.status).toBe(401);
      expect(await errorCode(wrongCode)).toBe('INVALID_CODE');

      // A universal session cookie alone is not a pending challenge.
      const noChallenge = await post(path, { code: totpCode(totpURI) }, owner.jar);
      expect(noChallenge.status).toBe(401);
      expect(await errorCode(noChallenge)).toBe('INVALID_TWO_FACTOR_COOKIE');
    });

    it('refuses a two-factor code on a tenant the account does not belong to', async () => {
      const { alpha } = await setUpOwner();
      const outsider = await registerUser('outsider@other.test');
      const gamma = await createTenant(outsider.jar, 'gamma-corp');
      const { totpURI } = await enableTwoFactor(outsider.jar);
      const { jar } = await signIn(gamma.slug, outsider.email);

      const res = await post(
        `/api/v1/t/${alpha.slug}/auth/two-factor`,
        { code: totpCode(totpURI) },
        jar,
      );

      expect(res.status).toBe(401);
      expect(await errorCode(res)).toBe('INVALID_CREDENTIALS');
    });

    it('refuses a suspended membership and a suspended tenant with the existing codes', async () => {
      const { alpha, beta } = await setUpOwner();
      await harness.container.db
        .update(tenantMemberships)
        .set({ status: 'suspended' })
        .where(eq(tenantMemberships.tenantId, alpha.id));
      await harness.container.db
        .update(tenants)
        .set({ status: 'suspended' })
        .where(eq(tenants.id, beta.id));

      expect(await errorCode((await signIn(alpha.slug, OWNER)).res)).toBe('MEMBERSHIP_INACTIVE');
      expect(await errorCode((await signIn(beta.slug, OWNER)).res)).toBe('TENANT_SUSPENDED');
    });

    it('refuses an unverified account', async () => {
      const { owner, alpha } = await setUpOwner();
      await harness.container.db
        .update(authUsers)
        .set({ emailVerified: false })
        .where(eq(authUsers.id, owner.userId));

      const { res } = await signIn(alpha.slug, OWNER);

      expect(res.status).toBe(403);
      expect(await errorCode(res)).toBe('EMAIL_NOT_VERIFIED');
    });

    it('refuses a platform administrator, including on a session opened before', async () => {
      const { owner, alpha } = await setUpOwner();
      const { jar } = await signIn(alpha.slug, OWNER);
      await harness.container.authzRepo.insertPlatformAssignment({
        userId: owner.userId as never,
        roleKey: 'platform_admin',
        grantedByUserId: null,
      });

      const login = await signIn(alpha.slug, OWNER);
      expect(login.res.status).toBe(403);
      expect(await errorCode(login.res)).toBe('PLATFORM_ADMIN_CUSTOMER_ACCESS_DENIED');

      const open = await get(`/api/v1/tenants/${alpha.id}/offices`, jar);
      expect(open.status).toBe(403);
      expect(await errorCode(open)).toBe('PLATFORM_ADMIN_CUSTOMER_ACCESS_DENIED');

      harness.emailSpy.clear();
      await post(`/api/v1/t/${alpha.slug}/auth/forgot-password`, { email: OWNER });
      await harness.container.backgroundTasks.idle();
      expect(harness.emailSpy.sent).toHaveLength(0);
    });
  });
});
