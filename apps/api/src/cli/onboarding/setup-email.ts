import type { EmailMessage } from '../../shared/email-port.js';

export const OWNER_SETUP_EMAIL_SUBJECT = 'Set up your Qrew account';

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/**
 * Builds the plain-text and HTML setup email sent to a newly onboarded shop owner.
 * Keeps the URL at the end of `text` without trailing punctuation so URL extractors match cleanly.
 */
export function buildOwnerSetupEmail(
  shopName: string,
  url: string,
): Pick<EmailMessage, 'subject' | 'text' | 'html'> {
  const safeShopName = escapeHtml(shopName);
  const safeUrl = escapeHtml(url);

  return {
    subject: OWNER_SETUP_EMAIL_SUBJECT,
    text: `Your Qrew account for ${shopName} is ready. Set your password using this link (valid for 1 hour): ${url}`,
    html: `<p>Your Qrew account for <strong>${safeShopName}</strong> is ready. Set your password using this link (valid for 1 hour): <a href="${safeUrl}">${safeUrl}</a></p>`,
  };
}
