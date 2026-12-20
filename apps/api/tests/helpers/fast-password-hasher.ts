import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { verifyPassword } from 'better-auth/crypto';
import type { PasswordHasherPort } from '../../src/modules/authn/index.js';

const PREFIX = 'test-scrypt';
// Far cheaper than Better Auth's scrypt cost (N=16384): about 1 ms instead of about 80 ms a hash.
const COST = { N: 1024, r: 8, p: 1 } as const;
const KEY_LENGTH = 32;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, COST, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

/**
 * Integration tests only (the harness passes it to the container). Every test signs users up and
 * in, and the real scrypt cost dominated the suite. A hash it did not make (for example one from
 * Better Auth's own helpers) is checked with Better Auth's `verifyPassword`.
 */
export class FastTestPasswordHasher implements PasswordHasherPort {
  async hash(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await derive(password, salt);
    return `${PREFIX}:${salt.toString('hex')}:${key.toString('hex')}`;
  }

  async verify(password: string, hash: string): Promise<boolean> {
    const [prefix, saltHex, keyHex] = hash.split(':');
    if (prefix !== PREFIX || !saltHex || !keyHex) {
      return verifyPassword({ password, hash });
    }
    const expected = Buffer.from(keyHex, 'hex');
    const actual = await derive(password, Buffer.from(saltHex, 'hex'));
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  async verifyOrDummy(password: string, hash: string | null | undefined): Promise<boolean> {
    if (!hash) {
      await derive(password, randomBytes(16));
      return false;
    }
    return this.verify(password, hash);
  }
}
