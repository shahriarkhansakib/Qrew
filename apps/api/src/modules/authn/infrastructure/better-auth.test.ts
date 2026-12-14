import { describe, expect, it } from 'vitest';
import type { AppEnv } from '../../../shared/env.js';
import { createBetterAuth } from './better-auth.js';

function build(values: Partial<AppEnv>) {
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
    emailPort: {} as never,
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
