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

const EnvShape = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(8787),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  BETTER_AUTH_URL: z.string().url(),
  WEB_PUBLIC_ORIGIN: z.string().url(),
  API_INTERNAL_URL: z.string().url(),
  // Google sign-in is offered only when both are set.
  GOOGLE_CLIENT_ID: optionalValue,
  GOOGLE_CLIENT_SECRET: optionalValue,
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(10259),
  SMTP_FROM: z.string().email().optional(),
  SMTP_USER: optionalValue,
  SMTP_PASSWORD: optionalValue,
  MAILPIT_API_URL: z.string().url().optional(),
});

const EnvSchema = EnvShape.superRefine((env, ctx) => {
  const required: (keyof typeof env)[] = [];
  // A half-set pair is a mistake, not a choice to run without Google sign-in.
  if (env.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_SECRET) {
    required.push('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET');
  }
  if (env.NODE_ENV === 'production') {
    // The local mail catcher defaults would swallow every email without an error.
    required.push('SMTP_HOST', 'SMTP_FROM', 'SMTP_USER', 'SMTP_PASSWORD');
  } else if (env.SMTP_USER || env.SMTP_PASSWORD) {
    required.push('SMTP_USER', 'SMTP_PASSWORD');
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
