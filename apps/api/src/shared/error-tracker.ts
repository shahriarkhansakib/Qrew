import * as Sentry from '@sentry/node';
import type { AppEnv } from './env.js';
import { sanitizeErrorForTracking, scrubErrorEvent } from './error-scrubber.js';

export interface ErrorContext {
  readonly requestId: string;
  readonly route: string;
  readonly method?: string;
  readonly statusCode?: number;
  readonly tenantId?: string;
  readonly officeId?: string;
}

export interface ErrorTracker {
  captureException(error: unknown, context: ErrorContext): void;
  close(): Promise<void>;
}

const EXCLUDED_INTEGRATIONS = new Set(['Http', 'Breadcrumbs', 'Console', 'LocalVariables']);
const SHUTDOWN_TIMEOUT_MS = 2000;

export function createNoopErrorTracker(): ErrorTracker {
  return {
    captureException() {},
    async close() {},
  };
}

/**
 * Creates the API error tracker. Returns a no-op tracker when `SENTRY_DSN` is unset so local
 * development, CLI scripts, and automated tests make zero SDK calls or network requests.
 */
export function createErrorTracker(env: Pick<AppEnv, 'NODE_ENV' | 'SENTRY_DSN'>): ErrorTracker {
  if (!env.SENTRY_DSN) {
    return createNoopErrorTracker();
  }

  if (!Sentry.getClient()) {
    Sentry.init({
      dsn: env.SENTRY_DSN,
      environment: env.NODE_ENV,
      maxBreadcrumbs: 0,
      beforeSend: scrubErrorEvent,
      integrations: (defaults) =>
        defaults.filter((integration) => !EXCLUDED_INTEGRATIONS.has(integration.name)),
    });
  }

  let closed = false;

  return {
    captureException(error, context) {
      try {
        Sentry.withScope((scope) => {
          scope.setTag('requestId', context.requestId);
          scope.setTag('route', context.route);
          if (context.method) scope.setTag('method', context.method);
          if (context.statusCode !== undefined) {
            scope.setTag('statusCode', String(context.statusCode));
          }
          if (context.tenantId) scope.setTag('tenantId', context.tenantId);
          if (context.officeId) scope.setTag('officeId', context.officeId);

          scope.setContext('diagnostic', {
            requestId: context.requestId,
            route: context.route,
            ...(context.method ? { method: context.method } : {}),
            ...(context.statusCode !== undefined ? { statusCode: context.statusCode } : {}),
            ...(context.tenantId ? { tenantId: context.tenantId } : {}),
            ...(context.officeId ? { officeId: context.officeId } : {}),
          });

          Sentry.captureException(sanitizeErrorForTracking(error));
        });
      } catch {
        // Error reporting must never interrupt API responses or replace application errors.
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      try {
        await Sentry.close(SHUTDOWN_TIMEOUT_MS);
      } catch {
        // Shutdown errors must not prevent remaining resource cleanup.
      }
    },
  };
}
