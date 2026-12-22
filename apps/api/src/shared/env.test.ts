import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnv, loadEnvFiles } from './env.js';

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
  const all = {
    ...BASE,
    SMTP_USER: '',
    SMTP_PASSWORD: '',
    EMAIL_TRANSPORT: '',
    BREVO_API_KEY: '',
    PUBLIC_SIGN_UP_ENABLED: '',
    SELF_SERVICE_TENANTS_ENABLED: '',
    ...values,
  };
  for (const [key, value] of Object.entries(all)) vi.stubEnv(key, value);
  return loadEnv();
}

const MAIL = {
  SMTP_HOST: 'smtp.example.com',
  SMTP_FROM: 'no-reply@example.com',
  SMTP_USER: 'mailer',
  SMTP_PASSWORD: 'pw',
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('loadEnv mail settings', () => {
  describe('happy', () => {
    it('accepts production with a complete mail setup', () => {
      const env = load({ NODE_ENV: 'production', ...MAIL });
      expect(env.SMTP_HOST).toBe('smtp.example.com');
    });
  });

  describe('edge', () => {
    it('treats empty values as unset outside production', () => {
      const env = load({ NODE_ENV: 'development' });
      expect(env.SMTP_USER).toBeUndefined();
      expect(env.SMTP_PASSWORD).toBeUndefined();
    });

    it('starts without Google credentials', () => {
      const env = load({ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' });
      expect(env.GOOGLE_CLIENT_ID).toBeUndefined();
      expect(env.GOOGLE_CLIENT_SECRET).toBeUndefined();
    });
  });

  describe('error', () => {
    it('refuses production without an SMTP login', () => {
      expect(() => load({ NODE_ENV: 'production' })).toThrow(/SMTP_USER is required/);
    });

    // `undefined` removes the variable; a developer's `.env` could refill it, so load it first.
    it.each(['SMTP_HOST', 'SMTP_FROM'])('refuses production without %s', (key) => {
      loadEnvFiles();
      vi.stubEnv(key, undefined);
      const { [key]: _omitted, ...rest } = MAIL as Record<string, string>;
      expect(() => load({ NODE_ENV: 'production', ...rest })).toThrow(
        new RegExp(`${key} is required`),
      );
    });

    it.each([
      ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
      ['GOOGLE_CLIENT_SECRET', 'GOOGLE_CLIENT_ID'],
    ])('refuses %s without %s', (set, missing) => {
      expect(() => load({ [set]: 'value', [missing]: '' })).toThrow(
        new RegExp(`${missing} is required`),
      );
    });

    it('refuses a user without a password', () => {
      expect(() => load({ NODE_ENV: 'development', SMTP_USER: 'mailer' })).toThrow(
        /SMTP_PASSWORD is required/,
      );
    });
  });
});

describe('loadEnv email transport', () => {
  describe('happy', () => {
    it('accepts production on Brevo without SMTP credentials', () => {
      const env = load({
        NODE_ENV: 'production',
        EMAIL_TRANSPORT: 'brevo',
        BREVO_API_KEY: 'xkeysib-test',
        SMTP_FROM: 'qrew.app.noreply@gmail.com',
      });
      expect(env.EMAIL_TRANSPORT).toBe('brevo');
      expect(env.EMAIL_FROM_NAME).toBe('Qrew');
    });
  });

  describe('edge', () => {
    it('defaults to SMTP when EMAIL_TRANSPORT is empty', () => {
      expect(load({}).EMAIL_TRANSPORT).toBe('smtp');
    });
  });

  describe('error', () => {
    it('refuses Brevo without an API key or sender', () => {
      expect(() => load({ EMAIL_TRANSPORT: 'brevo' })).toThrow(/BREVO_API_KEY/);
      // Stub SMTP_FROM empty: CI and developer shells may already set it.
      expect(() => load({ EMAIL_TRANSPORT: 'brevo', BREVO_API_KEY: 'k', SMTP_FROM: '' })).toThrow(
        /SMTP_FROM/,
      );
    });

    it('refuses an unknown transport', () => {
      expect(() => load({ EMAIL_TRANSPORT: 'sendmail' })).toThrow(/EMAIL_TRANSPORT/);
    });
  });
});

describe('loadEnv provisioning flags', () => {
  const flags = (values: Record<string, string>) => {
    const env = load({ ...MAIL, ...values });
    return [env.PUBLIC_SIGN_UP_ENABLED, env.SELF_SERVICE_TENANTS_ENABLED];
  };

  describe('happy', () => {
    it('turns both off in production by default', () => {
      expect(flags({ NODE_ENV: 'production' })).toEqual([false, false]);
    });

    it.each(['development', 'test'])('turns both on in %s by default', (NODE_ENV) => {
      expect(flags({ NODE_ENV })).toEqual([true, true]);
    });
  });

  describe('edge', () => {
    it('lets an explicit value override the default', () => {
      expect(
        flags({
          NODE_ENV: 'production',
          PUBLIC_SIGN_UP_ENABLED: 'true',
          SELF_SERVICE_TENANTS_ENABLED: 'true',
        }),
      ).toEqual([true, true]);
      expect(
        flags({
          NODE_ENV: 'development',
          PUBLIC_SIGN_UP_ENABLED: 'false',
          SELF_SERVICE_TENANTS_ENABLED: 'false',
        }),
      ).toEqual([false, false]);
    });
  });

  describe('error', () => {
    it.each(['PUBLIC_SIGN_UP_ENABLED', 'SELF_SERVICE_TENANTS_ENABLED'])(
      'refuses a %s value other than true or false',
      (key) => {
        expect(() => load({ [key]: 'no' })).toThrow(new RegExp(key));
      },
    );
  });
});

describe('loadEnv image storage', () => {
  const unset = {
    R2_ACCOUNT_ID: '',
    R2_ACCESS_KEY_ID: '',
    R2_SECRET_ACCESS_KEY: '',
    R2_BUCKET: '',
    R2_PUBLIC_BASE_URL: '',
    R2_PRIVATE_BUCKET: '',
  };
  const complete = {
    R2_ACCOUNT_ID: 'account',
    R2_ACCESS_KEY_ID: 'key-id',
    R2_SECRET_ACCESS_KEY: 'secret',
    R2_BUCKET: 'bucket',
    R2_PUBLIC_BASE_URL: 'https://img.example.com',
  };

  describe('happy', () => {
    it('accepts a complete R2 setup', () => {
      expect(load(complete).R2_BUCKET).toBe('bucket');
    });
  });

  describe('edge', () => {
    it('starts without R2', () => {
      expect(load(unset).R2_BUCKET).toBeUndefined();
    });
  });

  describe('error', () => {
    it.each(Object.keys(complete))('refuses a setup missing %s', (key) => {
      expect(() => load({ ...complete, [key]: '' })).toThrow(new RegExp(`${key} is required`));
    });

    it('refuses a private bucket without credentials', () => {
      expect(() => load({ ...unset, R2_PRIVATE_BUCKET: 'receipts' })).toThrow(
        /R2_ACCESS_KEY_ID is required/,
      );
    });

    it('refuses the public image bucket as the private one', () => {
      expect(() => load({ ...complete, R2_PRIVATE_BUCKET: 'bucket' })).toThrow(/must differ/);
    });
  });
});

describe('loadEnv error tracking', () => {
  describe('happy', () => {
    it('accepts a valid SENTRY_DSN', () => {
      const dsn = 'https://publicKey123@o123456.ingest.sentry.io/789012';
      expect(load({ SENTRY_DSN: dsn }).SENTRY_DSN).toBe(dsn);
    });
  });

  describe('edge', () => {
    it('treats missing or empty SENTRY_DSN as unset', () => {
      expect(load({}).SENTRY_DSN).toBeUndefined();
      expect(load({ SENTRY_DSN: '' }).SENTRY_DSN).toBeUndefined();
    });
  });

  describe('error', () => {
    it.each([
      'not-a-url',
      'https://o123456.ingest.sentry.io/789012',
      'https://publicKey123@o123456.ingest.sentry.io/not-numeric',
    ])('rejects malformed SENTRY_DSN: %s', (bad) => {
      expect(() => load({ SENTRY_DSN: bad })).toThrow(/SENTRY_DSN/);
    });
  });
});

describe('loadEnv storefront COD hold expiry', () => {
  describe('happy', () => {
    it('accepts an explicit STOREFRONT_COD_HOLD_EXPIRY_HOURS override', () => {
      expect(
        load({ STOREFRONT_COD_HOLD_EXPIRY_HOURS: '24' }).STOREFRONT_COD_HOLD_EXPIRY_HOURS,
      ).toBe(24);
    });
  });

  describe('edge', () => {
    it('defaults STOREFRONT_COD_HOLD_EXPIRY_HOURS to 48 when unset or empty', () => {
      expect(load({}).STOREFRONT_COD_HOLD_EXPIRY_HOURS).toBe(48);
      expect(load({ STOREFRONT_COD_HOLD_EXPIRY_HOURS: '' }).STOREFRONT_COD_HOLD_EXPIRY_HOURS).toBe(
        48,
      );
    });
  });

  describe('error', () => {
    it.each(['0', '-5', '721', '12.5', 'abc'])(
      'rejects invalid STOREFRONT_COD_HOLD_EXPIRY_HOURS: %s',
      (bad) => {
        expect(() => load({ STOREFRONT_COD_HOLD_EXPIRY_HOURS: bad })).toThrow(
          /STOREFRONT_COD_HOLD_EXPIRY_HOURS/,
        );
      },
    );
  });
});
