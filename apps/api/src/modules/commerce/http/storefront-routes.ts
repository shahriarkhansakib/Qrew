import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  IdempotencyKeySchema,
  ListStorefrontProductsQuerySchema,
  STOREFRONT_KEY_HEADER,
  StorefrontCatalogDtoSchema,
  StorefrontCheckoutDtoSchema,
  StorefrontCheckoutRequestSchema,
  StorefrontProductDtoSchema,
  StorefrontProductListDtoSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { PayloadTooLargeError, RateLimitError } from '../../../shared/errors.js';
import type { AppLogger } from '../../../shared/logger.js';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { FixedWindowRateLimiter } from '../../../shared/rate-limiter.js';
import type {
  AuthenticateStorefrontUseCase,
  GetStorefrontCatalogUseCase,
  GetStorefrontProductUseCase,
  ListStorefrontProductsUseCase,
  StorefrontCheckoutUseCase,
  StorefrontContext,
} from '../application/storefront.js';
import { body, errors, json } from './commerce-route-helpers.js';

export const STOREFRONT_PATH = '/api/storefront';
const PREFIX = `${STOREFRONT_PATH}/v1`;
const CHECKOUT_PATH = `${PREFIX}/checkout`;
const WINDOW_MS = 60_000;
/**
 * Requests per minute. Checkout is stricter because each one takes stock. The per-IP numbers are
 * generous: mobile carriers put many shoppers behind one address. Every shopper of a shop shares
 * its catalogue key allowance, so that one is several times what a single address may send.
 */
const LIMITS = {
  catalogue: { ip: 1200, key: 6000 },
  checkout: { ip: 60, key: 120 },
} as const;
/** A full 50 line checkout is under 10 KB. */
const MAX_CHECKOUT_BYTES = 32 * 1024;

type StorefrontEnv = { Variables: { storefront: StorefrontContext; clientIp?: string } };

const ProductParamsSchema = z.object({ productId: UuidV7Schema });
const IdempotencyHeadersSchema = z.object({ 'idempotency-key': IdempotencyKeySchema });
const description = `Send the channel's publishable key in \`${STOREFRONT_KEY_HEADER}\` from one of its origins.`;

const catalogRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/catalog`,
  tags: ['Storefront'],
  summary: 'Read the store name, currency and categories',
  description,
  responses: { 200: json(StorefrontCatalogDtoSchema, 'Store'), ...errors },
});

const listProductsRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/catalog/products`,
  tags: ['Storefront'],
  summary: 'List the products for sale, newest first',
  description,
  request: { query: ListStorefrontProductsQuerySchema },
  responses: { 200: json(StorefrontProductListDtoSchema, 'A page of products'), ...errors },
});

const getProductRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/catalog/products/{productId}`,
  tags: ['Storefront'],
  summary: 'Read one product for sale',
  description,
  request: { params: ProductParamsSchema },
  responses: { 200: json(StorefrontProductDtoSchema, 'Product'), ...errors },
});

const checkoutRoute = createRoute({
  method: 'post',
  path: CHECKOUT_PATH,
  tags: ['Storefront'],
  summary: 'Place a guest cash-on-delivery order',
  description,
  request: { headers: IdempotencyHeadersSchema, body: body(StorefrontCheckoutRequestSchema) },
  responses: { 201: json(StorefrontCheckoutDtoSchema, 'Order placed, or replayed'), ...errors },
});

/** Storefront calls reach the API directly, so only the platform's proxies are in front. */
function clientIpOf(headers: Headers, trustedProxyHops: number): string | undefined {
  return (headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .at(-trustedProxyHops);
}

/** No cookies, sessions or credentials: nothing here reads or sets one. */
export function createStorefrontRouter(deps: {
  readonly authenticateStorefront: AuthenticateStorefrontUseCase;
  readonly getStorefrontCatalog: GetStorefrontCatalogUseCase;
  readonly listStorefrontProducts: ListStorefrontProductsUseCase;
  readonly getStorefrontProduct: GetStorefrontProductUseCase;
  readonly storefrontCheckout: StorefrontCheckoutUseCase;
  readonly trustedProxyHops: number;
  readonly logger: Pick<AppLogger, 'info'>;
}): OpenAPIHono<StorefrontEnv> {
  const router = new OpenAPIHono<StorefrontEnv>({ defaultHook: openApiDefaultHook });
  const limiter = new FixedWindowRateLimiter();
  let forwardingLogged = false;

  const limit = (c: Context, scope: keyof typeof LIMITS, by: 'ip' | 'key', value: string) => {
    const wait = limiter.hit(`${scope}:${by}:${value}`, LIMITS[scope][by], WINDOW_MS);
    if (wait > 0) {
      c.header('Retry-After', String(wait));
      throw new RateLimitError();
    }
  };

  const allow = (c: Context, origin: string) => {
    c.header('Access-Control-Allow-Origin', origin);
    c.header('Access-Control-Expose-Headers', 'Retry-After');
  };

  router.use(`${STOREFRONT_PATH}/*`, async (c, next) => {
    const origin = c.req.header('origin');
    const clientIp = clientIpOf(c.req.raw.headers, deps.trustedProxyHops);
    const scope = c.req.path === CHECKOUT_PATH ? 'checkout' : 'catalogue';
    c.header('Vary', 'Origin');
    // Once per process, to check `STOREFRONT_TRUSTED_PROXY_HOPS`. A count, no addresses.
    if (!forwardingLogged && c.req.method !== 'OPTIONS') {
      forwardingLogged = true;
      const forwardedForEntries = (c.req.header('x-forwarded-for') ?? '')
        .split(',')
        .filter((entry) => entry.trim()).length;
      deps.logger.info({ forwardedForEntries }, 'storefront_forwarding_headers');
    }
    const isKnownOrigin = async () =>
      origin !== undefined && (await deps.authenticateStorefront.isOriginAllowed(origin));

    if (c.req.method === 'OPTIONS') {
      if (!origin || !(await isKnownOrigin())) {
        return c.body(null, 403);
      }
      allow(c, origin);
      c.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      c.header(
        'Access-Control-Allow-Headers',
        `Content-Type, Idempotency-Key, ${STOREFRONT_KEY_HEADER}`,
      );
      c.header('Access-Control-Max-Age', '600');
      return c.body(null, 204);
    }

    let context: StorefrontContext;
    try {
      limit(c, scope, 'ip', clientIp ?? 'unknown');
      context = await deps.authenticateStorefront.execute({
        key: c.req.header(STOREFRONT_KEY_HEADER),
        origin,
      });
    } catch (error) {
      // Lets the website read the error code. A foreign origin learns nothing.
      const forbidden = (error as { code?: string }).code === 'STOREFRONT_ORIGIN_FORBIDDEN';
      if (origin && !forbidden && (await isKnownOrigin())) {
        allow(c, origin);
      }
      throw error;
    }
    // `execute` accepted it, so it is one of the channel's origins.
    allow(c, origin as string);
    // Checkout counts against the key only after Turnstile, so a script holding the public key
    // cannot use up every shopper's allowance.
    if (scope === 'catalogue') {
      limit(c, scope, 'key', context.channel.id);
    }
    c.set('storefront', context);
    c.set('clientIp', clientIp);
    await next();
  });

  router.use(
    CHECKOUT_PATH,
    bodyLimit({
      maxSize: MAX_CHECKOUT_BYTES,
      onError: () => {
        throw new PayloadTooLargeError();
      },
    }),
  );

  router.openapi(catalogRoute, async (c) =>
    c.json(await deps.getStorefrontCatalog.execute(c.get('storefront')), 200),
  );

  router.openapi(listProductsRoute, async (c) =>
    c.json(
      await deps.listStorefrontProducts.execute(c.get('storefront'), c.req.valid('query')),
      200,
    ),
  );

  router.openapi(getProductRoute, async (c) =>
    c.json(
      await deps.getStorefrontProduct.execute(c.get('storefront'), c.req.valid('param').productId),
      200,
    ),
  );

  router.openapi(checkoutRoute, async (c) => {
    const order = await deps.storefrontCheckout.execute({
      context: c.get('storefront'),
      idempotencyKey: c.req.valid('header')['idempotency-key'],
      request: c.req.valid('json'),
      clientIp: c.get('clientIp'),
      admit: () => limit(c, 'checkout', 'key', c.get('storefront').channel.id),
    });
    return c.json(order, 201);
  });

  return router;
}
