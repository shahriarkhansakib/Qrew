import { describe, expect, it } from 'vitest';
import { smtpTransportOptions } from './email-port.js';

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
