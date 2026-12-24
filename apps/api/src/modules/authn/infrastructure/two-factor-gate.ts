import { createAuthMiddleware } from 'better-auth/api';
import { twoFactor } from 'better-auth/plugins';

/** Where a sign-in that came through a redirect continues with the code. */
export const TWO_FACTOR_RETURN_PATH = '/login?twoFactor=required';

/** Paths that answer with a redirect to a page rather than with JSON. */
const CALLBACK_PATH = '/callback/:id';
const VERIFY_EMAIL_PATH = '/verify-email';

interface NewSessionContext {
  readonly path?: string;
  readonly headers?: Headers;
  readonly context: {
    readonly newSession?: {
      readonly session: { readonly token: string };
      readonly user: Record<string, unknown>;
    } | null;
  };
}

/**
 * Whether a session that was just written needs the code first.
 *
 * Better Auth's plugin asks only on the sign-in paths it lists itself. This asks on every path,
 * so one added by a later version is covered without anyone remembering it. Left out are the paths
 * that need a session or a code already, and a session the request itself came with (a refresh).
 */
export function needsTwoFactorStep(ctx: NewSessionContext): boolean {
  const opened = ctx.context.newSession;
  if (!opened?.user.twoFactorEnabled) return false;
  const path = ctx.path ?? '';
  if (path.startsWith('/two-factor/') || path === '/change-password') return false;
  // The token is random and new, so a request can only name it when it already held the session.
  return !(ctx.headers?.get('cookie') ?? '').includes(opened.session.token);
}

function answersWithRedirect(ctx: { readonly path?: string; readonly query?: unknown }): boolean {
  if (ctx.path === CALLBACK_PATH) return true;
  const query = ctx.query as { callbackURL?: unknown } | undefined;
  return ctx.path === VERIFY_EMAIL_PATH && Boolean(query?.callbackURL);
}

/** Better Auth's two-factor plugin, asking for the code on every way to sign in. */
export function twoFactorOnEverySignIn(options: Parameters<typeof twoFactor>[0]) {
  const plugin = twoFactor(options);
  const [askForCode, ...others] = plugin.hooks.after;
  if (!askForCode || others.length > 0) {
    throw new Error('The two-factor plugin changed its hooks; review two-factor-gate.ts');
  }

  return {
    ...plugin,
    hooks: {
      ...plugin.hooks,
      after: [
        // Removes the new session and hands out the challenge cookie instead.
        { ...askForCode, matcher: needsTwoFactorStep },
        {
          matcher: answersWithRedirect,
          handler: createAuthMiddleware(async (ctx) => {
            const returned = ctx.context.returned as { twoFactorRedirect?: unknown } | undefined;
            if (returned?.twoFactorRedirect === true) throw ctx.redirect(TWO_FACTOR_RETURN_PATH);
          }),
        },
      ],
    },
  };
}
