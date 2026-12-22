import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

let envLoaded = false;

export function loadEnvFiles(): void {
  if (envLoaded) return;
  envLoaded = true;
  const dirname =
    typeof import.meta.dirname === 'string'
      ? import.meta.dirname
      : path.resolve(process.cwd(), 'src/shared');
  dotenv.config({ path: path.resolve(dirname, '../../../../.env'), quiet: true });
  dotenv.config({ path: path.resolve(process.cwd(), '../../.env'), quiet: true });
  dotenv.config({ quiet: true });
}

/** An empty `KEY=` line in an env file means unset. */
const optionalValue = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional(),
);

/** Unset means "off in production, on elsewhere"; see the transform below. */
const optionalFlag = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
);

const EnvShape = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(8787),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  BETTER_AUTH_URL: z.string().url(),
  WEB_PUBLIC_ORIGIN: z.string().url(),
  API_INTERNAL_URL: z.string().url(),
  /**
   * Which `x-forwarded-for` entry, counted from the right, is the client; auth rate limits are
   * per that address. Read only on requests carrying `PROXY_SHARED_SECRET` from the client app's proxy.
   */
  TRUSTED_PROXY_HOPS: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(1).max(10).optional(),
  ),
  PROXY_SHARED_SECRET: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().trim().min(16, 'PROXY_SHARED_SECRET must be at least 16 characters').optional(),
  ),
  /**
   * The same for Storefront API requests, which shop websites send straight to the API: the
   * `x-forwarded-for` entry, counted from the right, that holds the shopper.
   */
  STOREFRONT_TRUSTED_PROXY_HOPS: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(1).max(10).default(1),
  ),
  /**
   * The CNAME values a client address may point to, comma-separated: what Vercel shows for the
   * client app's project. `domains check` refuses anything else, and everything while unset: the
   * shared `cname.vercel-dns.com` would not tell this project from another one.
   */
  CLIENT_DOMAIN_CNAME_TARGETS: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean),
      ),
  ),
  /** Cloudflare Turnstile. Unset in production means every storefront checkout is refused. */
  TURNSTILE_SECRET_KEY: optionalValue,
  /** Hours before an unconfirmed (`pending`) storefront COD order releases its stock hold. */
  STOREFRONT_COD_HOLD_EXPIRY_HOURS: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(1).max(720).default(48),
  ),
  /** Whether anyone can create an account, by email or Google. */
  PUBLIC_SIGN_UP_ENABLED: optionalFlag,
  /** Whether a signed-in account can create its own tenant through the API. */
  SELF_SERVICE_TENANTS_ENABLED: optionalFlag,
  // Google sign-in is offered only when both are set.
  GOOGLE_CLIENT_ID: optionalValue,
  GOOGLE_CLIENT_SECRET: optionalValue,
  /**
   * How email leaves the API. `smtp` (default, Mailpit locally) or `brevo` (HTTPS API on port 443,
   * for hosts that block outbound SMTP such as Render's free plan). `SMTP_FROM` is the sender
   * address for every transport.
   */
  EMAIL_TRANSPORT: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.enum(['smtp', 'brevo']).default('smtp'),
  ),
  EMAIL_FROM_NAME: z.string().min(1).default('Qrew'),
  BREVO_API_KEY: optionalValue,
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(10259),
  SMTP_FROM: z.string().email().optional(),
  SMTP_USER: optionalValue,
  SMTP_PASSWORD: optionalValue,
  MAILPIT_API_URL: z.string().url().optional(),
  // Product images on Cloudflare R2: all five or none. Unset, image routes answer 503.
  R2_ACCOUNT_ID: optionalValue,
  R2_ACCESS_KEY_ID: optionalValue,
  R2_SECRET_ACCESS_KEY: optionalValue,
  R2_BUCKET: optionalValue,
  /** Where the bucket is publicly readable; a storage key is appended to it. */
  R2_PUBLIC_BASE_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().url().optional(),
  ),
  /** A second bucket with no public access, for private files. Unset, receipt routes answer 503. */
  R2_PRIVATE_BUCKET: optionalValue,
  /** Optional Sentry DSN; error tracking is disabled unless set. */
  SENTRY_DSN: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .trim()
      .url('SENTRY_DSN must be a valid URL')
      .refine((value) => {
        try {
          const url = new URL(value);
          return (
            (url.protocol === 'https:' || url.protocol === 'http:') &&
            url.username.length > 0 &&
            /^\/\d+$/.test(url.pathname)
          );
        } catch {
          return false;
        }
      }, 'SENTRY_DSN must be a valid Sentry DSN (https://<key>@<host>/<project-id>)')
      .optional(),
  ),
});

const R2_KEYS = [
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET',
  'R2_PUBLIC_BASE_URL',
] as const;

const EnvSchema = EnvShape.superRefine((env, ctx) => {
  const required: (keyof typeof env)[] = [];
  // A half-set pair is a mistake, not a choice to run without Google sign-in.
  if (env.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_SECRET) {
    required.push('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET');
  }
  if (env.EMAIL_TRANSPORT === 'brevo') {
    // Any environment: choosing Brevo without a key or sender would drop every email.
    required.push('BREVO_API_KEY', 'SMTP_FROM');
  } else if (env.NODE_ENV === 'production') {
    // The local mail catcher defaults would swallow every email without an error.
    required.push('SMTP_HOST', 'SMTP_FROM', 'SMTP_USER', 'SMTP_PASSWORD');
  } else if (env.SMTP_USER || env.SMTP_PASSWORD) {
    required.push('SMTP_USER', 'SMTP_PASSWORD');
  }
  if (env.R2_PRIVATE_BUCKET || R2_KEYS.some((key) => env[key])) {
    required.push(...R2_KEYS);
  }
  // The image bucket is publicly readable.
  if (env.R2_PRIVATE_BUCKET && env.R2_PRIVATE_BUCKET === env.R2_BUCKET) {
    ctx.addIssue({
      code: 'custom',
      path: ['R2_PRIVATE_BUCKET'],
      message: 'R2_PRIVATE_BUCKET must differ from R2_BUCKET',
    });
  }
  for (const key of required) {
    if (!env[key]) {
      ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required` });
    }
  }
}).transform((env) => ({
  ...env,
  SMTP_HOST: env.SMTP_HOST ?? 'localhost',
  SMTP_FROM: env.SMTP_FROM ?? 'no-reply@qrew.local',
  PUBLIC_SIGN_UP_ENABLED: env.PUBLIC_SIGN_UP_ENABLED ?? env.NODE_ENV !== 'production',
  SELF_SERVICE_TENANTS_ENABLED: env.SELF_SERVICE_TENANTS_ENABLED ?? env.NODE_ENV !== 'production',
}));

export type AppEnv = z.infer<typeof EnvSchema>;

export function loadEnv(): AppEnv {
  loadEnvFiles();
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid backend environment configuration: ${formatted}`);
  }
  return parsed.data;
}
