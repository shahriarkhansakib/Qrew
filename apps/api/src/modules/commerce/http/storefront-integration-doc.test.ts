import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface DocClientModule {
  StorefrontError: new (
    status: number,
    code: string,
    message: string,
    details?: { field?: string; message: string }[],
    retryAfterSeconds?: number,
  ) => Error & {
    status: number;
    code: string;
    details: { field?: string; message: string }[];
    retryAfterSeconds?: number;
  };
  createStorefront: (
    baseUrl: string,
    key: string,
  ) => {
    catalog: () => Promise<unknown>;
    products: (query?: {
      category?: string;
      q?: string;
      cursor?: string;
      limit?: number;
    }) => Promise<unknown>;
    product: (id: string) => Promise<unknown>;
    checkout: (input: Record<string, unknown>, idempotencyKey: string) => Promise<unknown>;
  };
  formatPrice: (minor: number, currency: string) => string;
}

function loadDocClient(): DocClientModule {
  const docPath = path.resolve(
    import.meta.dirname,
    '../../../../../../docs/storefront-integration.md',
  );
  const markdown = readFileSync(docPath, 'utf8');
  const match = markdown.match(/## 3\. Client[\s\S]*?```ts\r?\n([\s\S]*?)\r?\n```/);
  const source = match?.[1];
  if (!source) {
    throw new Error('Could not find TypeScript client block under "## 3. Client"');
  }

  const transpiled = ts.transpileModule(source, {
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });

  const diagnostics = transpiled.diagnostics ?? [];
  if (diagnostics.length > 0) {
    const formatted = diagnostics.map((d) => String(d.messageText)).join('\n');
    throw new Error(`TypeScript transpilation failed:\n${formatted}`);
  }

  // Load the transpiled ESM code via data URL so the test executes the exact doc snippet.
  const dataUrl = `data:text/javascript;base64,${Buffer.from(transpiled.outputText).toString('base64')}`;
  return import(/* @vite-ignore */ dataUrl) as unknown as DocClientModule;
}

const docModulePromise = Promise.resolve(loadDocClient());

describe('docs/storefront-integration.md client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('happy paths', () => {
    it('fetches catalog, products with filtered query params, single product, and checkout', async () => {
      const { createStorefront, formatPrice } = await docModulePromise;
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ storeName: 'Test', currency: 'BDT', categories: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ items: [], nextCursor: null }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 'prod/1', name: 'Tea' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              orderNumber: 1,
              status: 'pending',
              totalMinor: 25000,
              currency: 'BDT',
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      vi.stubGlobal('fetch', fetchMock);

      const client = createStorefront('https://api.example.com/api/storefront/v1', 'pk_live_123');

      await expect(client.catalog()).resolves.toEqual({
        storeName: 'Test',
        currency: 'BDT',
        categories: [],
      });
      await client.products({ category: 'tea', q: '', cursor: undefined, limit: 12 });
      await client.product('prod/1');
      await expect(client.checkout({ lines: [] }, 'idem-1')).resolves.toEqual({
        orderNumber: 1,
        status: 'pending',
        totalMinor: 25000,
        currency: 'BDT',
      });

      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        'https://api.example.com/api/storefront/v1/catalog',
        expect.objectContaining({
          credentials: 'omit',
          headers: expect.objectContaining({ 'X-Qrew-Storefront-Key': 'pk_live_123' }),
        }),
      );
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        'https://api.example.com/api/storefront/v1/catalog/products?category=tea&limit=12',
        expect.anything(),
      );
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        'https://api.example.com/api/storefront/v1/catalog/products/prod%2F1',
        expect.anything(),
      );
      expect(fetchMock).toHaveBeenNthCalledWith(
        4,
        'https://api.example.com/api/storefront/v1/checkout',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            'Idempotency-Key': 'idem-1',
            'X-Qrew-Storefront-Key': 'pk_live_123',
          }),
        }),
      );
      expect(formatPrice(25000, 'BDT')).toContain('250');
    });
  });

  describe('error handling', () => {
    it('throws StorefrontError for structured JSON API errors', async () => {
      const { createStorefront, StorefrontError } = await docModulePromise;
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              error: {
                code: 'VALIDATION_ERROR',
                message: 'Invalid phone number',
                details: [{ field: 'customer.phone', message: 'Invalid phone' }],
              },
            }),
            { status: 422, headers: { 'Content-Type': 'application/json' } },
          ),
        ),
      );

      const client = createStorefront('https://api.example.com/api/storefront/v1', 'pk_live_123');

      try {
        await client.catalog();
        expect.unreachable('Expected StorefrontError');
      } catch (err) {
        expect(err).toBeInstanceOf(StorefrontError);
        const sfErr = err as InstanceType<typeof StorefrontError>;
        expect(sfErr.status).toBe(422);
        expect(sfErr.code).toBe('VALIDATION_ERROR');
        expect(sfErr.message).toBe('Invalid phone number');
        expect(sfErr.details).toEqual([{ field: 'customer.phone', message: 'Invalid phone' }]);
        expect(sfErr.retryAfterSeconds).toBeUndefined();
      }
    });

    it('exposes retryAfterSeconds on RATE_LIMITED from numeric Retry-After', async () => {
      const { createStorefront, StorefrontError } = await docModulePromise;
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              error: { code: 'RATE_LIMITED', message: 'Too many requests' },
            }),
            {
              status: 429,
              headers: { 'Content-Type': 'application/json', 'Retry-After': '45' },
            },
          ),
        ),
      );

      const client = createStorefront('https://api.example.com/api/storefront/v1', 'pk_live_123');

      try {
        await client.catalog();
        expect.unreachable('Expected StorefrontError');
      } catch (err) {
        expect(err).toBeInstanceOf(StorefrontError);
        const sfErr = err as InstanceType<typeof StorefrontError>;
        expect(sfErr.status).toBe(429);
        expect(sfErr.code).toBe('RATE_LIMITED');
        expect(sfErr.retryAfterSeconds).toBe(45);
      }
    });

    it('exposes retryAfterSeconds on RATE_LIMITED from HTTP-date Retry-After', async () => {
      const { createStorefront, StorefrontError } = await docModulePromise;
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              error: { code: 'RATE_LIMITED', message: 'Too many requests' },
            }),
            {
              status: 429,
              headers: {
                'Content-Type': 'application/json',
                'Retry-After': 'Thu, 01 Jan 2026 00:00:30 GMT',
              },
            },
          ),
        ),
      );

      const client = createStorefront('https://api.example.com/api/storefront/v1', 'pk_live_123');

      try {
        await client.catalog();
        expect.unreachable('Expected StorefrontError');
      } catch (err) {
        expect(err).toBeInstanceOf(StorefrontError);
        const sfErr = err as InstanceType<typeof StorefrontError>;
        expect(sfErr.status).toBe(429);
        expect(sfErr.code).toBe('RATE_LIMITED');
        expect(sfErr.retryAfterSeconds).toBe(30);
      }
    });

    it('throws StorefrontError with UNEXPECTED_RESPONSE for HTML 502 error page', async () => {
      const { createStorefront, StorefrontError } = await docModulePromise;
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response('<html><body><h1>502 Bad Gateway</h1></body></html>', {
            status: 502,
            statusText: 'Bad Gateway',
            headers: { 'Content-Type': 'text/html' },
          }),
        ),
      );

      const client = createStorefront('https://api.example.com/api/storefront/v1', 'pk_live_123');

      try {
        await client.catalog();
        expect.unreachable('Expected StorefrontError');
      } catch (err) {
        expect(err).toBeInstanceOf(StorefrontError);
        expect(err).not.toBeInstanceOf(SyntaxError);
        const sfErr = err as InstanceType<typeof StorefrontError>;
        expect(sfErr.status).toBe(502);
        expect(sfErr.code).toBe('UNEXPECTED_RESPONSE');
        expect(sfErr.message).toBe('Bad Gateway');
      }
    });

    it('throws StorefrontError with UNEXPECTED_RESPONSE for empty 503 body', async () => {
      const { createStorefront, StorefrontError } = await docModulePromise;
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response('', {
            status: 503,
            statusText: 'Service Unavailable',
          }),
        ),
      );

      const client = createStorefront('https://api.example.com/api/storefront/v1', 'pk_live_123');

      try {
        await client.catalog();
        expect.unreachable('Expected StorefrontError');
      } catch (err) {
        expect(err).toBeInstanceOf(StorefrontError);
        const sfErr = err as InstanceType<typeof StorefrontError>;
        expect(sfErr.status).toBe(503);
        expect(sfErr.code).toBe('UNEXPECTED_RESPONSE');
        expect(sfErr.message).toBe('Service Unavailable');
      }
    });

    it.each([
      { name: 'missing error field', body: { message: 'oops' } },
      { name: 'null error field', body: { error: null } },
      { name: 'non-string error code', body: { error: { code: 123, message: 'bad' } } },
    ])(
      'throws StorefrontError with UNEXPECTED_RESPONSE for malformed JSON error ($name)',
      async ({ body }) => {
        const { createStorefront, StorefrontError } = await docModulePromise;
        vi.stubGlobal(
          'fetch',
          vi.fn().mockResolvedValue(
            new Response(JSON.stringify(body), {
              status: 500,
              statusText: 'Internal Server Error',
              headers: { 'Content-Type': 'application/json' },
            }),
          ),
        );

        const client = createStorefront('https://api.example.com/api/storefront/v1', 'pk_live_123');

        try {
          await client.catalog();
          expect.unreachable('Expected StorefrontError');
        } catch (err) {
          expect(err).toBeInstanceOf(StorefrontError);
          expect(err).not.toBeInstanceOf(TypeError);
          const sfErr = err as InstanceType<typeof StorefrontError>;
          expect(sfErr.status).toBe(500);
          expect(sfErr.code).toBe('UNEXPECTED_RESPONSE');
        }
      },
    );

    it('preserves retryAfterSeconds on non-JSON 503 response with Retry-After', async () => {
      const { createStorefront, StorefrontError } = await docModulePromise;
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response('Service Unavailable', {
            status: 503,
            statusText: 'Service Unavailable',
            headers: { 'Retry-After': '10' },
          }),
        ),
      );

      const client = createStorefront('https://api.example.com/api/storefront/v1', 'pk_live_123');

      try {
        await client.catalog();
        expect.unreachable('Expected StorefrontError');
      } catch (err) {
        expect(err).toBeInstanceOf(StorefrontError);
        const sfErr = err as InstanceType<typeof StorefrontError>;
        expect(sfErr.status).toBe(503);
        expect(sfErr.code).toBe('UNEXPECTED_RESPONSE');
        expect(sfErr.retryAfterSeconds).toBe(10);
      }
    });
  });

  describe('edge cases', () => {
    it('throws StorefrontError when a 200 OK response has non-JSON or empty body', async () => {
      const { createStorefront, StorefrontError } = await docModulePromise;
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(
            new Response('<html>Unexpected</html>', {
              status: 200,
              headers: { 'Content-Type': 'text/html' },
            }),
          )
          .mockResolvedValueOnce(new Response('', { status: 200 })),
      );

      const client = createStorefront('https://api.example.com/api/storefront/v1', 'pk_live_123');

      await expect(client.catalog()).rejects.toMatchObject({
        name: 'StorefrontError',
        status: 200,
        code: 'UNEXPECTED_RESPONSE',
      });
      await expect(client.catalog()).rejects.toBeInstanceOf(StorefrontError);
    });

    it('ignores invalid Retry-After header values instead of returning NaN', async () => {
      const { createStorefront, StorefrontError } = await docModulePromise;
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              error: { code: 'RATE_LIMITED', message: 'Slow down' },
            }),
            {
              status: 429,
              headers: { 'Content-Type': 'application/json', 'Retry-After': 'invalid' },
            },
          ),
        ),
      );

      const client = createStorefront('https://api.example.com/api/storefront/v1', 'pk_live_123');

      try {
        await client.catalog();
        expect.unreachable('Expected StorefrontError');
      } catch (err) {
        expect(err).toBeInstanceOf(StorefrontError);
        const sfErr = err as InstanceType<typeof StorefrontError>;
        expect(sfErr.retryAfterSeconds).toBeUndefined();
      }
    });

    it('rethrows the original error when fetch itself rejects', async () => {
      const { createStorefront, StorefrontError } = await docModulePromise;
      const networkError = new TypeError('Failed to fetch');
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(networkError));

      const client = createStorefront('https://api.example.com/api/storefront/v1', 'pk_live_123');

      try {
        await client.catalog();
        expect.unreachable('Expected network error');
      } catch (err) {
        expect(err).toBe(networkError);
        expect(err).not.toBeInstanceOf(StorefrontError);
      }
    });
  });
});
