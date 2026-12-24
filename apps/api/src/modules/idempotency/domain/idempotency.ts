import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { OfficeId, TenantId } from '../../authz/index.js';

export interface IdempotencyOfficeRef {
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}

/** One request a client may send again. */
export interface IdempotentRequest {
  readonly office: IdempotencyOfficeRef;
  /** The stored key: the client's key plus whatever keeps it apart from other uses. */
  readonly key: string;
  /** Tells a retry from a different request sent with the same key. */
  readonly requestHash: string;
}

export interface StoredResponse {
  readonly requestHash: string;
  readonly responseBody: unknown;
}

export interface IdempotencyRepositoryPort {
  /**
   * Takes the key for this transaction and returns null, or returns what an earlier committed
   * request stored. Waits for a request that is still running with the same key.
   */
  claim(request: IdempotentRequest, tx: TransactionContext): Promise<StoredResponse | null>;
  /** What a committed request stored under the key, without taking it. */
  find(office: IdempotencyOfficeRef, key: string): Promise<StoredResponse | null>;
  save(request: IdempotentRequest, body: unknown, tx: TransactionContext): Promise<void>;
}
