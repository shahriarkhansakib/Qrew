import { createHash } from 'node:crypto';
import { ConflictError } from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type {
  IdempotencyOfficeRef,
  IdempotencyRepositoryPort,
  IdempotentRequest,
  StoredResponse,
} from '../domain/idempotency.js';

/** Hash a parsed body: its keys are in schema order, so equal bodies hash equally. */
export function hashRequest(request: unknown): string {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex');
}

/** The part of an office decision that says who is asking, and where. */
export interface IdempotentActor {
  readonly scope: IdempotencyOfficeRef;
  readonly actorMembershipId: string | null;
  readonly actorUserId: string | null;
}

/**
 * A request whose key belongs to one person and one operation, or null without a key. `target` is
 * everything that makes two requests the same: the body and the ids from the path. A client's key
 * can't hold a space, so no key can reach into another person's or operation's.
 */
export function personalRequest(
  actor: IdempotentActor,
  operation: string,
  key: string | undefined,
  target: unknown,
): IdempotentRequest | null {
  if (!key) {
    return null;
  }
  const person = actor.actorMembershipId ?? `user:${actor.actorUserId}`;
  return {
    office: actor.scope,
    key: `${operation} ${person} ${key}`,
    requestHash: hashRequest(target),
  };
}

function replayed<T>(earlier: StoredResponse, request: IdempotentRequest): T {
  if (earlier.requestHash !== request.requestHash) {
    throw new ConflictError(
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used for a different request',
    );
  }
  return earlier.responseBody as T;
}

/** Runs a write at most once per key, and answers a retry with the first answer. */
export class IdempotentWrites {
  constructor(
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly keys: IdempotencyRepositoryPort,
  ) {}

  /**
   * The key is taken first, in the same transaction as the write, so a write that fails leaves the
   * key free. `write` returns the response body, which must survive JSON unchanged (no dates).
   * Everything in `write` must use `tx`: waiting retries hold connections, so a read outside it
   * can find the pool empty. Without a request it is a plain transaction.
   */
  execute<T>(
    request: IdempotentRequest | null,
    write: (tx: TransactionContext) => Promise<T>,
  ): Promise<T> {
    return this.unitOfWork.execute(async (tx) => {
      if (!request) {
        return write(tx);
      }
      const earlier = await this.keys.claim(request, tx);
      if (earlier) {
        return replayed<T>(earlier, request);
      }
      const response = await write(tx);
      await this.keys.save(request, response, tx);
      return response;
    });
  }

  /** The answer an earlier request with this key got, or null. */
  async findReplay<T>(request: IdempotentRequest): Promise<T | null> {
    const earlier = await this.keys.find(request.office, request.key);
    return earlier ? replayed<T>(earlier, request) : null;
  }
}
