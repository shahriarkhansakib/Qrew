/**
 * Database errors carry query values: Drizzle puts the params in the message, the stack header and
 * `params`, and PostgreSQL repeats them in messages and `detail`. So a database error is logged
 * from an allowlist of parts that name code and schema only, never from its message.
 */
import { DrizzleQueryError } from 'drizzle-orm';
import { DatabaseError } from 'pg';
import pino from 'pino';

const MAX_DEPTH = 8;

function linkedErrors(error: Error): unknown[] {
  return [error.cause, ...(error instanceof AggregateError ? error.errors : [])];
}

/** True when the error, or anything it wraps, came from a query. */
export function isDatabaseError(error: unknown, depth = 0): boolean {
  if (!(error instanceof Error) || depth > MAX_DEPTH) return false;
  if (error instanceof DrizzleQueryError || error instanceof DatabaseError) return true;
  return linkedErrors(error).some((linked) => isDatabaseError(linked, depth + 1));
}

/** The `at …` lines only. The header above them repeats the message, which may span lines. */
function stackFrames({ stack, message }: Error): string | undefined {
  if (!stack) return undefined;
  const messageStart = stack.indexOf(message);
  if (messageStart === -1) return undefined;
  return stack
    .slice(messageStart + message.length)
    .split('\n')
    .filter((line) => /^\s+at /.test(line))
    .join('\n');
}

/** A SQLSTATE (`23505`) or a Node error code (`ECONNREFUSED`). */
function errorCode(error: Error): string | undefined {
  const { code } = error as { code?: unknown };
  return typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : undefined;
}

/** Everything about an error that is safe to log: types, codes, schema names and stack, no message. */
export function safeParts(error: unknown, depth = 0): Record<string, unknown> | undefined {
  if (!(error instanceof Error) || depth > MAX_DEPTH) return undefined;
  const { severity, schema, table, column, constraint, routine } =
    error instanceof DatabaseError ? error : ({} as Partial<DatabaseError>);
  return {
    type: error.constructor.name,
    code: errorCode(error),
    severity,
    schema,
    table,
    column,
    constraint,
    routine,
    stack: stackFrames(error),
    cause: safeParts(error.cause, depth + 1),
    errors:
      error instanceof AggregateError
        ? error.errors.map((inner) => safeParts(inner, depth + 1))
        : undefined,
  };
}

/** Other errors keep pino's standard serialization. */
export function serializeError(error: unknown): unknown {
  return isDatabaseError(error) ? safeParts(error) : pino.stdSerializers.err(error as Error);
}

/** For errors nested in lists and plain objects, such as the `args` of a library's logger. */
export function serializeArgs(value: unknown, depth = 0): unknown {
  if (isDatabaseError(value)) return safeParts(value);
  if (depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((item) => serializeArgs(item, depth + 1));
  if (value === null || typeof value !== 'object') return value;
  if (Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, serializeArgs(item, depth + 1)]),
  );
}

/**
 * The message to log in place of one that may repeat query values: pino copies `err.message` when a
 * call has none, and libraries pass it on as the message. Returns `undefined` to keep the call's own.
 */
export function safeLogMessage(first: unknown, message: unknown): string | undefined {
  const error = first instanceof Error ? first : (first as { err?: unknown } | null)?.err;
  const text = typeof first === 'string' ? first : message;
  const repeatsError =
    error instanceof Error &&
    isDatabaseError(error) &&
    (text === undefined || text === error.message);
  const holdsQuery = typeof text === 'string' && text.includes('Failed query:');
  return repeatsError || holdsQuery ? 'database_error' : undefined;
}
