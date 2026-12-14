import { describe, expect, it } from 'vitest';
import { InMemoryEmailSpy } from '../../../shared/email-port.js';
import type { AppEnv } from '../../../shared/env.js';
import { createBetterAuth, withResetPasswordEmailFormatter } from './better-auth.js';

function build(values: Partial<AppEnv>, emailSpy?: InMemoryEmailSpy) {
  const env = {
    NODE_ENV: 'test',
    BETTER_AUTH_URL: 'http://localhost:3000/api/auth',
    BETTER_AUTH_SECRET: 'x'.repeat(32),
    WEB_PUBLIC_ORIGIN: 'http://localhost:3000',
    API_INTERNAL_URL: 'http://localhost:8787',
    ...values,
  } as AppEnv;
  // Building the instance runs no query and sends no mail.
  return createBetterAuth({
    db: {} as never,
    env,
    emailPort: emailSpy ?? ({} as never),
    logger: {} as never,
  });
}

function providers(google: Pick<AppEnv, 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET'>) {
  const auth = build(google);
  return Object.keys(auth.options.socialProviders ?? {});
}

describe('createBetterAuth Google provider', () => {
  describe('happy', () => {
    it('registers Google when both values are set', () => {
      expect(providers({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' })).toEqual([
        'google',
      ]);
    });
  });

  describe('edge', () => {
    it.each([
      [undefined, undefined],
      ['id', undefined],
      [undefined, 'secret'],
    ])('registers nothing for id %s and secret %s', (id, secret) => {
      expect(providers({ GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret })).toEqual([]);
    });
  });
});

describe('createBetterAuth public sign-up', () => {
  const disabled = (PUBLIC_SIGN_UP_ENABLED: boolean) => {
    const { options } = build({
      PUBLIC_SIGN_UP_ENABLED,
      GOOGLE_CLIENT_ID: 'id',
      GOOGLE_CLIENT_SECRET: 'secret',
    });
    const google = options.socialProviders?.google as { disableSignUp?: boolean } | undefined;
    return [options.emailAndPassword?.disableSignUp, google?.disableSignUp];
  };

  describe('happy', () => {
    it('allows email and Google sign-up when on', () => {
      expect(disabled(true)).toEqual([false, false]);
    });
  });

  describe('error', () => {
    it('closes both email and Google sign-up when off', () => {
      expect(disabled(false)).toEqual([true, true]);
    });
  });
});

describe('createBetterAuth reset password email', () => {
  function setup() {
    const emailSpy = new InMemoryEmailSpy();
    const auth = build({}, emailSpy);
    const send = auth.options.emailAndPassword?.sendResetPassword;
    if (!send) throw new Error('sendResetPassword is not configured');
    return {
      emailSpy,
      trigger: (email: string, url: string) =>
        send({ user: { email } as never, url, token: 'tok' }),
    };
  }

  describe('happy', () => {
    it('uses the default reset template outside a scope and reverts after it finishes', async () => {
      const { emailSpy, trigger } = setup();

      await trigger('a@example.test', 'http://localhost:3000/reset/1');
      await withResetPasswordEmailFormatter(
        ({ url }) => ({
          subject: 'Set up your Qrew account',
          text: `Setup: ${url}`,
          html: `<p>${url}</p>`,
        }),
        async () => {
          await trigger('b@example.test', 'http://localhost:3000/reset/2');
        },
      );
      await trigger('c@example.test', 'http://localhost:3000/reset/3');

      expect(emailSpy.sent.map((m) => m.subject)).toEqual([
        'Reset your Qrew password',
        'Set up your Qrew account',
        'Reset your Qrew password',
      ]);
    });
  });

  describe('edge', () => {
    it('keeps concurrent scoped and unscoped calls isolated', async () => {
      const { emailSpy, trigger } = setup();

      await Promise.all([
        withResetPasswordEmailFormatter(
          ({ url }) => ({
            subject: 'Set up your Qrew account',
            text: `Setup: ${url}`,
            html: `<p>${url}</p>`,
          }),
          async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            await trigger('scoped@example.test', 'http://localhost:3000/reset/1');
          },
        ),
        trigger('plain@example.test', 'http://localhost:3000/reset/2'),
      ]);

      expect(emailSpy.sent.find((m) => m.to === 'scoped@example.test')?.subject).toBe(
        'Set up your Qrew account',
      );
      expect(emailSpy.sent.find((m) => m.to === 'plain@example.test')?.subject).toBe(
        'Reset your Qrew password',
      );
    });
  });

  describe('error', () => {
    it('does not leak the formatter when the scoped callback rejects', async () => {
      const { emailSpy, trigger } = setup();

      await expect(
        withResetPasswordEmailFormatter(
          ({ url }) => ({
            subject: 'Set up your Qrew account',
            text: `Setup: ${url}`,
            html: `<p>${url}</p>`,
          }),
          async () => {
            throw new Error('boom');
          },
        ),
      ).rejects.toThrow('boom');

      await trigger('after@example.test', 'http://localhost:3000/reset/3');
      expect(emailSpy.sent).toHaveLength(1);
      expect(emailSpy.sent[0]?.subject).toBe('Reset your Qrew password');
    });
  });
});
