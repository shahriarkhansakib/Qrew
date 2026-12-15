import { beforeEach, describe, expect, it, vi } from 'vitest';

const sentryMocks = vi.hoisted(() => {
  const scope = {
    setTag: vi.fn(),
    setContext: vi.fn(),
  };
  return {
    scope,
    init: vi.fn(),
    getClient: vi.fn(() => undefined as unknown),
    withScope: vi.fn((cb: (s: typeof scope) => void) => cb(scope)),
    captureException: vi.fn(),
    close: vi.fn(async () => true),
  };
});

vi.mock('@sentry/node', () => ({
  init: sentryMocks.init,
  getClient: sentryMocks.getClient,
  withScope: sentryMocks.withScope,
  captureException: sentryMocks.captureException,
  close: sentryMocks.close,
}));

import { createErrorTracker } from './error-tracker.js';

const VALID_DSN = 'https://publicKey123@o123456.ingest.sentry.io/789012';

beforeEach(() => {
  vi.clearAllMocks();
  sentryMocks.getClient.mockReturnValue(undefined);
});

describe('createErrorTracker', () => {
  describe('happy', () => {
    it('initializes Sentry once when SENTRY_DSN is set and captures with isolated scope', async () => {
      const tracker = createErrorTracker({ NODE_ENV: 'production', SENTRY_DSN: VALID_DSN });

      expect(sentryMocks.init).toHaveBeenCalledTimes(1);
      const initArgs = sentryMocks.init.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(initArgs.dsn).toBe(VALID_DSN);
      expect(initArgs.environment).toBe('production');
      expect(initArgs.tracesSampleRate).toBeUndefined();
      expect(initArgs.tracesSampler).toBeUndefined();
      expect(typeof initArgs.beforeSend).toBe('function');

      tracker.captureException(new Error('boom'), {
        requestId: 'req-1',
        route: '/api/v1/orders',
        method: 'POST',
        statusCode: 500,
        tenantId: 't-1',
        officeId: 'o-1',
      });

      expect(sentryMocks.withScope).toHaveBeenCalledTimes(1);
      expect(sentryMocks.scope.setTag).toHaveBeenCalledWith('requestId', 'req-1');
      expect(sentryMocks.scope.setTag).toHaveBeenCalledWith('route', '/api/v1/orders');
      expect(sentryMocks.scope.setTag).toHaveBeenCalledWith('tenantId', 't-1');
      expect(sentryMocks.scope.setTag).toHaveBeenCalledWith('officeId', 'o-1');
      expect(sentryMocks.captureException).toHaveBeenCalledTimes(1);

      await tracker.close();
      expect(sentryMocks.close).toHaveBeenCalledWith(2000);
    });
  });

  describe('edge', () => {
    it('returns a no-op tracker when SENTRY_DSN is unset or empty', async () => {
      const tracker = createErrorTracker({ NODE_ENV: 'development', SENTRY_DSN: undefined });
      tracker.captureException(new Error('boom'), { requestId: 'req-1', route: '/api/health' });
      await tracker.close();

      expect(sentryMocks.init).not.toHaveBeenCalled();
      expect(sentryMocks.captureException).not.toHaveBeenCalled();
      expect(sentryMocks.close).not.toHaveBeenCalled();
    });

    it('does not re-initialize when a Sentry client is already active and close is idempotent', async () => {
      sentryMocks.getClient.mockReturnValue({});
      const tracker = createErrorTracker({ NODE_ENV: 'production', SENTRY_DSN: VALID_DSN });

      expect(sentryMocks.init).not.toHaveBeenCalled();
      await tracker.close();
      await tracker.close();
      expect(sentryMocks.close).toHaveBeenCalledTimes(1);
    });
  });

  describe('error', () => {
    it('swallows capture and close failures without throwing', async () => {
      sentryMocks.captureException.mockImplementationOnce(() => {
        throw new Error('transport failed');
      });
      sentryMocks.close.mockRejectedValueOnce(new Error('flush timeout'));

      const tracker = createErrorTracker({ NODE_ENV: 'production', SENTRY_DSN: VALID_DSN });
      expect(() =>
        tracker.captureException(new Error('boom'), {
          requestId: 'req-1',
          route: '/api/v1/orders',
        }),
      ).not.toThrow();
      await expect(tracker.close()).resolves.toBeUndefined();
    });
  });
});
