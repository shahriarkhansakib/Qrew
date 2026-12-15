import type { ErrorEvent } from '@sentry/node';
import { DrizzleQueryError } from 'drizzle-orm';
import { DatabaseError } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  sanitizeErrorForTracking,
  scrubErrorEvent,
  scrubSensitiveValue,
} from './error-scrubber.js';

const BEARER_SENTINEL = 'Bearer super-secret-jwt';
const COOKIE_SENTINEL = 'session_cookie_value_123';
const PASSWORD_SENTINEL = 'MyPassword!2026';
const TOKEN_SENTINEL = 'tok_live_999';
const SECRET_SENTINEL = 'proxy_secret_xyz';
const SF_KEY_SENTINEL = 'sf_key_abc';
const PII_SENTINEL = 'rahim-01711000000';

const SECRET_SENTINELS = [
  BEARER_SENTINEL,
  COOKIE_SENTINEL,
  PASSWORD_SENTINEL,
  TOKEN_SENTINEL,
  SECRET_SENTINEL,
  SF_KEY_SENTINEL,
  PII_SENTINEL,
];

function makeQueryError(): DrizzleQueryError {
  const cause = new DatabaseError(
    `invalid input syntax for type uuid: "${PII_SENTINEL}"`,
    0,
    'error',
  );
  Object.assign(cause, {
    code: '22P02',
    table: 'products',
    constraint: 'products_pkey',
    detail: `Key (name)=(${PII_SENTINEL}) already exists.`,
    where: PII_SENTINEL,
  });
  return new DrizzleQueryError('select * from products where name = $1', [PII_SENTINEL], cause);
}

describe('error-scrubber', () => {
  describe('happy', () => {
    it('removes sensitive keys (case-insensitive, nested, arrays) and preserves safe diagnostics', () => {
      const event: ErrorEvent = {
        type: undefined,
        message: 'Order failed',
        request: {
          url: 'https://api.qrew.local/api/v1/orders?token=tok_live_999',
          method: 'POST',
          headers: {
            authorization: BEARER_SENTINEL,
            cookie: COOKIE_SENTINEL,
            'x-qrew-proxy-secret': SECRET_SENTINEL,
          },
          cookies: { sid: COOKIE_SENTINEL },
          data: { password: PASSWORD_SENTINEL },
          query_string: 'token=tok_live_999',
        },
        user: { id: 'user-1', email: 'owner@shop.test' },
        breadcrumbs: [{ message: `Bearer ${TOKEN_SENTINEL}` }],
        tags: {
          requestId: 'req-123',
          route: '/api/v1/tenants/:tenantId/orders',
          Authorization: BEARER_SENTINEL,
          'X-Qrew-Storefront-Key': SF_KEY_SENTINEL,
        },
        extra: {
          password: PASSWORD_SENTINEL,
          nested: {
            passwordHash: PASSWORD_SENTINEL,
            accessToken: TOKEN_SENTINEL,
            refreshToken: TOKEN_SENTINEL,
            twoFactorSecret: SECRET_SENTINEL,
            items: [{ cookie: COOKIE_SENTINEL, safeId: 'item-1' }],
          },
          tenantId: 'tenant-1',
          officeId: 'office-1',
        },
        contexts: {
          diagnostic: {
            requestId: 'req-123',
            route: '/api/v1/tenants/:tenantId/orders',
            method: 'POST',
            statusCode: 500,
            secret: SECRET_SENTINEL,
          },
        },
      };

      const scrubbed = scrubErrorEvent(event);
      expect(scrubbed).not.toBeNull();
      expect(scrubbed?.request).toBeUndefined();
      expect(scrubbed?.user).toBeUndefined();
      expect(scrubbed?.breadcrumbs).toBeUndefined();
      expect(scrubbed?.tags).toEqual({
        requestId: 'req-123',
        route: '/api/v1/tenants/:tenantId/orders',
      });
      expect(scrubbed?.extra).toEqual({
        nested: { items: [{ safeId: 'item-1' }] },
        tenantId: 'tenant-1',
        officeId: 'office-1',
      });
      expect(scrubbed?.contexts?.diagnostic).toEqual({
        requestId: 'req-123',
        route: '/api/v1/tenants/:tenantId/orders',
        method: 'POST',
        statusCode: 500,
      });

      const serialized = JSON.stringify(scrubbed);
      for (const sentinel of SECRET_SENTINELS) {
        expect(serialized).not.toContain(sentinel);
      }
    });

    it('sanitizes DrizzleQueryError, DatabaseError, wrapped errors, and AggregateError', () => {
      const dbErr = makeQueryError();
      const wrapped = new Error(`Save failed: ${dbErr.message}`, { cause: dbErr });
      const agg = new AggregateError([dbErr], 'Multiple failures');

      for (const err of [dbErr, wrapped, agg]) {
        const safe = sanitizeErrorForTracking(err);
        expect(safe.message).toBe('database_error');
        expect(safe.stack).not.toContain(SECRET_SENTINELS[6]);

        const scrubbed = scrubErrorEvent(
          {
            type: undefined,
            exception: {
              values: [
                {
                  type: safe.name,
                  value: safe.message,
                  stacktrace: {
                    frames: [{ filename: 'app.ts', vars: { secret: SECRET_SENTINELS[4] } }],
                  },
                },
              ],
            },
          },
          { originalException: err },
        );

        expect(scrubbed?.exception?.values?.[0]?.value).toBe('database_error');
        expect(scrubbed?.exception?.values?.[0]?.stacktrace?.frames?.[0]?.vars).toBeUndefined();
        const serialized = JSON.stringify(scrubbed);
        expect(serialized).not.toContain(SECRET_SENTINELS[6]);
        expect(serialized).not.toContain(SECRET_SENTINELS[4]);
      }
    });
  });

  describe('edge', () => {
    it('handles circular references and excessive nesting safely', () => {
      const circular: Record<string, unknown> = { ok: 'yes', token: SECRET_SENTINELS[3] };
      circular.self = circular;

      let deep: Record<string, unknown> = { leaf: 'value', secret: SECRET_SENTINELS[4] };
      for (let i = 0; i < 12; i++) {
        deep = { next: deep };
      }

      const scrubbed = scrubSensitiveValue({ circular, deep }) as Record<string, unknown>;
      expect((scrubbed.circular as Record<string, unknown>).self).toBe('[CIRCULAR]');
      expect((scrubbed.circular as Record<string, unknown>).token).toBeUndefined();
      const serialized = JSON.stringify(scrubbed);
      expect(serialized).toContain('[MAX_DEPTH]');
      expect(serialized).not.toContain(SECRET_SENTINELS[3]);
      expect(serialized).not.toContain(SECRET_SENTINELS[4]);
    });

    it('scrubs inline bearer tokens and query strings from exception messages', () => {
      const err = new Error(
        `Request failed with Bearer ${SECRET_SENTINELS[3]} at /reset?token=${SECRET_SENTINELS[3]}`,
      );
      const safe = sanitizeErrorForTracking(err);
      expect(safe.message).not.toContain(SECRET_SENTINELS[3]);
      expect(safe.message).toContain('Bearer [REDACTED]');
      expect(safe.message).toContain('?[REDACTED]');
    });
  });

  describe('error', () => {
    it('drops the event when sanitization throws', () => {
      const hostileEvent = {
        type: undefined,
        get extra(): Record<string, unknown> {
          throw new Error('getter failure');
        },
      } as unknown as ErrorEvent;

      expect(scrubErrorEvent(hostileEvent)).toBeNull();
    });
  });
});
