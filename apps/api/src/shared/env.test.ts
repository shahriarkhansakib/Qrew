import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnv } from './env.js';

const BASE = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
  BETTER_AUTH_URL: 'https://shop.example.com/api/auth',
  WEB_PUBLIC_ORIGIN: 'https://shop.example.com',
  API_INTERNAL_URL: 'https://api.example.com',
  GOOGLE_CLIENT_ID: 'id',
  GOOGLE_CLIENT_SECRET: 'secret',
};

// Stubbing with '' also keeps a developer's `.env` from filling the value in.
function load(values: Record<string, string>) {
  const all = { ...BASE, SMTP_USER: '', SMTP_PASSWORD: '', ...values };
  for (const [key, value] of Object.entries(all)) vi.stubEnv(key, value);
  return loadEnv();
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('loadEnv mail settings', () => {
  describe('happy', () => {
    it('accepts production with an SMTP login', () => {
      const env = load({ NODE_ENV: 'production', SMTP_USER: 'mailer', SMTP_PASSWORD: 'pw' });
      expect(env.SMTP_USER).toBe('mailer');
    });
  });

  describe('edge', () => {
    it('treats empty values as unset outside production', () => {
      const env = load({ NODE_ENV: 'development' });
      expect(env.SMTP_USER).toBeUndefined();
      expect(env.SMTP_PASSWORD).toBeUndefined();
    });
  });

  describe('error', () => {
    it('refuses production without an SMTP login', () => {
      expect(() => load({ NODE_ENV: 'production' })).toThrow(/SMTP_USER is required/);
    });

    it('refuses a user without a password', () => {
      expect(() => load({ NODE_ENV: 'development', SMTP_USER: 'mailer' })).toThrow(
        /SMTP_PASSWORD is required/,
      );
    });
  });
});
