import type { ErrorEvent, EventHint } from '@sentry/node';
import { DatabaseError } from 'pg';
import { isDatabaseError } from './log-serializers.js';

const MAX_DEPTH = 8;

const EXACT_SENSITIVE_KEYS = new Set([
  'authorization',
  'cookie',
  'cookies',
  'password',
  'passwordhash',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'secret',
  'twofactorsecret',
  'backupcodes',
]);

const SENSITIVE_SUBSTRINGS = ['password', 'token', 'secret', 'cookie', 'authorization'];

/** True when an object key must be stripped before leaving the API process. */
export function isSensitiveKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (EXACT_SENSITIVE_KEYS.has(normalized)) return true;
  if (normalized.startsWith('x-qrew-')) return true;
  return SENSITIVE_SUBSTRINGS.some((part) => normalized.includes(part));
}

/** Recursively removes sensitive keys from objects and arrays, guarding depth and cycles. */
export function scrubSensitiveValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
  depth = 0,
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeErrorMessage(value);
  if (typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[MAX_DEPTH]';
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => scrubSensitiveValue(item, seen, depth + 1));
  }

  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return {
      type: value.name,
      message: isDatabaseError(value) ? 'database_error' : sanitizeErrorMessage(value.message),
    };
  }

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (isSensitiveKey(key)) continue;
    out[key] = scrubSensitiveValue(item, seen, depth + 1);
  }
  return out;
}

/** Strips inline bearer tokens, query strings, sensitive key=value pairs, and Drizzle SQL text. */
export function sanitizeErrorMessage(message: string): string {
  if (message.includes('Failed query:')) {
    return 'database_error';
  }
  return message
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\?[^\s#]*/g, '?[REDACTED]')
    .replace(
      /\b(authorization|cookie|cookies|password|passwordhash|token|accesstoken|refreshtoken|idtoken|secret|twofactorsecret|x-qrew-[a-z0-9-]+)\s*[:=]\s*([^\s,;]+)/gi,
      '$1=[REDACTED]',
    );
}

/** Keeps only `at …` stack frames so error headers cannot repeat sensitive message values. */
function safeStackFrames(error: Error): string | undefined {
  if (!error.stack) return undefined;
  const frames = error.stack
    .split('\n')
    .filter((line) => /^\s+at /.test(line))
    .join('\n');
  return frames.length > 0 ? frames : undefined;
}

function findDatabaseMetadata(error: unknown, depth = 0): Record<string, string> | undefined {
  if (!(error instanceof Error) || depth > MAX_DEPTH) return undefined;
  if (error instanceof DatabaseError) {
    const meta: Record<string, string> = {};
    if (typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)) {
      meta.code = error.code;
    }
    if (error.table) meta.table = error.table;
    if (error.constraint) meta.constraint = error.constraint;
    return Object.keys(meta).length > 0 ? meta : undefined;
  }
  if (error.cause) {
    const fromCause = findDatabaseMetadata(error.cause, depth + 1);
    if (fromCause) return fromCause;
  }
  if (error instanceof AggregateError) {
    for (const inner of error.errors) {
      const fromInner = findDatabaseMetadata(inner, depth + 1);
      if (fromInner) return fromInner;
    }
  }
  return undefined;
}

/**
 * Produces a safe Error instance for Sentry capture without mutating the original error.
 * Database errors lose their query/values and retain only type, safe stack frames, and SQLSTATE/table/constraint.
 */
export function sanitizeErrorForTracking(error: unknown, depth = 0): Error {
  if (!(error instanceof Error)) {
    const message = typeof error === 'string' ? sanitizeErrorMessage(error) : 'Non-Error exception';
    const synthetic = new Error(message);
    synthetic.name = 'NonErrorException';
    return synthetic;
  }

  if (isDatabaseError(error)) {
    const safeCause =
      depth < MAX_DEPTH && error.cause && isDatabaseError(error.cause)
        ? sanitizeErrorForTracking(error.cause, depth + 1)
        : undefined;
    const safe = new Error('database_error', safeCause ? { cause: safeCause } : undefined);
    safe.name = error.name;
    const frames = safeStackFrames(error);
    safe.stack = frames
      ? `${safe.name}: database_error\n${frames}`
      : `${safe.name}: database_error`;
    const meta = findDatabaseMetadata(error);
    if (meta) {
      Object.assign(safe, meta);
    }
    return safe;
  }

  const safeMessage = sanitizeErrorMessage(error.message);
  const safeCause =
    depth < MAX_DEPTH && error.cause ? sanitizeErrorForTracking(error.cause, depth + 1) : undefined;
  const safe = new Error(safeMessage, safeCause ? { cause: safeCause } : undefined);
  safe.name = error.name;
  const frames = safeStackFrames(error);
  safe.stack = frames ? `${safe.name}: ${safeMessage}\n${frames}` : `${safe.name}: ${safeMessage}`;
  return safe;
}

/**
 * Sentry `beforeSend` privacy boundary. Strips request/user/breadcrumb payloads and recursively
 * removes sensitive keys. Drops the event (`null`) if sanitization fails.
 */
export function scrubErrorEvent(event: ErrorEvent, hint?: EventHint): ErrorEvent | null {
  try {
    const originalIsDbError = isDatabaseError(hint?.originalException);
    const cleaned: ErrorEvent = { ...event };

    delete cleaned.request;
    delete cleaned.user;
    delete cleaned.breadcrumbs;

    if (typeof cleaned.message === 'string') {
      cleaned.message = originalIsDbError
        ? 'database_error'
        : sanitizeErrorMessage(cleaned.message);
    }

    if (cleaned.exception?.values) {
      cleaned.exception = {
        ...cleaned.exception,
        values: cleaned.exception.values.map((ex) => {
          const isDbEx =
            originalIsDbError ||
            ex.type === 'DrizzleQueryError' ||
            ex.type === 'DatabaseError' ||
            (typeof ex.value === 'string' && ex.value.includes('Failed query:'));

          const nextEx = { ...ex };
          if (typeof nextEx.value === 'string') {
            nextEx.value = isDbEx ? 'database_error' : sanitizeErrorMessage(nextEx.value);
          }
          if (nextEx.mechanism) {
            const { data: _dropped, ...restMechanism } = nextEx.mechanism;
            nextEx.mechanism = restMechanism;
          }
          if (nextEx.stacktrace?.frames) {
            nextEx.stacktrace = {
              ...nextEx.stacktrace,
              frames: nextEx.stacktrace.frames.map((frame) => {
                const { vars: _droppedVars, ...restFrame } = frame;
                return restFrame;
              }),
            };
          }
          return nextEx;
        }),
      };
    }

    if (cleaned.tags) {
      cleaned.tags = scrubSensitiveValue(cleaned.tags) as ErrorEvent['tags'];
    }
    if (cleaned.extra) {
      cleaned.extra = scrubSensitiveValue(cleaned.extra) as ErrorEvent['extra'];
    }
    if (cleaned.contexts) {
      cleaned.contexts = scrubSensitiveValue(cleaned.contexts) as ErrorEvent['contexts'];
    }

    return cleaned;
  } catch {
    return null;
  }
}
