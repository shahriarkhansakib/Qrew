# `src/shared` — Agent Guide

Small pieces that every module of the API uses. Nothing here knows a business rule.

## What

- **Errors and logs:** [errors.ts](errors.ts) (`AppError` and its subclasses), [logger.ts](logger.ts) (Pino with redaction), [log-serializers.ts](log-serializers.ts) (what may be logged of an error), [error-tracker.ts](error-tracker.ts) and [error-scrubber.ts](error-scrubber.ts) (Sentry, off without `SENTRY_DSN`).
- **Transactions and audit:** [unit-of-work.ts](unit-of-work.ts) and [audit.ts](audit.ts) are ports; `src/db` implements both.
- **Requests:** [request-cache.ts](request-cache.ts) (load once per request), [rate-limiter.ts](rate-limiter.ts) (fixed window, in memory), [reject-nul-characters.ts](reject-nul-characters.ts), [openapi.ts](openapi.ts) (turns a Zod failure into `422 VALIDATION_ERROR`).
- **Outside services:** [email-port.ts](email-port.ts) (SMTP or Brevo, and a spy for tests) and [object-storage-port.ts](object-storage-port.ts) (the browser uploads straight to the bucket).
- **After the answer:** [background-tasks.ts](background-tasks.ts) runs work whose result the caller must not learn; `idle()` waits for it in tests.
- **Retention:** [data-retention.ts](data-retention.ts) removes records that were kept long enough, once a day. The periods are constants there.
- **Values:** [env.ts](env.ts) (the API reads its settings here, never from `process.env` elsewhere), [id.ts](id.ts) (UUIDv7), [timezone.ts](timezone.ts), [group-totals.ts](group-totals.ts) (the shape of a list's totals per group and currency).

## How

- `env.ts` checks every variable at startup and refuses a half-filled group, so a bad deploy fails at once.
- Pass `TransactionContext` through; only repositories open it. A use case that changes several rows, or a row and its audit entry, runs in one `unitOfWork.execute`.
- Log an error object as `{ err }`. In a message of your own, name types and codes only.

## Why

- A database or mail error can repeat the values it was given, so messages are never logged for them.
- UUIDv7 ids sort by time, which keeps indexes compact.

## Guardrails

- Code with a business rule belongs in a module. Never import a module here.
- No secret, token, address or personal value in a log line or an error message.
