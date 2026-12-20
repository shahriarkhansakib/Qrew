import { createHmac } from 'node:crypto';
import { serve } from '@hono/node-server';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  authAccounts,
  authRateLimits,
  authSessions,
  authTwoFactors,
  authUsers,
} from '../../src/modules/authn/infrastructure/schema.js';
import { generateId } from '../../src/shared/id.js';
import {
  createTestHarness,
  extractFirstUrl,
  TestCookieJar,
  type TestHarness,
} from '../helpers/test-harness.js';

function generateTotpCodeFromUri(totpUri: string): string {
  const url = new URL(totpUri);
  const secretBase32 = url.searchParams.get('secret');
  if (!secretBase32) {
    throw new Error(`Missing secret in TOTP URI: ${totpUri}`);
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of secretBase32.toUpperCase().replace(/=+$/, '')) {
    const val = alphabet.indexOf(char);
    if (val >= 0) bits += val.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  }
  const key = Buffer.from(bytes);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', key).update(msg).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const code =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    (((hmac[offset + 1] ?? 0) & 0xff) << 16) |
    (((hmac[offset + 2] ?? 0) & 0xff) << 8) |
    ((hmac[offset + 3] ?? 0) & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

async function signUpVerifiedUser(
  harness: TestHarness,
  params: { name: string; email: string; password: string },
): Promise<{ jar: TestCookieJar; userId: string }> {
  harness.emailSpy.clear();
  const signUpRes = await harness.app.request('/api/auth/sign-up/email', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: harness.env.WEB_PUBLIC_ORIGIN,
    },
    body: JSON.stringify(params),
  });
  expect(signUpRes.status).toBe(200);
  const signUpJson = (await signUpRes.json()) as { user: { id: string } };

  const verifyUrl = new URL(extractFirstUrl(harness.emailSpy.sent[0]!.text));
  const jar = new TestCookieJar();
  const verifyRes = await harness.app.request(`${verifyUrl.pathname}${verifyUrl.search}`, {
    method: 'GET',
    headers: { origin: harness.env.WEB_PUBLIC_ORIGIN },
  });
  expect([200, 302]).toContain(verifyRes.status);
  jar.ingest(verifyRes);

  return { jar, userId: signUpJson.user.id };
}

describe('Authentication Integration (Better Auth + Real PostgreSQL)', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness({ realPasswordHasher: true });
  });

  beforeEach(async () => {
    await harness.resetDatabase();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('registers with scrypt hash, enforces email verification, sets HttpOnly SameSite=Lax cookies, and signs out cleanly', async () => {
    const email = 'asif.user@qrew.test';
    const password = 'StrongPassword#2026!';

    const signUpRes = await harness.app.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        name: 'Asif User',
        email: 'ASIF.User@qrew.test',
        password,
      }),
    });
    expect(signUpRes.status).toBe(200);

    // Unverified user cannot sign in when requireEmailVerification is true
    const unverifiedLoginRes = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ email, password }),
    });
    expect(unverifiedLoginRes.status).toBe(403);

    // Verify stored password is salted scrypt hash, not plaintext
    const accounts = await harness.container.db.select().from(authAccounts);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.password).toBeTruthy();
    expect(accounts[0]?.password).not.toBe(password);
    expect(accounts[0]?.password).toContain(':');

    // Consume verification email link
    expect(harness.emailSpy.sent.length).toBeGreaterThanOrEqual(1);
    const verifyUrl = new URL(extractFirstUrl(harness.emailSpy.sent[0]!.text));
    const jar = new TestCookieJar();
    const verifyRes = await harness.app.request(`${verifyUrl.pathname}${verifyUrl.search}`, {
      method: 'GET',
      headers: { origin: harness.env.WEB_PUBLIC_ORIGIN },
    });
    expect([200, 302]).toContain(verifyRes.status);
    const setCookies = jar.ingest(verifyRes);
    expect(setCookies.length).toBeGreaterThanOrEqual(1);
    expect(setCookies.some((c) => c.toLowerCase().includes('httponly'))).toBe(true);
    expect(setCookies.some((c) => c.toLowerCase().includes('samesite=lax'))).toBe(true);
    expect(setCookies.some((c) => c.startsWith('qrew.'))).toBe(true);

    // Protected route /api/v1/me succeeds and leaks zero internal secret fields
    const meRes = await harness.app.request('/api/v1/me', {
      method: 'GET',
      headers: { cookie: jar.toHeader() },
    });
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as {
      authenticated: boolean;
      user: Record<string, unknown>;
    };
    expect(meJson.authenticated).toBe(true);
    expect(meJson.user.email).toBe(email);
    expect(meJson.user.emailVerified).toBe(true);
    expect(meJson.user.password).toBeUndefined();
    expect(meJson.user.twoFactorSecret).toBeUndefined();

    // Sign-out deletes server-side session row and subsequent /api/v1/me returns 401
    const preSignOutCookieHeader = jar.toHeader();
    const signOutRes = await harness.app.request('/api/auth/sign-out', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: preSignOutCookieHeader,
      },
      body: JSON.stringify({}),
    });
    expect(signOutRes.status).toBe(200);

    const sessionsAfterLogout = await harness.container.db.select().from(authSessions);
    expect(sessionsAfterLogout).toHaveLength(0);

    const meAfterLogout = await harness.app.request('/api/v1/me', {
      method: 'GET',
      headers: { cookie: preSignOutCookieHeader },
    });
    expect(meAfterLogout.status).toBe(401);
  });

  it('prevents duplicate user creation or password overwrite on duplicate registration when requireEmailVerification is enabled', async () => {
    const originalPassword = 'FirstPassword#2026!';
    const attackerPassword = 'AttackerPassword#9999!';

    const firstSignUp = await harness.app.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        name: 'Original User',
        email: 'dup@qrew.test',
        password: originalPassword,
      }),
    });
    expect(firstSignUp.status).toBe(200);

    const [originalAccount] = await harness.container.db.select().from(authAccounts);
    const originalHash = originalAccount?.password;

    await harness.app.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        name: 'Attacker Attempt',
        email: 'dup@qrew.test',
        password: attackerPassword,
      }),
    });

    const users = await harness.container.db
      .select()
      .from(authUsers)
      .where(eq(authUsers.email, 'dup@qrew.test'));
    expect(users).toHaveLength(1);
    expect(users[0]?.name).toBe('Original User');

    const [accountAfterDup] = await harness.container.db.select().from(authAccounts);
    expect(accountAfterDup?.password).toBe(originalHash);
  });

  it('resends verification emails with anti-enumeration and rejects invalid verification tokens', async () => {
    const email = 'resend@qrew.test';
    const password = 'StrongPassword#2026!';

    // Unknown email returns 200 without sending email (anti-enumeration)
    const unknownResend = await harness.app.request('/api/auth/send-verification-email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        email: 'unknown-user@qrew.test',
        callbackURL: '/dashboard',
      }),
    });
    expect(unknownResend.status).toBe(200);
    expect(harness.emailSpy.sent).toHaveLength(0);

    // Register unverified user
    const signUpRes = await harness.app.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ name: 'Resend User', email, password }),
    });
    expect(signUpRes.status).toBe(200);
    harness.emailSpy.clear();

    // Invalid verification token does not verify the account
    const invalidVerifyRes = await harness.app.request(
      '/api/auth/verify-email?token=bad.jwt.token',
      {
        method: 'GET',
        headers: { origin: harness.env.WEB_PUBLIC_ORIGIN },
      },
    );
    expect(invalidVerifyRes.status).toBe(401);

    // Resend verification email delivers a fresh signed link
    const resendRes = await harness.app.request('/api/auth/send-verification-email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        email,
        callbackURL: '/dashboard',
      }),
    });
    expect(resendRes.status).toBe(200);
    expect(harness.emailSpy.sent).toHaveLength(1);

    const freshVerifyUrl = new URL(extractFirstUrl(harness.emailSpy.sent[0]!.text));
    const jar = new TestCookieJar();
    const verifyRes = await harness.app.request(
      `${freshVerifyUrl.pathname}${freshVerifyUrl.search}`,
      {
        method: 'GET',
        headers: { origin: harness.env.WEB_PUBLIC_ORIGIN },
      },
    );
    expect([200, 302]).toContain(verifyRes.status);
    jar.ingest(verifyRes);

    const meRes = await harness.app.request('/api/v1/me', {
      headers: { cookie: jar.toHeader() },
    });
    expect(meRes.status).toBe(200);
    expect(((await meRes.json()) as { user: { emailVerified: boolean } }).user.emailVerified).toBe(
      true,
    );

    // Unauthenticated resend for already-verified email still returns 200 without sending email
    harness.emailSpy.clear();
    const alreadyVerifiedResend = await harness.app.request('/api/auth/send-verification-email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ email, callbackURL: '/dashboard' }),
    });
    expect(alreadyVerifiedResend.status).toBe(200);
    expect(harness.emailSpy.sent).toHaveLength(0);
  });

  it('revokes all existing login sessions upon password reset, enforces single-use reset tokens, and blocks untrusted CSRF/redirect origins', async () => {
    const email = 'reset@qrew.test';
    const oldPassword = 'OldPassword#2026!';
    const newPassword = 'NewPassword#2026!';

    const { jar } = await signUpVerifiedUser(harness, {
      name: 'Reset User',
      email,
      password: oldPassword,
    });

    // Untrusted Origin CSRF check on state-changing auth endpoint must fail
    const csrfRes = await harness.app.request('/api/auth/sign-out', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil-attacker.example',
        cookie: jar.toHeader(),
      },
      body: JSON.stringify({}),
    });
    expect(csrfRes.status).toBe(403);

    // Untrusted redirectTo on password reset request is blocked
    const untrustedRedirectRes = await harness.app.request('/api/auth/request-password-reset', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        email,
        redirectTo: 'https://evil-attacker.example/reset-password',
      }),
    });
    expect(untrustedRedirectRes.status).toBe(403);

    // Unknown email password reset request does not leak existence
    const unknownResetRes = await harness.app.request('/api/auth/request-password-reset', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        email: 'nonexistent@qrew.test',
        redirectTo: `${harness.env.WEB_PUBLIC_ORIGIN}/reset-password`,
      }),
    });
    expect(unknownResetRes.status).toBe(200);

    harness.emailSpy.clear();
    const knownResetRes = await harness.app.request('/api/auth/request-password-reset', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        email,
        redirectTo: `${harness.env.WEB_PUBLIC_ORIGIN}/reset-password`,
      }),
    });
    expect(knownResetRes.status).toBe(200);
    expect(harness.emailSpy.sent).toHaveLength(1);

    const resetUrl = new URL(extractFirstUrl(harness.emailSpy.sent[0]!.text));
    // Verify callback endpoint redirects to /reset-password?token=...
    const resetCallbackRes = await harness.app.request(`${resetUrl.pathname}${resetUrl.search}`, {
      method: 'GET',
      headers: { origin: harness.env.WEB_PUBLIC_ORIGIN },
    });
    expect(resetCallbackRes.status).toBe(302);
    const redirectedLocation = resetCallbackRes.headers.get('location') ?? '';
    expect(redirectedLocation).toContain('/reset-password');
    const tokenFromRedirect = new URL(redirectedLocation).searchParams.get('token') ?? '';
    expect(tokenFromRedirect.length).toBeGreaterThan(5);

    // Invalid reset token callback redirects with ?error=INVALID_TOKEN
    const badCallbackRes = await harness.app.request(
      `/api/auth/reset-password/nonexistent-token?callbackURL=${encodeURIComponent('/reset-password')}`,
      { method: 'GET', headers: { origin: harness.env.WEB_PUBLIC_ORIGIN } },
    );
    expect(badCallbackRes.status).toBe(302);
    expect(badCallbackRes.headers.get('location')).toContain('error=INVALID_TOKEN');

    // Too-short new password is rejected cleanly
    const shortPwdRes = await harness.app.request('/api/auth/reset-password', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        token: tokenFromRedirect,
        newPassword: 'short',
      }),
    });
    expect(shortPwdRes.status).toBe(400);

    const completeResetRes = await harness.app.request('/api/auth/reset-password', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        token: tokenFromRedirect,
        newPassword,
      }),
    });
    expect(completeResetRes.status).toBe(200);

    // Consumed reset token cannot be reused
    const reuseTokenRes = await harness.app.request('/api/auth/reset-password', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        token: tokenFromRedirect,
        newPassword: 'AnotherPassword#2026!',
      }),
    });
    expect(reuseTokenRes.status).toBe(400);

    // Old session must now be revoked in DB and rejected with 401
    const meWithOldSession = await harness.app.request('/api/v1/me', {
      method: 'GET',
      headers: { cookie: jar.toHeader() },
    });
    expect(meWithOldSession.status).toBe(401);

    // Signing in with new password succeeds
    const newLoginRes = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ email, password: newPassword }),
    });
    expect(newLoginRes.status).toBe(200);
  });

  it('supports full customer 2FA/MFA lifecycle: enable, TOTP challenge, backup-code regeneration, single-use backup login, lockout, and disable', async () => {
    const email = 'mfa.customer@qrew.test';
    const password = 'MfaCustomer#2026!';

    // Unauthenticated 2FA enable returns 401
    const unauthEnable = await harness.app.request('/api/auth/two-factor/enable', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ password }),
    });
    expect(unauthEnable.status).toBe(401);

    const { jar } = await signUpVerifiedUser(harness, {
      name: 'Customer MFA',
      email,
      password,
    });

    // Wrong password rejected
    const wrongPwdEnable = await harness.app.request('/api/auth/two-factor/enable', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: jar.toHeader(),
      },
      body: JSON.stringify({ password: 'WrongPassword#999!' }),
    });
    expect(wrongPwdEnable.status).toBe(400);

    // Enable 2FA and verify TOTP
    const enableRes = await harness.app.request('/api/auth/two-factor/enable', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: jar.toHeader(),
      },
      body: JSON.stringify({ password }),
    });
    expect(enableRes.status).toBe(200);
    const enableJson = (await enableRes.json()) as {
      totpURI: string;
      backupCodes: string[];
    };
    expect(enableJson.totpURI).toContain('otpauth://totp/');
    expect(enableJson.backupCodes.length).toBeGreaterThanOrEqual(8);

    const verifyRes = await harness.app.request('/api/auth/two-factor/verify-totp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: jar.toHeader(),
      },
      body: JSON.stringify({ code: generateTotpCodeFromUri(enableJson.totpURI) }),
    });
    expect(verifyRes.status).toBe(200);
    jar.ingest(verifyRes);

    // /api/v1/me reports mfaEnabled: true with zero secret/backupCode leaks
    const meWithMfa = await harness.app.request('/api/v1/me', {
      headers: { cookie: jar.toHeader() },
    });
    expect(meWithMfa.status).toBe(200);
    const meJson = (await meWithMfa.json()) as { user: Record<string, unknown> };
    expect(meJson.user.mfaEnabled).toBe(true);
    expect(meJson.user.twoFactorSecret).toBeUndefined();
    expect(meJson.user.backupCodes).toBeUndefined();

    // Regenerate backup codes (invalidates initial backup codes)
    const regenRes = await harness.app.request('/api/auth/two-factor/generate-backup-codes', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: jar.toHeader(),
      },
      body: JSON.stringify({ password }),
    });
    expect(regenRes.status).toBe(200);
    const regenJson = (await regenRes.json()) as { backupCodes: string[] };
    expect(regenJson.backupCodes.length).toBeGreaterThanOrEqual(8);
    expect(regenJson.backupCodes[0]).not.toBe(enableJson.backupCodes[0]);

    // Sign out and sign back in: must trigger twoFactorRedirect without establishing session
    const loginJar = new TestCookieJar();
    const challengeSignIn = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ email, password }),
    });
    expect(challengeSignIn.status).toBe(200);
    expect(await challengeSignIn.json()).toMatchObject({ twoFactorRedirect: true });
    loginJar.ingest(challengeSignIn);

    const meBefore2fa = await harness.app.request('/api/v1/me', {
      headers: { cookie: loginJar.toHeader() },
    });
    expect(meBefore2fa.status).toBe(401);

    // Old invalidated backup code fails
    const oldBackupFail = await harness.app.request('/api/auth/two-factor/verify-backup-code', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: loginJar.toHeader(),
      },
      body: JSON.stringify({ code: enableJson.backupCodes[0] }),
    });
    expect(oldBackupFail.status).toBe(401);

    // Fresh backup code succeeds ONCE and establishes session
    const validBackupRes = await harness.app.request('/api/auth/two-factor/verify-backup-code', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: loginJar.toHeader(),
      },
      body: JSON.stringify({ code: regenJson.backupCodes[0] }),
    });
    expect(validBackupRes.status).toBe(200);
    loginJar.ingest(validBackupRes);

    const meAfterBackup = await harness.app.request('/api/v1/me', {
      headers: { cookie: loginJar.toHeader() },
    });
    expect(meAfterBackup.status).toBe(200);

    // Reusing the same consumed backup code on a fresh login challenge fails
    const secondLoginJar = new TestCookieJar();
    const secondChallenge = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ email, password }),
    });
    secondLoginJar.ingest(secondChallenge);

    const reusedBackupFail = await harness.app.request('/api/auth/two-factor/verify-backup-code', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: secondLoginJar.toHeader(),
      },
      body: JSON.stringify({ code: regenJson.backupCodes[0] }),
    });
    expect(reusedBackupFail.status).toBe(401);

    // Valid TOTP completes the second login challenge
    const totpSignInRes = await harness.app.request('/api/auth/two-factor/verify-totp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: secondLoginJar.toHeader(),
      },
      body: JSON.stringify({ code: generateTotpCodeFromUri(enableJson.totpURI) }),
    });
    expect(totpSignInRes.status).toBe(200);
    secondLoginJar.ingest(totpSignInRes);

    // Disable 2FA removes DB row and updates /api/v1/me
    const disableRes = await harness.app.request('/api/auth/two-factor/disable', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: secondLoginJar.toHeader(),
      },
      body: JSON.stringify({ password }),
    });
    expect(disableRes.status).toBe(200);
    secondLoginJar.ingest(disableRes);

    const twoFactorRows = await harness.container.db.select().from(authTwoFactors);
    expect(twoFactorRows).toHaveLength(0);

    const meAfterDisable = await harness.app.request('/api/v1/me', {
      headers: { cookie: secondLoginJar.toHeader() },
    });
    expect(meAfterDisable.status).toBe(200);
    expect(
      ((await meAfterDisable.json()) as { user: { mfaEnabled: boolean } }).user.mfaEnabled,
    ).toBe(false);

    // Subsequent sign-in completes directly without twoFactorRedirect
    const directSignIn = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ email, password }),
    });
    expect(directSignIn.status).toBe(200);
    const directBody = (await directSignIn.json()) as {
      twoFactorRedirect?: boolean;
      token?: string;
    };
    expect(directBody.twoFactorRedirect).toBeUndefined();
    expect(directBody.token).toBeTruthy();
  });

  it('locks 2FA challenges after repeated invalid TOTP codes and allows passwordless OAuth users to manage 2FA', async () => {
    // 1. Account-level 2FA lockout across repeated failures
    const email = 'lockout@qrew.test';
    const password = 'LockoutPassword#2026!';
    const { jar } = await signUpVerifiedUser(harness, {
      name: 'Lockout User',
      email,
      password,
    });

    const enableRes = await harness.app.request('/api/auth/two-factor/enable', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: jar.toHeader(),
      },
      body: JSON.stringify({ password }),
    });
    const { totpURI } = (await enableRes.json()) as { totpURI: string };
    await harness.app.request('/api/auth/two-factor/verify-totp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: jar.toHeader(),
      },
      body: JSON.stringify({ code: generateTotpCodeFromUri(totpURI) }),
    });

    // Challenge 1: 5 failed attempts -> 6th attempt invalidates challenge (400 TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE)
    const c1Jar = new TestCookieJar();
    const signIn1 = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ email, password }),
    });
    c1Jar.ingest(signIn1);

    for (let attempt = 0; attempt < 5; attempt++) {
      const failRes = await harness.app.request('/api/auth/two-factor/verify-totp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: c1Jar.toHeader(),
        },
        body: JSON.stringify({ code: '000000' }),
      });
      expect(failRes.status).toBe(401);
    }

    const exhaustedRes = await harness.app.request('/api/auth/two-factor/verify-totp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: c1Jar.toHeader(),
      },
      body: JSON.stringify({ code: '000000' }),
    });
    expect(exhaustedRes.status).toBe(400);

    // Challenge 2: 5 more failed attempts reach accountLockout (10 failures)
    const c2Jar = new TestCookieJar();
    const signIn2 = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ email, password }),
    });
    c2Jar.ingest(signIn2);

    for (let attempt = 0; attempt < 5; attempt++) {
      const failRes = await harness.app.request('/api/auth/two-factor/verify-totp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: harness.env.WEB_PUBLIC_ORIGIN,
          cookie: c2Jar.toHeader(),
        },
        body: JSON.stringify({ code: '000000' }),
      });
      expect(failRes.status).toBe(401);
    }

    // 3rd sign-in challenge is now locked at account level (429 ACCOUNT_TEMPORARILY_LOCKED)
    const lockedJar = new TestCookieJar();
    const thirdSignIn = await harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ email, password }),
    });
    lockedJar.ingest(thirdSignIn);

    const lockedAttempt = await harness.app.request('/api/auth/two-factor/verify-totp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: lockedJar.toHeader(),
      },
      body: JSON.stringify({ code: generateTotpCodeFromUri(totpURI) }),
    });
    expect(lockedAttempt.status).toBe(429);

    // 2. Passwordless Google-only user can enable, verify, and disable 2FA without a credential password
    const oauthUserId = generateId();
    const oauthSessionToken = `oauth-session-${generateId()}`;
    await harness.container.db.insert(authUsers).values({
      id: oauthUserId,
      name: 'Google Only User',
      email: 'google-only@qrew.test',
      emailVerified: true,
    });
    await harness.container.db.insert(authAccounts).values({
      id: generateId(),
      accountId: `google-sub-${oauthUserId}`,
      providerId: 'google',
      userId: oauthUserId,
    });
    await harness.container.db.insert(authSessions).values({
      id: generateId(),
      userId: oauthUserId,
      token: oauthSessionToken,
      expiresAt: new Date(Date.now() + 3_600_000),
    });

    const ctx = await harness.container.auth.$context;
    const signature = createHmac('sha256', ctx.secret).update(oauthSessionToken).digest('base64');
    const signedToken = encodeURIComponent(`${oauthSessionToken}.${signature}`);
    const oauthCookieHeader = `qrew.session_token=${signedToken}`;

    const enablePasswordless = await harness.app.request('/api/auth/two-factor/enable', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: oauthCookieHeader,
      },
      body: JSON.stringify({}),
    });
    expect(enablePasswordless.status).toBe(200);
    const { totpURI: oauthTotpUri } = (await enablePasswordless.json()) as { totpURI: string };

    const verifyPasswordless = await harness.app.request('/api/auth/two-factor/verify-totp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: oauthCookieHeader,
      },
      body: JSON.stringify({ code: generateTotpCodeFromUri(oauthTotpUri) }),
    });
    expect(verifyPasswordless.status).toBe(200);
    const oauthJar = new TestCookieJar();
    oauthJar.ingest(verifyPasswordless);

    const disablePasswordless = await harness.app.request('/api/auth/two-factor/disable', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: oauthJar.toHeader(),
      },
      body: JSON.stringify({}),
    });
    expect(disablePasswordless.status).toBe(200);
  });

  it('initiates Google OAuth sign-in, blocks untrusted OAuth redirects, and enforces account linking/unlinking guards', async () => {
    const res = await harness.app.request('/api/auth/sign-in/social', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        provider: 'google',
        callbackURL: '/dashboard',
        errorCallbackURL: '/login',
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url?: string; redirect?: boolean };
    expect(body.url).toContain('accounts.google.com');
    expect(body.url).toContain(
      encodeURIComponent(`${harness.env.WEB_PUBLIC_ORIGIN}/api/auth/callback/google`),
    );

    // Untrusted callbackURL / errorCallbackURL on social sign-in must be rejected
    const untrustedSocial = await harness.app.request('/api/auth/sign-in/social', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({
        provider: 'google',
        callbackURL: 'https://evil-attacker.example/steal',
      }),
    });
    expect(untrustedSocial.status).toBe(403);

    // Unauthenticated list-accounts and link-social return 401
    const unauthList = await harness.app.request('/api/auth/list-accounts', { method: 'GET' });
    expect(unauthList.status).toBe(401);

    const unauthLink = await harness.app.request('/api/auth/link-social', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ provider: 'google', callbackURL: '/settings/security' }),
    });
    expect(unauthLink.status).toBe(401);

    // Authenticated user can list accounts (sanitized) and initiate Google account linking
    const { jar, userId } = await signUpVerifiedUser(harness, {
      name: 'OAuth Linker',
      email: 'oauth.linker@qrew.test',
      password: 'OAuthPassword#2026!',
    });

    const listRes = await harness.app.request('/api/auth/list-accounts', {
      method: 'GET',
      headers: { cookie: jar.toHeader() },
    });
    expect(listRes.status).toBe(200);
    const accounts = (await listRes.json()) as Array<Record<string, unknown>>;
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.providerId).toBe('credential');
    expect(accounts[0]?.password).toBeUndefined();
    expect(accounts[0]?.accessToken).toBeUndefined();
    expect(accounts[0]?.refreshToken).toBeUndefined();

    const linkRes = await harness.app.request('/api/auth/link-social', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: jar.toHeader(),
      },
      body: JSON.stringify({
        provider: 'google',
        callbackURL: '/settings/security?linked=google',
        errorCallbackURL: '/settings/security',
      }),
    });
    expect(linkRes.status).toBe(200);
    const linkJson = (await linkRes.json()) as { url?: string };
    expect(linkJson.url).toContain('accounts.google.com');
    expect(linkJson.url).toContain(
      encodeURIComponent(`${harness.env.WEB_PUBLIC_ORIGIN}/api/auth/callback/google`),
    );

    // Cannot unlink last remaining authentication method
    const unlinkLastRes = await harness.app.request('/api/auth/unlink-account', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: jar.toHeader(),
      },
      body: JSON.stringify({ accountId: accounts[0]?.id }),
    });
    expect(unlinkLastRes.status).toBe(400);

    // Once a linked Google account row exists, unlinking Google succeeds cleanly
    const googleRowId = generateId();
    await harness.container.db.insert(authAccounts).values({
      id: googleRowId,
      accountId: `google-${userId}`,
      providerId: 'google',
      userId,
    });

    const unlinkGoogleRes = await harness.app.request('/api/auth/unlink-account', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        cookie: jar.toHeader(),
      },
      body: JSON.stringify({ accountId: googleRowId }),
    });
    expect(unlinkGoogleRes.status).toBe(200);

    const accountsAfterUnlink = await harness.app.request('/api/auth/list-accounts', {
      method: 'GET',
      headers: { cookie: jar.toHeader() },
    });
    expect(((await accountsAfterUnlink.json()) as unknown[]).length).toBe(1);
  });

  it('counts rate limits per client IP behind a trusted proxy', async () => {
    const secret = 'test-proxy-shared-secret';
    process.env.TRUSTED_PROXY_HOPS = '2';
    process.env.PROXY_SHARED_SECRET = secret;
    let proxied: TestHarness | undefined;
    let server: ReturnType<typeof serve> | undefined;
    try {
      proxied = await createTestHarness({ enableRateLimit: true, realPasswordHasher: true });
      await proxied.resetDatabase();
      const { app, env } = proxied;
      // Over a real socket: the route rebuilds the Node server's request before Better Auth.
      const origin = await new Promise<string>((resolve) => {
        server = serve({ fetch: app.fetch, port: 0 }, (info) =>
          resolve(`http://127.0.0.1:${info.port}`),
        );
      });
      const signIn = (forwardedFor: string, proxySecret: string = secret) =>
        fetch(`${origin}/api/auth/sign-in/email`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: env.WEB_PUBLIC_ORIGIN,
            'x-forwarded-for': forwardedFor,
            'x-qrew-proxy-secret': proxySecret,
          },
          body: JSON.stringify({ email: 'nobody@qrew.test', password: 'wrong-password-123' }),
        }).then((res) => res.status);

      // Happy: each client has its own bucket.
      for (let i = 0; i < 10; i++) {
        expect(await signIn('203.0.113.20, 10.0.0.1')).toBe(401);
      }
      expect(await signIn('203.0.113.20, 10.0.0.1')).toBe(429);
      expect(await signIn('203.0.113.21, 10.0.0.1')).toBe(401);

      // Error: a spoofed leading entry does not give a fresh bucket.
      expect(await signIn('198.51.100.1, 203.0.113.20, 10.0.0.1')).toBe(429);

      // Error: without the secret, every caller shares one bucket.
      for (let i = 0; i < 10; i++) {
        expect(await signIn(`198.51.100.${i}, 10.0.0.1`, 'wrong')).toBe(401);
      }
      expect(await signIn('198.51.100.99, 10.0.0.1', 'wrong')).toBe(429);
    } finally {
      delete process.env.TRUSTED_PROXY_HOPS;
      delete process.env.PROXY_SHARED_SECRET;
      server?.close();
      await proxied?.close();
    }
  });

  it('enforces database-backed rate limits and Fetch Metadata / API CSRF origin checks', async () => {
    const rateLimitedHarness = await createTestHarness({
      enableRateLimit: true,
      realPasswordHasher: true,
    });
    try {
      await rateLimitedHarness.resetDatabase();

      // 1. /api/auth/send-verification-email allows 3 requests per 60s, 4th returns 429
      for (let i = 0; i < 3; i++) {
        const res = await rateLimitedHarness.app.request('/api/auth/send-verification-email', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: rateLimitedHarness.env.WEB_PUBLIC_ORIGIN,
            'x-forwarded-for': '203.0.113.10',
          },
          body: JSON.stringify({ email: 'ratelimit@qrew.test' }),
        });
        expect(res.status).toBe(200);
      }

      const rateLimitedVerifyRes = await rateLimitedHarness.app.request(
        '/api/auth/send-verification-email',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: rateLimitedHarness.env.WEB_PUBLIC_ORIGIN,
            'x-forwarded-for': '203.0.113.10',
          },
          body: JSON.stringify({ email: 'ratelimit@qrew.test' }),
        },
      );
      expect(rateLimitedVerifyRes.status).toBe(429);
      expect(rateLimitedVerifyRes.headers.get('x-retry-after')).toBeTruthy();

      const rateRows = await rateLimitedHarness.container.db.select().from(authRateLimits);
      expect(rateRows.some((r) => r.key.includes('/send-verification-email'))).toBe(true);

      // 2. /api/auth/request-password-reset allows 3 requests per 60s, 4th returns 429
      for (let i = 0; i < 3; i++) {
        const res = await rateLimitedHarness.app.request('/api/auth/request-password-reset', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: rateLimitedHarness.env.WEB_PUBLIC_ORIGIN,
            'x-forwarded-for': '203.0.113.11',
          },
          body: JSON.stringify({ email: 'ratelimit@qrew.test', redirectTo: '/reset-password' }),
        });
        expect(res.status).toBe(200);
      }

      const rateLimitedResetReq = await rateLimitedHarness.app.request(
        '/api/auth/request-password-reset',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: rateLimitedHarness.env.WEB_PUBLIC_ORIGIN,
            'x-forwarded-for': '203.0.113.11',
          },
          body: JSON.stringify({ email: 'ratelimit@qrew.test', redirectTo: '/reset-password' }),
        },
      );
      expect(rateLimitedResetReq.status).toBe(429);

      // 3. /api/auth/reset-password allows 5 attempts per 60s, 6th returns 429
      for (let i = 0; i < 5; i++) {
        const res = await rateLimitedHarness.app.request('/api/auth/reset-password', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: rateLimitedHarness.env.WEB_PUBLIC_ORIGIN,
            'x-forwarded-for': '203.0.113.12',
          },
          body: JSON.stringify({ token: 'bad-token', newPassword: 'ValidPassword#2026!' }),
        });
        expect(res.status).toBe(400);
      }

      const rateLimitedResetComplete = await rateLimitedHarness.app.request(
        '/api/auth/reset-password',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: rateLimitedHarness.env.WEB_PUBLIC_ORIGIN,
            'x-forwarded-for': '203.0.113.12',
          },
          body: JSON.stringify({ token: 'bad-token', newPassword: 'ValidPassword#2026!' }),
        },
      );
      expect(rateLimitedResetComplete.status).toBe(429);

      // 4. Cross-site Fetch Metadata navigation login is blocked with 403
      const crossSiteLogin = await rateLimitedHarness.app.request('/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
        },
        body: JSON.stringify({ email: 'a@b.com', password: 'Password#2026!' }),
      });
      expect(crossSiteLogin.status).toBe(403);

      // 5. Mutating /api/v1/* endpoint blocks cookie requests with missing or untrusted Origin
      const { jar } = await signUpVerifiedUser(rateLimitedHarness, {
        name: 'CSRF Guard User',
        email: 'csrf.v1@qrew.test',
        password: 'CsrfPassword#2026!',
      });

      const missingOriginV1 = await rateLimitedHarness.app.request('/api/v1/tenants', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: jar.toHeader(),
        },
        body: JSON.stringify({ name: 'Should Block', slug: 'should-block' }),
      });
      expect(missingOriginV1.status).toBe(403);
      expect(await missingOriginV1.json()).toMatchObject({
        error: { code: 'INVALID_ORIGIN' },
      });

      const evilOriginV1 = await rateLimitedHarness.app.request('/api/v1/tenants', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil-attacker.example',
          cookie: jar.toHeader(),
        },
        body: JSON.stringify({ name: 'Should Block', slug: 'should-block-2' }),
      });
      expect(evilOriginV1.status).toBe(403);
    } finally {
      await rateLimitedHarness.close();
    }
  });
});
