import { APIError } from 'better-auth/api';
import { and, eq } from 'drizzle-orm';
import { type AppDatabase, resolveDbExecutor } from '../../../db/client.js';
import { AppError, UnauthorizedError } from '../../../shared/errors.js';
import { generateId } from '../../../shared/id.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import {
  type AccountCredentials,
  type AccountCredentialsPort,
  asUserId,
  type TwoFactorMethod,
  type UserId,
} from '../domain/identity.js';
import type { BetterAuthInstance } from './better-auth.js';
import { authAccounts, authSessions, authUsers } from './schema.js';

const CREDENTIAL_PROVIDER = 'credential';

export class BetterAuthAccountCredentials implements AccountCredentialsPort {
  constructor(
    private readonly auth: BetterAuthInstance,
    private readonly db: AppDatabase,
  ) {}

  async findCredentials(
    userId: UserId,
    tx?: TransactionContext,
  ): Promise<AccountCredentials | null> {
    const rows = await resolveDbExecutor(this.db, tx)
      .select({
        email: authUsers.email,
        name: authUsers.name,
        emailVerified: authUsers.emailVerified,
        twoFactorEnabled: authUsers.twoFactorEnabled,
        passwordHash: authAccounts.password,
      })
      .from(authUsers)
      .leftJoin(
        authAccounts,
        and(
          eq(authAccounts.userId, authUsers.id),
          eq(authAccounts.providerId, CREDENTIAL_PROVIDER),
        ),
      )
      .where(eq(authUsers.id, userId))
      .limit(1);

    const row = rows[0];
    return row ? { userId, ...row } : null;
  }

  async startTwoFactorChallenge(input: {
    readonly email: string;
    readonly password: string;
  }): Promise<{ readonly setCookie: string } | null> {
    const { headers, response } = await this.auth.api.signInEmail({
      body: { email: input.email, password: input.password },
      headers: new Headers(),
      returnHeaders: true,
    });
    if (!('twoFactorRedirect' in response)) {
      await this.deleteSession(response.token);
      return null;
    }
    const cookieName = await this.challengeCookieName();
    const setCookie = headers.getSetCookie().find((c) => c.startsWith(`${cookieName}=`));
    if (!setCookie) {
      throw new Error('Better Auth returned no two-factor challenge cookie');
    }
    return { setCookie };
  }

  async completeTwoFactorChallenge(input: {
    readonly headers: Headers;
    readonly code: string;
    readonly method: TwoFactorMethod;
  }): Promise<{ readonly userId: UserId; readonly setCookies: readonly string[] }> {
    const cookieName = await this.challengeCookieName();
    // Only the challenge cookie goes through: with a session cookie Better Auth would check the
    // code against the signed-in account instead of the one that just gave its password.
    const challenge = (input.headers.get('cookie') ?? '')
      .split(';')
      .map((pair) => pair.trim())
      .find((pair) => pair.startsWith(`${cookieName}=`));
    if (!challenge) {
      throw new UnauthorizedError('INVALID_TWO_FACTOR_COOKIE', 'Sign in again to get a new code');
    }

    const request = {
      body: { code: input.code },
      headers: new Headers({ cookie: challenge }),
      returnHeaders: true as const,
    };
    try {
      const { response } =
        input.method === 'backup_code'
          ? await this.auth.api.verifyBackupCode(request)
          : await this.auth.api.verifyTOTP(request);
      if (!response.token) {
        throw new Error('Better Auth returned no session for a two-factor code');
      }
      await this.deleteSession(response.token);
      return {
        userId: asUserId(response.user.id),
        // Browsers drop a `__Secure-` cookie header that lacks `Secure`, expiry included.
        setCookies: [
          `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${
            cookieName.startsWith('__Secure-') ? '; Secure' : ''
          }`,
        ],
      };
    } catch (err) {
      // A wrong code, a used-up challenge or a locked account: keep Better Auth's code and status.
      if (err instanceof APIError && err.statusCode < 500) {
        throw new AppError({
          code: err.body?.code ?? 'INVALID_CODE',
          message: err.body?.message ?? 'Invalid code',
          statusCode: err.statusCode,
        });
      }
      throw err;
    }
  }

  async setPassword(userId: UserId, passwordHash: string, tx: TransactionContext): Promise<void> {
    const executor = resolveDbExecutor(this.db, tx);
    const now = new Date();
    const updated = await executor
      .update(authAccounts)
      .set({ password: passwordHash, updatedAt: now })
      .where(and(eq(authAccounts.userId, userId), eq(authAccounts.providerId, CREDENTIAL_PROVIDER)))
      .returning({ id: authAccounts.id });
    if (updated.length === 0) {
      await executor.insert(authAccounts).values({
        id: generateId(),
        accountId: userId,
        providerId: CREDENTIAL_PROVIDER,
        userId,
        password: passwordHash,
        createdAt: now,
        updatedAt: now,
      });
    }
    await executor.delete(authSessions).where(eq(authSessions.userId, userId));
  }

  private async challengeCookieName(): Promise<string> {
    const context = await this.auth.$context;
    return context.createAuthCookie('two_factor').name;
  }

  private async deleteSession(token: string): Promise<void> {
    const context = await this.auth.$context;
    await context.internalAdapter.deleteSession(token);
  }
}
