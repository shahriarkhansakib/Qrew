import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema, SessionResponseDtoSchema } from '@qrew/contracts';
import type { AppLogger } from '../../../shared/logger.js';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import type { SessionResolverPort } from '../domain/identity.js';
import type { BetterAuthInstance } from '../infrastructure/better-auth.js';
import { type AuthnEnvVariables, createRequireAuthMiddleware } from './auth-middleware.js';
import { type ClientIpConfig, describeForwarding, withClientIp } from './client-ip.js';

const getMeRoute = createRoute({
  method: 'get',
  path: '/api/v1/me',
  tags: ['Auth'],
  summary: 'Get current authenticated identity',
  responses: {
    200: {
      content: {
        'application/json': {
          schema: SessionResponseDtoSchema,
        },
      },
      description: 'Authenticated identity returned',
    },
    401: {
      content: {
        'application/json': {
          schema: ApiErrorSchema,
        },
      },
      description: 'Authentication required',
    },
  },
});

export function createAuthRouter(
  auth: BetterAuthInstance,
  sessionResolver: SessionResolverPort,
  logger: AppLogger,
  clientIp: ClientIpConfig = {},
): OpenAPIHono<{ Variables: AuthnEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthnEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });

  // Mount Better Auth handler natively on Hono (supports GET & POST across /api/auth/*)
  // It rejects on unexpected errors only; they are logged here and answered as Better Auth would.
  // Until the hop count is configured, one log line per process shows how requests arrive.
  let describeNextRequest = !clientIp.trustedProxyHops;
  router.on(['POST', 'GET'], '/api/auth/*', async (c) => {
    if (describeNextRequest) {
      describeNextRequest = false;
      logger.info(
        { requestId: c.get('requestId'), ...describeForwarding(c.req.raw.headers) },
        'auth_forwarding_headers',
      );
    }
    try {
      const headers = withClientIp(c.req.raw.headers, clientIp);
      return await auth.handler(new Request(c.req.raw, { headers }));
    } catch (err) {
      c.set('caughtError', err);
      logger.error({ requestId: c.get('requestId'), err }, 'unhandled_auth_error');
      return new Response(null, { status: 500 });
    }
  });

  router.use('/api/v1/me', createRequireAuthMiddleware(sessionResolver));
  router.openapi(getMeRoute, (c) => {
    const identity = c.get('identity');
    return c.json(
      {
        authenticated: true as const,
        user: {
          id: identity.userId,
          email: identity.email,
          name: identity.name,
          emailVerified: identity.emailVerified,
          mfaEnabled: identity.mfaEnabled,
        },
      },
      200,
    );
  });

  return router;
}
