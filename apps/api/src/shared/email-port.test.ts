import { describe, expect, it, vi } from 'vitest';
import {
  BREVO_ENDPOINT,
  BrevoEmailAdapter,
  SEND_TIMEOUT_MS,
  smtpTransportOptions,
} from './email-port.js';

const BASE = { host: 'smtp.example.com', port: 587, from: 'no-reply@example.com' };
const AUTH = { user: 'mailer', pass: 'pw' };

describe('smtpTransportOptions', () => {
  describe('happy', () => {
    it('logs in and requires a verified STARTTLS upgrade', () => {
      const options = smtpTransportOptions({ ...BASE, auth: AUTH, verifyTls: true });
      expect(options).toMatchObject({
        auth: AUTH,
        secure: false,
        requireTLS: true,
        tls: { rejectUnauthorized: true },
      });
    });
  });

  describe('edge', () => {
    it('uses implicit TLS on port 465', () => {
      const options = smtpTransportOptions({ ...BASE, port: 465, auth: AUTH, verifyTls: true });
      expect(options).toMatchObject({ secure: true, requireTLS: false });
    });

    it('stays lenient for the local mail catcher', () => {
      const options = smtpTransportOptions({ ...BASE, verifyTls: false });
      expect(options).toMatchObject({ requireTLS: false, tls: { rejectUnauthorized: false } });
      expect(options.auth).toBeUndefined();
    });
  });
});

describe('smtpTransportOptions timeouts', () => {
  it('gives up within SEND_TIMEOUT_MS instead of the 2-minute default', () => {
    const options = smtpTransportOptions({ ...BASE, auth: AUTH, verifyTls: true });
    expect(options).toMatchObject({
      connectionTimeout: SEND_TIMEOUT_MS,
      greetingTimeout: SEND_TIMEOUT_MS,
      socketTimeout: SEND_TIMEOUT_MS,
    });
  });
});

const BREVO = { apiKey: 'xkeysib-test', fromEmail: 'qrew.app.noreply@gmail.com', fromName: 'Qrew' };
const MESSAGE = { to: 'owner@shop.test', subject: 'Set your password', text: 'Use this link' };

function fakeFetch(status: number, body: unknown = {}) {
  return vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(body), { status }),
  );
}

describe('BrevoEmailAdapter', () => {
  describe('happy', () => {
    it('posts the message to the Brevo API with the key header and sender', async () => {
      const fetchImpl = fakeFetch(201, { messageId: 'abc' });
      await new BrevoEmailAdapter(BREVO, fetchImpl as unknown as typeof fetch).sendEmail(MESSAGE);

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(BREVO_ENDPOINT);
      expect(init.method).toBe('POST');
      expect((init.headers as Record<string, string>)['api-key']).toBe('xkeysib-test');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(JSON.parse(init.body as string)).toEqual({
        sender: { email: 'qrew.app.noreply@gmail.com', name: 'Qrew' },
        to: [{ email: 'owner@shop.test' }],
        subject: 'Set your password',
        textContent: 'Use this link',
      });
    });
  });

  describe('edge', () => {
    it('includes HTML only when the message has it', async () => {
      const fetchImpl = fakeFetch(201);
      await new BrevoEmailAdapter(BREVO, fetchImpl as unknown as typeof fetch).sendEmail({
        ...MESSAGE,
        html: '<p>Use this link</p>',
      });
      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(init.body as string).htmlContent).toBe('<p>Use this link</p>');
    });
  });

  describe('error', () => {
    it('throws with status and Brevo code, without the key, recipient or text', async () => {
      const fetchImpl = fakeFetch(401, { code: 'unauthorized', message: 'Key not found' });
      const send = new BrevoEmailAdapter(BREVO, fetchImpl as unknown as typeof fetch).sendEmail(
        MESSAGE,
      );
      await expect(send).rejects.toThrow('Brevo email send failed: HTTP 401 (unauthorized)');
      await expect(send).rejects.toMatchObject({ code: 'HTTP_401_UNAUTHORIZED' });
      const error = await send.catch((e: Error) => e);
      expect(String(error)).not.toContain('xkeysib-test');
      expect(String(error)).not.toContain('owner@shop.test');
    });

    it('still throws when the error body is not JSON', async () => {
      const fetchImpl = vi.fn(async () => new Response('Bad gateway', { status: 502 }));
      await expect(
        new BrevoEmailAdapter(BREVO, fetchImpl as unknown as typeof fetch).sendEmail(MESSAGE),
      ).rejects.toThrow('HTTP 502 (unknown)');
    });

    it('propagates a network failure or timeout', async () => {
      const fetchImpl = vi.fn(async () => {
        throw new DOMException('The operation timed out.', 'TimeoutError');
      });
      await expect(
        new BrevoEmailAdapter(BREVO, fetchImpl as unknown as typeof fetch).sendEmail(MESSAGE),
      ).rejects.toThrow('timed out');
    });
  });
});
