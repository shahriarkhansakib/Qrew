import { describe, expect, it } from 'vitest';
import { needsTwoFactorStep, twoFactorOnEverySignIn } from './two-factor-gate.js';

const TOKEN = 'new-session-token-0123456789abcdef';

function opened(path: string, input: { twoFactorEnabled?: boolean; cookie?: string } = {}) {
  return {
    path,
    headers: new Headers(input.cookie ? { cookie: input.cookie } : {}),
    context: {
      newSession: {
        session: { token: TOKEN },
        user: { twoFactorEnabled: input.twoFactorEnabled ?? true },
      },
    },
  };
}

describe('two-factor gate', () => {
  describe('happy paths', () => {
    it.each(['/sign-in/email', '/sign-in/social', '/callback/:id', '/verify-email'])(
      'asks for the code after %s',
      (path) => {
        expect(needsTwoFactorStep(opened(path))).toBe(true);
      },
    );

    it('does not ask an account without two-factor', () => {
      expect(needsTwoFactorStep(opened('/callback/:id', { twoFactorEnabled: false }))).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('asks on a path nobody has listed', () => {
      expect(needsTwoFactorStep(opened('/sign-in/added-later'))).toBe(true);
    });

    it.each(['/two-factor/verify-totp', '/two-factor/verify-backup-code', '/change-password'])(
      'does not ask again after %s',
      (path) => {
        expect(needsTwoFactorStep(opened(path))).toBe(false);
      },
    );

    it('does not ask when the request already held this session', () => {
      const cookie = `qrew.session_token=${TOKEN}.signature`;
      expect(needsTwoFactorStep(opened('/get-session', { cookie }))).toBe(false);
    });
  });

  describe('error cases', () => {
    it('asks when the request held another session', () => {
      const cookie = 'qrew.session_token=older-session.signature';
      expect(needsTwoFactorStep(opened('/callback/:id', { cookie }))).toBe(true);
    });

    it('does nothing when no session was opened', () => {
      expect(needsTwoFactorStep({ path: '/callback/:id', context: { newSession: null } })).toBe(
        false,
      );
    });

    it('still finds the one hook it wraps in the installed library', () => {
      expect(() => twoFactorOnEverySignIn({ issuer: 'Qrew' })).not.toThrow();
    });
  });
});
