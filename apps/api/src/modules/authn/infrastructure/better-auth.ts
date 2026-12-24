import { AsyncLocalStorage } from 'node:async_hooks';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import type { AppDatabase } from '../../../db/client.js';
import type { EmailMessage, EmailOutboundPort } from '../../../shared/email-port.js';
import type { AppEnv } from '../../../shared/env.js';
import { ForbiddenError, UnauthorizedError } from '../../../shared/errors.js';
import { generateId } from '../../../shared/id.js';
import type { AppLogger } from '../../../shared/logger.js';
import {
  type AuthenticatedIdentity,
  asSessionId,
  asUserId,
  type PasswordHasherPort,
  type SessionResolverPort,
} from '../domain/identity.js';
import {
  authAccounts,
  authRateLimits,
  authSessions,
  authTwoFactors,
  authUsers,
  authVerifications,
} from './schema.js';
import { twoFactorOnEverySignIn } from './two-factor-gate.js';

export type ResetPasswordEmailFormatter = (input: {
  readonly email: string;
  readonly url: string;
}) => Pick<EmailMessage, 'subject' | 'text' | 'html'>;

const resetPasswordEmailOverride = new AsyncLocalStorage<ResetPasswordEmailFormatter>();

/**
 * Scopes an alternate email template to Better Auth `requestPasswordReset` calls made inside `fn`.
 * Only in-process callers can enter this scope; HTTP requests always use the default reset email.
 */
export function withResetPasswordEmailFormatter<T>(
  formatter: ResetPasswordEmailFormatter,
  fn: () => Promise<T>,
): Promise<T> {
  return resetPasswordEmailOverride.run(formatter, fn);
}

export interface CreateBetterAuthDeps {
  readonly db: AppDatabase;
  readonly env: AppEnv;
  readonly emailPort: EmailOutboundPort;
  readonly logger: AppLogger;
  readonly enableRateLimit?: boolean;
  /**
   * Tests only: replaces Better Auth's scrypt for sign-up, sign-in and reset, so they match the
   * container's `passwordHasher`. Unset everywhere else, which keeps Better Auth's default.
   */
  readonly passwordHasher?: PasswordHasherPort;
  /** Whether an origin is an active client address (ADR-0012). */
  readonly isClientOrigin?: (origin: string) => Promise<boolean>;
  /** Runs after an account's row changes, so copies of its name and email can follow. */
  readonly onAccountProfileChanged?: (profile: {
    readonly userId: string;
    readonly name: string;
    readonly email: string;
  }) => Promise<void>;
  /** Runs after an account's password is reset or changed through Better Auth. */
  readonly onAccountPasswordChanged?: (userId: string) => Promise<void>;
}

function originOf(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * The origins a request names that could be client addresses. Only these are looked up, so the
 * trusted list never holds more than what this request needs. Callback URLs count because a link
 * opened from an email sends no `Origin`.
 */
function namedOrigins(request: Request): string[] {
  const query = new URL(request.url).searchParams;
  const named = [
    request.headers.get('origin'),
    request.headers.get('referer'),
    query.get('callbackURL'),
  ].map(originOf);
  return [...new Set(named.filter((origin): origin is string => origin !== null))];
}

export function createBetterAuth(deps: CreateBetterAuthDeps) {
  const { db, env, emailPort, logger, passwordHasher } = deps;

  return betterAuth({
    appName: 'Qrew',
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    // Fixed origins plus active client addresses; never a wildcard.
    trustedOrigins: async (request) => {
      const trusted = [env.WEB_PUBLIC_ORIGIN, env.API_INTERNAL_URL];
      if (!request || !deps.isClientOrigin) return trusted;
      for (const origin of namedOrigins(request)) {
        if (!trusted.includes(origin) && (await deps.isClientOrigin(origin))) trusted.push(origin);
      }
      return trusted;
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const own = [env.WEB_PUBLIC_ORIGIN, env.API_INTERNAL_URL].map(originOf);

        // The reset link carries its token to `redirectTo`, and anyone may ask for a link for any
        // account. So a client address, which its owner or whoever holds its DNS controls, must
        // not be named there. Judged on the URL alone, so it says nothing about the email.
        if (ctx.path === '/request-password-reset') {
          const redirectTo: unknown = ctx.body?.redirectTo;
          if (typeof redirectTo !== 'string') return;
          let target: string | null = null;
          try {
            target = new URL(redirectTo, env.WEB_PUBLIC_ORIGIN).origin;
          } catch {}
          if (!target || !own.includes(target)) {
            throw new APIError('FORBIDDEN', {
              code: 'INVALID_REDIRECT_URL',
              message: 'A password reset cannot redirect to this address',
            });
          }
          return;
        }

        // Google sign-in is for Qrew's own address only: its callback would pass through it.
        if (ctx.path !== '/sign-in/social' && ctx.path !== '/link-social') return;
        const sent = ctx.headers?.get('origin') ?? ctx.headers?.get('referer');
        if (!sent) return;
        const origin = originOf(sent);
        if (!origin || !own.includes(origin)) {
          throw new APIError('FORBIDDEN', {
            code: 'GOOGLE_SIGN_IN_UNAVAILABLE',
            message: 'Google sign-in is not available on this address',
          });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const returned = ctx.context.returned;
        if (ctx.path !== '/change-password' || returned instanceof APIError) {
          return;
        }
        const userId = (returned as { user?: { id?: string } } | undefined)?.user?.id;
        if (userId) {
          await deps.onAccountPasswordChanged?.(userId);
        }
      }),
    },
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: authUsers,
        session: authSessions,
        account: authAccounts,
        verification: authVerifications,
        twoFactor: authTwoFactors,
        rateLimit: authRateLimits,
      },
    }),
    advanced: {
      cookiePrefix: 'qrew',
      useSecureCookies: env.NODE_ENV === 'production',
      disableOriginCheck: false,
      disableCSRFCheck: false,
      // Written by the auth route from `TRUSTED_PROXY_HOPS`; see `http/client-ip.ts`.
      ipAddress: { ipAddressHeaders: ['x-qrew-client-ip'] },
      database: {
        generateId: () => generateId(),
      },
    },
    session: {
      cookieCache: {
        enabled: false,
      },
    },
    account: {
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
        trustedProviders: ['google'],
        allowDifferentEmails: false,
        requireLocalEmailVerified: true,
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      disableSignUp: !env.PUBLIC_SIGN_UP_ENABLED,
      ...(passwordHasher
        ? {
            password: {
              hash: (password: string) => passwordHasher.hash(password),
              verify: ({ password, hash }: { password: string; hash: string }) =>
                passwordHasher.verify(password, hash),
            },
          }
        : {}),
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }) => {
        await deps.onAccountPasswordChanged?.(user.id);
      },
      sendResetPassword: async ({ user, url }) => {
        const formatter = resetPasswordEmailOverride.getStore();
        const content = formatter
          ? formatter({ email: user.email, url })
          : {
              subject: 'Reset your Qrew password',
              text: `Reset your Qrew password using this link: ${url}`,
              html: `<p>Reset your Qrew password using this link: <a href="${url}">${url}</a></p>`,
            };
        await emailPort.sendEmail({
          to: user.email,
          ...content,
        });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        await emailPort.sendEmail({
          to: user.email,
          subject: 'Verify your Qrew email address',
          text: `Verify your Qrew email address using this link: ${url}`,
          html: `<p>Verify your Qrew email address: <a href="${url}">${url}</a></p>`,
        });
      },
    },
    databaseHooks: {
      user: {
        update: {
          after: async (user) => {
            await deps.onAccountProfileChanged?.({
              userId: user.id,
              name: user.name,
              email: user.email,
            });
          },
        },
      },
    },
    socialProviders:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? {
            google: {
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
              // Without this, a first Google sign-in would still create an account.
              disableSignUp: !env.PUBLIC_SIGN_UP_ENABLED,
            },
          }
        : {},
    rateLimit: {
      enabled: deps.enableRateLimit ?? env.NODE_ENV === 'production',
      storage: 'database',
      window: 60,
      max: 60,
      customRules: {
        '/sign-in/*': { window: 60, max: 10 },
        '/sign-up/*': { window: 60, max: 5 },
        '/request-password-reset': { window: 60, max: 3 },
        '/reset-password': { window: 60, max: 5 },
        '/send-verification-email': { window: 60, max: 3 },
        '/two-factor/*': { window: 60, max: 10 },
      },
    },
    // Unexpected errors are thrown to the auth route. Left to the library they end up in
    // `console.error`, whole, with the query values a database error carries.
    onAPIError: { throw: true },
    logger: {
      disabled: env.NODE_ENV === 'test',
      log: (level, message, ...args) => {
        if (level === 'error') {
          logger.error({ module: 'better-auth', args }, message);
        } else if (level === 'warn') {
          logger.warn({ module: 'better-auth', args }, message);
        } else {
          logger.info({ module: 'better-auth', args }, message);
        }
      },
    },
    plugins: [
      twoFactorOnEverySignIn({
        issuer: 'Qrew',
        allowPasswordless: true,
        accountLockout: {
          enabled: true,
          maxFailedAttempts: 10,
          durationSeconds: 900,
        },
      }),
    ],
  });
}

export type BetterAuthInstance = ReturnType<typeof createBetterAuth>;

export class BetterAuthSessionResolver implements SessionResolverPort {
  constructor(private readonly auth: BetterAuthInstance) {}

  async resolveIdentity(headers: Headers): Promise<AuthenticatedIdentity | null> {
    const disableCookieRefresh = headers.get('x-qrew-rsc-prefetch') === '1';
    const result = await this.auth.api.getSession({
      headers,
      query: disableCookieRefresh ? { disableRefresh: true } : undefined,
    });

    if (!result) {
      return null;
    }

    return {
      userId: asUserId(result.user.id),
      sessionId: asSessionId(result.session.id),
      email: result.user.email,
      name: result.user.name,
      emailVerified: Boolean(result.user.emailVerified),
      mfaEnabled: Boolean((result.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled),
    };
  }

  async requireIdentity(
    headers: Headers,
    options?: { readonly requireVerifiedEmail?: boolean },
  ): Promise<AuthenticatedIdentity> {
    const identity = await this.resolveIdentity(headers);
    if (!identity) {
      throw new UnauthorizedError('UNAUTHORIZED', 'Authentication is required');
    }

    if (options?.requireVerifiedEmail && !identity.emailVerified) {
      throw new ForbiddenError('EMAIL_NOT_VERIFIED', 'Verified email address is required');
    }

    return identity;
  }
}

export class BetterAuthPasswordHasher implements PasswordHasherPort {
  private dummyHashPromise: Promise<string> | null = null;

  private getDummyHash(): Promise<string> {
    if (!this.dummyHashPromise) {
      this.dummyHashPromise = hashPassword('qrew-dummy-timing-guard-password-2026');
    }
    return this.dummyHashPromise;
  }

  async hash(password: string): Promise<string> {
    return hashPassword(password);
  }

  async verify(password: string, hash: string): Promise<boolean> {
    return verifyPassword({ password, hash });
  }

  async verifyOrDummy(password: string, hash: string | null | undefined): Promise<boolean> {
    if (!hash) {
      const dummy = await this.getDummyHash();
      await verifyPassword({ password, hash: dummy });
      return false;
    }
    return verifyPassword({ password, hash });
  }
}
