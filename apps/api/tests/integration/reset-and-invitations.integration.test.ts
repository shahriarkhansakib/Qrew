import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { asTenantId } from '../../src/modules/authz/index.js';
import { auditLogs } from '../../src/modules/authz/infrastructure/schema.js';
import {
  tenantInvitations,
  tenantMemberships,
} from '../../src/modules/tenancy/infrastructure/schema.js';
import { createLogger } from '../../src/shared/logger.js';
import { FastTestPasswordHasher } from '../helpers/fast-password-hasher.js';
import {
  createTestHarness,
  extractFirstUrl,
  TestCookieJar,
  type TestHarness,
} from '../helpers/test-harness.js';

const PASSWORD = 'StrongPassword#2026!';
const NEW_PASSWORD = 'ChangedPassword#2026!';
const OTHER_PASSWORD = 'AnotherPassword#2026!';
const OWNER = 'owner@alpha.test';
const LOCAL = 'local@alpha.test';
const GUEST = 'guest@alpha.test';
const SLUG = 'alpha-corp';

/** What a mail server says when it refuses a message: it repeats the address. */
function mailRefused(to: string): Error {
  return Object.assign(new Error(`550 <${to}> refused`), { code: 'EENVELOPE' });
}

describe('Password reset and invitations (#190)', () => {
  let harness: TestHarness;
  let owner: TestCookieJar;
  let tenantId: string;
  let guestRoleId: string;

  beforeAll(async () => {
    harness = await createTestHarness();
  }, 60_000);

  beforeEach(async () => {
    await harness.resetDatabase();
    owner = new TestCookieJar();
    const signUp = await post('/api/auth/sign-up/email', {
      name: 'Owner One',
      email: OWNER,
      password: PASSWORD,
    });
    expect(signUp.status).toBe(200);
    const verified = await harness.app.request(
      extractFirstUrl(harness.emailSpy.sent[0]?.text ?? ''),
    );
    owner.ingest(verified);
    const signedIn = await post('/api/auth/sign-in/email', { email: OWNER, password: PASSWORD });
    owner.ingest(signedIn);
    const created = await post('/api/v1/tenants', { name: 'Alpha Corp', slug: SLUG }, owner);
    expect(created.status).toBe(201);
    tenantId = ((await created.json()) as { id: string }).id;
    await harness.container.tenancyRepo.insertMembership({
      tenantId: asTenantId(tenantId),
      userId: null,
      email: LOCAL,
      name: 'Local Member',
      passwordHash: await new FastTestPasswordHasher().hash(PASSWORD),
      roleId: null,
    });
    const guestRole = await harness.container.authzRepo.insertCustomRole({
      tenantId: asTenantId(tenantId),
      officeId: null,
      scopeType: 'tenant',
      key: 'guest',
      name: 'Guest',
      permissions: ['tenant.read'],
    });
    guestRoleId = guestRole.id;
    harness.emailSpy.clear();
  });

  afterEach(async () => {
    await harness.container.backgroundTasks.idle();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await harness.close();
  });

  function post(path: string, body: unknown, jar?: TestCookieJar, app = harness.app) {
    return app.request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...(jar ? { cookie: jar.toHeader() } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  async function errorCode(res: Response): Promise<string> {
    return ((await res.json()) as { error: { code: string } }).error.code;
  }

  function lastToken(): string {
    const url = new URL(extractFirstUrl(harness.emailSpy.sent.at(-1)?.text ?? ''));
    return url.searchParams.get('token') ?? '';
  }

  const forgot = (email: string) => post(`/api/v1/t/${SLUG}/auth/forgot-password`, { email });
  const reset = (token: string, password = NEW_PASSWORD) =>
    post(`/api/v1/t/${SLUG}/auth/reset-password`, { token, password });
  const signIn = (email: string, password: string) =>
    post(`/api/v1/t/${SLUG}/auth/login`, { email, password });

  async function resetLink(email: string): Promise<string> {
    const before = harness.emailSpy.sent.length;
    expect((await forgot(email)).status).toBe(200);
    await harness.container.backgroundTasks.idle();
    expect(harness.emailSpy.sent).toHaveLength(before + 1);
    return lastToken();
  }

  const invite = (email = GUEST, app = harness.app) =>
    post(`/api/v1/tenants/${tenantId}/invitations`, { email, roleId: guestRoleId }, owner, app);

  const accept = (token: string) =>
    post(`/api/v1/t/${SLUG}/invitations/accept`, { token, name: 'Guest', password: PASSWORD });

  const invitations = () =>
    harness.container.db.select().from(tenantInvitations).where(eq(tenantInvitations.email, GUEST));

  describe('happy paths', () => {
    it.each([
      ['a linked account', OWNER],
      ['a tenant-local member', LOCAL],
    ])('lets %s sign in with the new password after the newest link', async (_who, email) => {
      await resetLink(email);
      const token = await resetLink(email);

      expect((await reset(token)).status).toBe(200);
      expect((await signIn(email, PASSWORD)).status).toBe(401);
      expect((await signIn(email, NEW_PASSWORD)).status).toBe(200);

      const again = await reset(token, OTHER_PASSWORD);
      expect(again.status).toBe(409);
      expect(await errorCode(again)).toBe('RESET_TOKEN_USED');
    });

    it('sends an invitation again after its email failed, and the second one is accepted', async () => {
      vi.spyOn(harness.emailSpy, 'sendEmail').mockRejectedValueOnce(mailRefused(GUEST));
      const failed = await invite();
      expect(failed.status).toBe(502);
      expect(await failed.json()).toMatchObject({
        error: {
          code: 'INVITATION_EMAIL_FAILED',
          message: 'The invitation email could not be sent. Please try again.',
        },
      });

      expect((await invite()).status).toBe(201);
      expect((await accept(lastToken())).status).toBe(200);
      expect((await invitations()).map((row) => row.status).sort()).toEqual([
        'accepted',
        'revoked',
      ]);
      const audit = await harness.container.db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.action, 'invitation.revoked')));
      expect(audit.map((row) => row.metadata)).toEqual([
        expect.objectContaining({ reason: 'email_failed' }),
      ]);
    });
  });

  describe('edge cases', () => {
    it.each([
      ['a linked account', OWNER],
      ['a tenant-local member', LOCAL],
    ])('ends the other open link of %s when one is used', async (_who, email) => {
      const first = await resetLink(email);
      const second = await resetLink(email);

      expect((await reset(first)).status).toBe(200);
      const other = await reset(second, OTHER_PASSWORD);

      expect(other.status).toBe(409);
      expect((await signIn(email, NEW_PASSWORD)).status).toBe(200);
    });

    it.each([
      ['a linked account', OWNER],
      ['a tenant-local member', LOCAL],
    ])('lets one of two links win when %s uses both at once', async (_who, email) => {
      for (let round = 0; round < 5; round += 1) {
        const links = [await resetLink(email), await resetLink(email)];
        const statuses = await Promise.all(links.map(async (link) => (await reset(link)).status));
        expect(statuses.sort()).toEqual([200, 409]);
      }
    });

    it('leaves the open link of another member alone', async () => {
      const ownerLink = await resetLink(OWNER);
      expect((await reset(await resetLink(LOCAL))).status).toBe(200);
      expect((await reset(ownerLink)).status).toBe(200);
    });

    it('makes one member of five accepts at the same moment, every time', async () => {
      for (let round = 0; round < 10; round += 1) {
        const email = `guest${round}@alpha.test`;
        expect((await invite(email)).status).toBe(201);
        const token = lastToken();

        const answers = await Promise.all(Array.from({ length: 5 }, () => accept(token)));

        expect(answers.map((res) => res.status).sort()).toEqual([200, 409, 409, 409, 409]);
        const members = await harness.container.db
          .select()
          .from(tenantMemberships)
          .where(eq(tenantMemberships.email, email));
        expect(members).toHaveLength(1);
      }
    });

    it('keeps one invitation when the same person is invited twice at the same moment', async () => {
      const answers = await Promise.all([invite(), invite(), invite()]);
      expect(answers.map((res) => res.status).sort()).toEqual([201, 409, 409]);
      expect(await invitations()).toHaveLength(1);
    });

    it('either accepts or revokes an invitation, never both', async () => {
      for (let round = 0; round < 5; round += 1) {
        const email = `guest${round}@alpha.test`;
        const { id } = (await (await invite(email)).json()) as { id: string };
        const [accepted, revoked] = await Promise.all([
          accept(lastToken()),
          harness.app.request(`/api/v1/tenants/${tenantId}/invitations/${id}`, {
            method: 'DELETE',
            headers: { cookie: owner.toHeader(), origin: harness.env.WEB_PUBLIC_ORIGIN },
          }),
        ]);
        expect([accepted.ok, revoked.ok].filter(Boolean)).toHaveLength(1);
        expect([accepted.status, revoked.status]).toContain(409);
      }
    });

    it('does not take back an invitation that was accepted before its email failed', async () => {
      const send = harness.emailSpy.sendEmail.bind(harness.emailSpy);
      vi.spyOn(harness.emailSpy, 'sendEmail').mockImplementationOnce(async (message) => {
        await send(message);
        expect((await accept(lastToken())).status).toBe(200);
        throw mailRefused(GUEST);
      });

      expect((await invite()).status).toBe(502);

      expect((await invitations()).map((row) => row.status)).toEqual(['accepted']);
    });
  });

  describe('error cases', () => {
    it('tells the inviter to revoke first when the invitation could not be withdrawn', async () => {
      vi.spyOn(harness.emailSpy, 'sendEmail').mockRejectedValueOnce(mailRefused(GUEST));
      vi.spyOn(harness.container.tenancyRepo, 'markInvitationRevoked').mockRejectedValueOnce(
        new Error('connection lost'),
      );
      const failed = await invite();
      expect(failed.status).toBe(502);
      expect(await failed.json()).toMatchObject({
        error: {
          code: 'INVITATION_EMAIL_FAILED',
          message: expect.stringContaining('Revoke the pending invitation'),
        },
      });
    });

    it('reports both kinds of mail failure to the error tracker', async () => {
      const tracked = vi.spyOn(harness.container.errorTracker, 'captureException');
      vi.spyOn(harness.emailSpy, 'sendEmail').mockImplementation(async ({ to }) =>
        Promise.reject(mailRefused(to)),
      );

      await forgot(LOCAL);
      await harness.container.backgroundTasks.idle();
      await invite();

      expect(tracked.mock.calls.map(([, context]) => context.statusCode)).toEqual([undefined, 502]);
      expect(tracked.mock.calls.map(([error]) => String(error)).join()).not.toContain('@');
    });

    it('answers the same for a known and an unknown email when the mail server is down', async () => {
      const send = vi
        .spyOn(harness.emailSpy, 'sendEmail')
        .mockImplementation(async ({ to }) => Promise.reject(mailRefused(to)));

      const answers = [await forgot(OWNER), await forgot(LOCAL), await forgot('nobody@alpha.test')];
      await harness.container.backgroundTasks.idle();

      expect(answers.map((res) => res.status)).toEqual([200, 200, 200]);
      const bodies = await Promise.all(answers.map((res) => res.text()));
      expect(new Set(bodies).size).toBe(1);
      expect(send).toHaveBeenCalledTimes(2);
    });

    it('does not wait for a slow mail server', async () => {
      const send = vi
        .spyOn(harness.emailSpy, 'sendEmail')
        .mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 500)));
      const timed = async (email: string) => {
        const start = performance.now();
        expect((await forgot(email)).status).toBe(200);
        return performance.now() - start;
      };

      const known = await timed(OWNER);
      const unknown = await timed('nobody@alpha.test');

      expect(known).toBeLessThan(400);
      expect(Math.abs(known - unknown)).toBeLessThan(300);
      await harness.container.backgroundTasks.idle();
      expect(send).toHaveBeenCalledOnce();
    });

    it('logs a failed mail without the address, the link or the token', async () => {
      const lines: string[] = [];
      const logger = createLogger(
        { NODE_ENV: 'production', LOG_LEVEL: 'info' },
        { write: (line: string) => void lines.push(line) },
      );
      vi.spyOn(harness.container.logger, 'error').mockImplementation(logger.error.bind(logger));
      const app = createApp({ ...harness.container, logger });
      const tokens: string[] = [];
      vi.spyOn(harness.emailSpy, 'sendEmail').mockImplementation(async ({ to, text }) => {
        const link = extractFirstUrl(text);
        tokens.push(new URL(link).searchParams.get('token') ?? '');
        throw Object.assign(mailRefused(to), { response: text });
      });

      await post(`/api/v1/t/${SLUG}/auth/forgot-password`, { email: LOCAL }, undefined, app);
      await harness.container.backgroundTasks.idle();
      expect((await invite(GUEST, app)).status).toBe(502);

      const log = lines.join('');
      expect(log).toContain('background_task_failed');
      expect(log).toContain('INVITATION_EMAIL_FAILED');
      expect(log).toContain('"failure":"Error EENVELOPE"');
      expect(tokens).toHaveLength(2);
      for (const secret of [LOCAL, GUEST, 'token=', ...tokens]) {
        expect(log).not.toContain(secret);
      }
    });
  });
});
