import { ApiErrorSchema } from '@qrew/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestHarness, type TestHarness } from '../helpers/test-harness.js';

const LIMIT = 1024 * 1024;

/** A sign-in body of exactly `bytes` bytes. */
function signInBody(bytes: number): string {
  const body = { email: 'nobody@qrew.test', password: 'Password#2026!', padding: '' };
  body.padding = 'a'.repeat(bytes - JSON.stringify(body).length);
  return JSON.stringify(body);
}

describe('Request body limit', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  });

  afterAll(async () => {
    await harness.close();
  });

  const signIn = (body: string, headers: Record<string, string> = {}) =>
    harness.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: harness.env.WEB_PUBLIC_ORIGIN,
        ...headers,
      },
      body,
    });

  describe('happy paths', () => {
    it('lets a body of exactly 1 MB reach the route', async () => {
      const res = await signIn(signInBody(LIMIT));
      // Unknown credentials: the body was read and judged by the auth handler.
      expect(res.status).toBe(401);
    });
  });

  describe('error cases', () => {
    it.each([
      ['a declared length', { 'content-length': String(LIMIT + 1) }],
      ['no declared length', {}],
    ])('answers 413 with the error envelope for %s', async (_name, headers) => {
      const res = await signIn(signInBody(LIMIT + 1), headers);

      expect(res.status).toBe(413);
      const { error } = ApiErrorSchema.parse(await res.json());
      expect(error).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
      expect(error.requestId).toBeTruthy();
    });
  });
});
