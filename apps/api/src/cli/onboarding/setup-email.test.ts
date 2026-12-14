import { describe, expect, it } from 'vitest';
import { buildOwnerSetupEmail, OWNER_SETUP_EMAIL_SUBJECT } from './setup-email.js';

describe('buildOwnerSetupEmail', () => {
  describe('happy', () => {
    it('builds subject, plain text, and html naming the shop and password setup link', () => {
      const url =
        'http://localhost:3000/api/auth/reset-password/tok-123?callbackURL=%2Freset-password';
      const email = buildOwnerSetupEmail('Rahim Traders', url);

      expect(email.subject).toBe(OWNER_SETUP_EMAIL_SUBJECT);
      expect(email.subject).toBe('Set up your Qrew account');
      expect(email.text).toContain('Rahim Traders');
      expect(email.text).toMatch(/set your password/i);
      expect(email.text.match(/https?:\/\/\S+/)?.[0]).toBe(url);
      expect(email.html).toContain('<strong>Rahim Traders</strong>');
      expect(email.html).toContain(`<a href="${url}">${url}</a>`);
    });
  });

  describe('edge', () => {
    it('escapes HTML special characters in shop name and url while keeping text raw', () => {
      const shopName = 'Rahim & Sons <Dhaka> "Main" \'1\'';
      const url = 'http://localhost:3000/api/auth/reset-password/tok?a=1&b=2';
      const email = buildOwnerSetupEmail(shopName, url);

      expect(email.text).toContain(shopName);
      expect(email.text).toContain(url);
      expect(email.html).toContain(
        '<strong>Rahim &amp; Sons &lt;Dhaka&gt; &quot;Main&quot; &#39;1&#39;</strong>',
      );
      expect(email.html).toContain(
        '<a href="http://localhost:3000/api/auth/reset-password/tok?a=1&amp;b=2">http://localhost:3000/api/auth/reset-password/tok?a=1&amp;b=2</a>',
      );
    });
  });
});
