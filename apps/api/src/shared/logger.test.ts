import { DrizzleQueryError } from 'drizzle-orm';
import { DatabaseError } from 'pg';
import { describe, expect, it } from 'vitest';
import { InternalServerError } from './errors.js';
import { createLogger } from './logger.js';

const PII = 'rahim-01711000000';
/** Values may hold newlines, even ones that look like stack frames. */
const HOSTILE = `${PII}\n    at ${PII} (file.js:1:1)`;

function capture() {
  const lines: string[] = [];
  const logger = createLogger(
    { NODE_ENV: 'development', LOG_LEVEL: 'info' },
    { write: (line) => void lines.push(line) },
  );
  const entry = () => {
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(PII);
    return JSON.parse(lines[0] as string);
  };
  return { logger, entry, lines };
}

function queryError() {
  const cause = new DatabaseError(`invalid input syntax for type uuid: "${HOSTILE}"`, 0, 'error');
  Object.assign(cause, {
    code: '22P02',
    detail: `Key (name)=(${PII}) already exists.`,
    where: PII,
  });
  return new DrizzleQueryError('select $1', [HOSTILE], cause);
}

describe('createLogger with database errors', () => {
  it('logs type, SQLSTATE and stack frames only', () => {
    const { logger, entry } = capture();
    logger.error({ requestId: 'r1', err: queryError() }, 'unhandled_api_error');

    const { err, requestId, msg } = entry();
    expect({ requestId, msg }).toEqual({ requestId: 'r1', msg: 'unhandled_api_error' });
    expect(err).toMatchObject({ type: 'DrizzleQueryError', cause: { code: '22P02' } });
    expect(err.stack).toMatch(/^\s+at .*logger\.test\.ts/);
    expect(Object.keys(err.cause).sort()).toEqual(['code', 'stack', 'type']);
  });

  it('covers a database error wrapped in another error', () => {
    const { logger, entry } = capture();
    const cause = queryError();
    const err = new InternalServerError(`Save failed: ${cause.message}`, cause);
    logger.error({ err }, err.message);

    expect(entry()).toMatchObject({
      msg: 'database_error',
      err: { type: 'InternalServerError', cause: { type: 'DrizzleQueryError' } },
    });
  });

  it.each([
    ['an error alone', (log: ReturnType<typeof capture>['logger']) => log.error(queryError())],
    ['an object with no message', (log) => log.error({ err: queryError() })],
    ['a message from a library', (log) => log.error(queryError().message)],
    ['an error as the message', (log) => log.error({ module: 'x' }, queryError() as never)],
    ['nested library args', (log) => log.error({ args: [{ error: queryError() }] }, 'failed')],
    ['library args', (log) => log.error({ args: [queryError()] }, 'Failed to create user')],
  ] satisfies [string, (log: ReturnType<typeof capture>['logger']) => void][])(
    'drops the values from %s',
    (_name, write) => {
      const { logger, entry } = capture();
      write(logger);
      entry();
    },
  );

  it('leaves other errors as they were', () => {
    const { logger, lines } = capture();
    logger.error({ err: new Error('smtp is down') }, 'mail_failed');

    expect(JSON.parse(lines[0] as string)).toMatchObject({
      msg: 'mail_failed',
      err: { type: 'Error', message: 'smtp is down' },
    });
  });
});
