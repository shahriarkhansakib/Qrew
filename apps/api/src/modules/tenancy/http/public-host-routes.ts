import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { ApiErrorSchema, PublicHostDtoSchema } from '@qrew/contracts';
import { RateLimitError } from '../../../shared/errors.js';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { FixedWindowRateLimiter } from '../../../shared/rate-limiter.js';
import type { ClientDomainService } from '../application/client-domains.js';

const WINDOW_MS = 60_000;
/** The client app asks from its server, so many visitors can share one caller address. */
export const PUBLIC_HOST_LOOKUPS_PER_MINUTE = 600;
const CACHE_CONTROL = 'public, max-age=60';

const errorResponse = (description: string) => ({
  content: { 'application/json': { schema: ApiErrorSchema } },
  description,
});

const lookupRoute = createRoute({
  method: 'get',
  path: '/api/v1/public/hosts/{hostname}',
  tags: ['Public'],
  summary: 'Look up which tenant an active client address belongs to',
  request: { params: z.object({ hostname: z.string().max(260) }) },
  responses: {
    200: {
      content: { 'application/json': { schema: PublicHostDtoSchema } },
      description: 'The address is active',
    },
    404: errorResponse('The address is not set up'),
    429: errorResponse('Too many lookups'),
  },
});

/** Public and unauthenticated: it answers only what the address itself already shows. */
export function createPublicHostRouter(deps: {
  readonly clientDomains: Pick<ClientDomainService, 'lookupPublicHost'>;
  readonly resolveCallerIp: (headers: Headers) => string | undefined;
}): OpenAPIHono {
  const router = new OpenAPIHono({ defaultHook: openApiDefaultHook });
  const limiter = new FixedWindowRateLimiter();

  router.openapi(lookupRoute, async (c) => {
    const caller = deps.resolveCallerIp(c.req.raw.headers) ?? 'unknown';
    const wait = limiter.hit(caller, PUBLIC_HOST_LOOKUPS_PER_MINUTE, WINDOW_MS);
    if (wait > 0) {
      c.header('Retry-After', String(wait));
      throw new RateLimitError();
    }
    const host = await deps.clientDomains.lookupPublicHost(c.req.valid('param').hostname);
    c.header('Cache-Control', CACHE_CONTROL);
    return c.json(host, 200);
  });

  return router;
}
