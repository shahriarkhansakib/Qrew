'use client';

import type { TenantPortalSummaryDto } from '@qrew/contracts';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { AuthShell } from '@/components/ui/auth-shell';
import { AlertBanner } from '@/components/ui/toast-banner';
import { readApiErrorMessage } from '@/lib/ui-utils';

interface ForgotPasswordFormProps {
  readonly tenant: TenantPortalSummaryDto;
}

export function ForgotPasswordForm({ tenant }: ForgotPasswordFormProps) {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setSubmittedMessage(null);

    try {
      const res = await fetch(`/api/v1/t/${encodeURIComponent(tenant.slug)}/auth/forgot-password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ email: email.trim() }),
      });

      if (!res.ok) {
        setErrorMessage(await readApiErrorMessage(res, 'Unable to request password reset'));
        return;
      }

      const data = (await res.json()) as { accepted: boolean; message: string };
      setSubmittedMessage(data.message);
    } catch {
      setErrorMessage('Network error while requesting password reset');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell
      title="Reset your password"
      subtitle={`Request a password reset link for your account inside ${tenant.name} (/t/${tenant.slug}).`}
      asideBadge={`${tenant.name} · Recovery`}
      asideHeadline="Password Recovery"
      asideCopy="Reset links expire after 60 minutes. A Qrew account has one password everywhere, so this changes it for every workspace."
      domainBadge={`url: qrew.org/t/${tenant.slug}/forgot-password`}
    >
      <div className="space-y-5">
        {errorMessage ? (
          <AlertBanner
            tone="error"
            message={errorMessage}
            onDismiss={() => setErrorMessage(null)}
          />
        ) : null}

        {submittedMessage ? (
          <AlertBanner tone="success" testId="forgot-password-sent" message={submittedMessage} />
        ) : null}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="forgot-password-email" className="qrew-label">
              Email
            </label>
            <input
              id="forgot-password-email"
              name="email"
              type="email"
              required
              autoComplete="email"
              data-testid="forgot-password-email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="member@company.com"
              className="qrew-input"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            data-testid="forgot-password-submit"
            className="qrew-btn-primary w-full"
          >
            {submitting ? 'Sending reset link...' : 'Send password reset email'}
          </button>
        </form>

        <div className="border-t border-[var(--border-subtle)] pt-4 text-center text-xs text-[var(--text-muted)]">
          Remembered your password?{' '}
          <Link
            href={`/t/${tenant.slug}/login`}
            className="font-semibold text-[var(--text-link)] hover:underline"
          >
            Back to {tenant.name} sign in
          </Link>
        </div>
      </div>
    </AuthShell>
  );
}
