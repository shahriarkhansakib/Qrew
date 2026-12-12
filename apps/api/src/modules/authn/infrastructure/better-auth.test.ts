import { describe, expect, it } from 'vitest';
import type { AppEnv } from '../../../shared/env.js';
import { createBetterAuth } from './better-auth.js';

function providers(google: Pick<AppEnv, 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET'>) {
  const env = {
    NODE_ENV: 'test',
    BETTER_AUTH_URL: 'http://localhost:3000/api/auth',
    BETTER_AUTH_SECRET: 'x'.repeat(32),
    WEB_PUBLIC_ORIGIN: 'http://localhost:3000',
    API_INTERNAL_URL: 'http://localhost:8787',
    ...google,
  } as AppEnv;
  // Building the instance runs no query and sends no mail.
  const auth = createBetterAuth({
    db: {} as never,
    env,
    emailPort: {} as never,
    logger: {} as never,
  });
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
