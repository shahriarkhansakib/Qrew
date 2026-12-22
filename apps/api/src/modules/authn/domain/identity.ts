import type { TransactionContext } from '../../../shared/unit-of-work.js';

export type UserId = string & { readonly __brand: 'UserId' };
export type SessionId = string & { readonly __brand: 'SessionId' };

export function asUserId(value: string): UserId {
  return value as UserId;
}

export function asSessionId(value: string): SessionId {
  return value as SessionId;
}

/**
 * Minimal verified principal emitted by Authentication (Better Auth).
 * Contains zero authorization roles, tenant claims, or network telemetry.
 */
export interface AuthenticatedIdentity {
  readonly userId: UserId;
  readonly sessionId: SessionId;
  readonly email: string;
  readonly name: string;
  readonly emailVerified: boolean;
  readonly mfaEnabled: boolean;
}

export interface SessionResolverPort {
  resolveIdentity(headers: Headers): Promise<AuthenticatedIdentity | null>;
  requireIdentity(
    headers: Headers,
    options?: { readonly requireVerifiedEmail?: boolean },
  ): Promise<AuthenticatedIdentity>;
}

export interface PasswordHasherPort {
  hash(password: string): Promise<string>;
  verify(password: string, hash: string): Promise<boolean>;
  verifyOrDummy(password: string, hash: string | null | undefined): Promise<boolean>;
}

export interface AuthUserSummary {
  readonly id: UserId;
  readonly email: string;
  readonly name: string;
  readonly emailVerified: boolean;
  readonly mfaEnabled: boolean;
}

export interface AuthUserLookupPort {
  findByEmail(email: string, tx?: TransactionContext): Promise<AuthUserSummary | null>;
  findById(userId: UserId): Promise<AuthUserSummary | null>;
  findByIds(userIds: readonly UserId[]): Promise<ReadonlyMap<UserId, AuthUserSummary>>;
  provisionVerifiedCredentialUser(
    input: {
      readonly email: string;
      readonly name: string;
      readonly passwordHash: string;
    },
    tx?: TransactionContext,
  ): Promise<AuthUserSummary>;
  revokeAllSessionsForUser(userId: UserId): Promise<void>;
}

/** What the company sign-in page needs to know about a universal account. */
export interface AccountCredentials {
  readonly userId: UserId;
  readonly email: string;
  readonly name: string;
  readonly emailVerified: boolean;
  readonly twoFactorEnabled: boolean;
  /** `null` for an account without a password (Google only). */
  readonly passwordHash: string | null;
}

export type TwoFactorMethod = 'totp' | 'backup_code';

/**
 * Universal-account credentials for a sign-in that does not end in a Better Auth session. Any
 * session Better Auth creates on the way is deleted before the method returns.
 */
export interface AccountCredentialsPort {
  findCredentials(userId: UserId, tx?: TransactionContext): Promise<AccountCredentials | null>;
  /**
   * Call only after the password was verified. Returns the `set-cookie` value that carries the
   * pending challenge, or `null` when the account asks for no second factor.
   */
  startTwoFactorChallenge(input: {
    readonly email: string;
    readonly password: string;
  }): Promise<{ readonly setCookie: string } | null>;
  /** Checks the code against the challenge cookie in `headers`; all other cookies are ignored. */
  completeTwoFactorChallenge(input: {
    readonly headers: Headers;
    readonly code: string;
    readonly method: TwoFactorMethod;
  }): Promise<{ readonly userId: UserId; readonly setCookies: readonly string[] }>;
  /** Sets the account's one password and ends every Better Auth session of the account. */
  setPassword(userId: UserId, passwordHash: string, tx: TransactionContext): Promise<void>;
}
