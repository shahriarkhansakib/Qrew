import pino, { type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import type { AppEnv } from './env.js';
import {
  isDatabaseError,
  safeLogMessage,
  serializeArgs,
  serializeError,
} from './log-serializers.js';

export type AppLogger = Logger;

export function createLogger(
  env: Pick<AppEnv, 'NODE_ENV' | 'LOG_LEVEL'>,
  destination?: DestinationStream,
): AppLogger {
  const options: LoggerOptions = {
    level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
    redact: {
      paths: [
        'req.headers.cookie',
        'req.headers.authorization',
        'headers.cookie',
        'headers.authorization',
        'req.headers["x-qrew-proxy-secret"]',
        'headers["x-qrew-proxy-secret"]',
        '*.password',
        '*.passwordHash',
        '*.token',
        '*.secret',
        '*.accessToken',
        '*.refreshToken',
        '*.idToken',
        '*.twoFactorSecret',
        '*.backupCodes',
        'password',
        'token',
        'secret',
      ],
      censor: '[REDACTED]',
    },
    serializers: { err: serializeError, args: (args: unknown) => serializeArgs(args) },
    hooks: {
      logMethod(args, method) {
        const [first, message] = args as unknown[];
        // A library may pass the error itself as the message, which pino would write out whole.
        if (message instanceof Error && isDatabaseError(message)) {
          return method.call(this, { ...(first as object), err: message }, 'database_error');
        }
        const safeMessage = safeLogMessage(first, message);
        if (safeMessage === undefined) return method.apply(this, args);
        const bindings = typeof first === 'string' ? {} : (first as object);
        return method.call(this, bindings, safeMessage);
      },
    },
  };
  return destination ? pino(options, destination) : pino(options);
}
