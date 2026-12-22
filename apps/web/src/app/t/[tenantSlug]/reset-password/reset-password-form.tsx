'use client';

import type { TenantPortalSummaryDto } from '@qrew/contracts';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { PasswordInput } from '@/components/password-input';
import { AuthShell } from '@/components/ui/auth-shell';
import { AlertBanner } from '@/components/ui/toast-banner';
import { readApiErrorMessage } from '@/lib/ui-utils';

interface ResetPasswordFormProps {
  readonly tenant: TenantPortalSummaryDto;
  readonly token: string;
}

export function ResetPasswordForm({ tenant, token }: ResetPasswordFormProps) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [completed, setCompleted] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    if (!token) {
      setErrorMessage('Password reset token is missing.');
      return;
    }

    if (password.length < 8) {
      setErrorMessage('Password must be at least 8 characters long.');
      return;
    }

    if (password !== confirmPassword) {
      setErrorMessage('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/v1/t/${encodeURIComponent(tenant.slug)}/auth/reset-password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ token, password }),
      });

      if (!res.ok) {
        setErrorMessage(await readApiErrorMessage(res, 'Unable to reset password'));
        return;
      }

      setCompleted(true);
    } catch {
      setErrorMessage('Network error while resetting password');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell
      title="Set a new password"
      subtitle={`Choose a new password for your ${tenant.name} workspace account (/t/${tenant.slug}).`}
      asideBadge={`${tenant.name} · Password Reset`}
      asideHeadline="Update Your Tenant Password"
      asideCopy="Resetting your password signs out your earlier sessions. A Qrew account has one password everywhere."
      domainBadge={`url: qrew.org/t/${tenant.slug}/reset-password`}
    >
      <div className="space-y-5">
        {!token ? (
          <div className="space-y-4">
            <AlertBanner
              tone="error"
              message="Reset link is missing a valid token. Please request a fresh password reset link."
            />
            <Link href={`/t/${tenant.slug}/forgot-password`} className="qrew-btn-primary w-full">
              Request new reset link
            </Link>
          </div>
        ) : completed ? (
          <div className="space-y-4">
            <AlertBanner
              tone="success"
              testId="reset-password-success"
              message="Your password has been updated. You can now sign in with your new password."
            />
            <Link
              href={`/t/${tenant.slug}/login`}
              data-testid="go-to-tenant-login-link"
              className="qrew-btn-primary w-full"
            >
              Sign in to {tenant.name}
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {errorMessage ? (
              <AlertBanner
                tone="error"
                message={errorMessage}
                onDismiss={() => setErrorMessage(null)}
              />
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor="reset-password" className="qrew-label">
                New password
              </label>
              <PasswordInput
                id="reset-password"
                name="password"
                required
                minLength={8}
                autoComplete="new-password"
                testId="reset-password-input"
                value={password}
                onChange={setPassword}
                placeholder="At least 8 characters"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="reset-password-confirm" className="qrew-label">
                Confirm password
              </label>
              <PasswordInput
                id="reset-password-confirm"
                name="confirmPassword"
                required
                minLength={8}
                autoComplete="new-password"
                testId="reset-password-confirm-input"
                value={confirmPassword}
                onChange={setConfirmPassword}
                placeholder="Re-enter your new password"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              data-testid="reset-password-submit"
              className="qrew-btn-primary w-full"
            >
              {submitting ? 'Updating password...' : 'Update password'}
            </button>
          </form>
        )}
      </div>
    </AuthShell>
  );
}
