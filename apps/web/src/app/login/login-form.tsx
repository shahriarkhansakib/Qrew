'use client';

import type { AccessContextDto, EntryScope } from '@qrew/contracts';
import { Building2, KeyRound, MapPin, Shield, ShieldCheck, Sparkles, Terminal } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { PasswordInput } from '@/components/password-input';
import { AuthShell } from '@/components/ui/auth-shell';
import { AlertBanner } from '@/components/ui/toast-banner';
import { authClient } from '@/lib/auth-client';
import { formatAuthErrorMessage, formatOAuthError } from '@/lib/auth-helpers';

type SigningLayer = 'auto' | EntryScope;

interface LoginFormProps {
  readonly showDemoCredentials: boolean;
}

const DEMO_PASSWORD = process.env.NEXT_PUBLIC_DEMO_USER_PASSWORD ?? 'QrewDemo#2026!';

const PLATFORM_BADGE_CLASS =
  'border-[#bfdbfe] bg-[#eff6ff] text-[#1d4ed8] dark:border-[rgba(37,99,235,0.4)] dark:bg-[rgba(37,99,235,0.2)] dark:text-[#93c5fd]';
const TENANT_BADGE_CLASS =
  'border-[#ddd6fe] bg-[#f5f3ff] text-[#6d28d9] dark:border-[rgba(124,58,237,0.4)] dark:bg-[rgba(124,58,237,0.2)] dark:text-[#c4b5fd]';
const OFFICE_BADGE_CLASS =
  'border-[#99f6e4] bg-[#f0fdfa] text-[#0f766e] dark:border-[rgba(13,148,136,0.4)] dark:bg-[rgba(13,148,136,0.2)] dark:text-[#5eead4]';

interface DemoCredential {
  readonly id: string;
  readonly layer: Exclude<SigningLayer, 'auto'>;
  readonly label: string;
  readonly role: string;
  readonly target: string;
  readonly email: string;
  readonly password: string;
  readonly badgeClass: string;
  readonly portalSlug?: string;
}

const DEMO_CREDENTIALS: readonly DemoCredential[] = [
  {
    id: 'platform',
    layer: 'platform',
    label: 'Platform',
    role: 'super_admin · Root Operator',
    target: '/admin',
    email: 'platform.demo@qrew.local',
    password: DEMO_PASSWORD,
    badgeClass: PLATFORM_BADGE_CLASS,
  },
  {
    id: 'platform-admin',
    layer: 'platform',
    label: 'Platform',
    role: 'platform_admin · Support Operator',
    target: '/admin',
    email: 'platform.admin.demo@qrew.local',
    password: DEMO_PASSWORD,
    badgeClass: PLATFORM_BADGE_CLASS,
  },
  {
    id: 'tenant',
    layer: 'tenant',
    label: 'Tenant',
    role: 'tenant_owner · Acme Global (Universal)',
    target: '/dashboard',
    email: 'tenant.demo@qrew.local',
    password: DEMO_PASSWORD,
    badgeClass: TENANT_BADGE_CLASS,
  },
  {
    id: 'tenant-admin',
    layer: 'tenant',
    label: 'Tenant',
    role: 'tenant_admin · Acme Global (/t/acme-global)',
    target: '/t/acme-global/dashboard',
    email: 'tenant.admin.demo@qrew.local',
    password: DEMO_PASSWORD,
    badgeClass: TENANT_BADGE_CLASS,
    portalSlug: 'acme-global',
  },
  {
    id: 'tenant-beta',
    layer: 'tenant',
    label: 'Tenant',
    role: 'tenant_owner · Beta Ventures (Universal)',
    target: '/dashboard',
    email: 'tenant.beta.demo@qrew.local',
    password: DEMO_PASSWORD,
    badgeClass: TENANT_BADGE_CLASS,
  },
  {
    id: 'office',
    layer: 'office',
    label: 'Office',
    role: 'office_manager · Dhaka HQ (/t/acme-global)',
    target: 'Office Scope',
    email: 'office.demo@qrew.local',
    password: DEMO_PASSWORD,
    badgeClass: OFFICE_BADGE_CLASS,
    portalSlug: 'acme-global',
  },
  {
    id: 'office-member',
    layer: 'office',
    label: 'Office',
    role: 'office_member · Dhaka HQ (/t/acme-global)',
    target: 'Office Scope',
    email: 'office.member.demo@qrew.local',
    password: DEMO_PASSWORD,
    badgeClass: OFFICE_BADGE_CLASS,
    portalSlug: 'acme-global',
  },
  {
    id: 'office-ctg',
    layer: 'office',
    label: 'Office',
    role: 'office_manager · Chattogram Hub (/t/acme-global)',
    target: 'Office Scope',
    email: 'office.ctg.demo@qrew.local',
    password: DEMO_PASSWORD,
    badgeClass: OFFICE_BADGE_CLASS,
    portalSlug: 'acme-global',
  },
  {
    id: 'office-beta',
    layer: 'office',
    label: 'Office',
    role: 'office_manager · Sylhet Branch (/t/beta-ventures)',
    target: 'Office Scope',
    email: 'office.beta.demo@qrew.local',
    password: DEMO_PASSWORD,
    badgeClass: OFFICE_BADGE_CLASS,
    portalSlug: 'beta-ventures',
  },
];

const LAYER_OPTIONS: ReadonlyArray<{
  readonly value: SigningLayer;
  readonly label: string;
  readonly description: string;
  readonly dotClass: string;
}> = [
  {
    value: 'auto',
    label: 'Auto',
    description: 'Automatically routes to Platform, Tenant, or Office based on your credentials.',
    dotClass: 'bg-[var(--text-muted)]',
  },
  {
    value: 'platform',
    label: 'Platform',
    description: 'Platform-level operator signing (/admin control plane).',
    dotClass: 'bg-[#2563eb] dark:bg-[#60a5fa]',
  },
  {
    value: 'tenant',
    label: 'Tenant',
    description: 'Tenant-level owner & organization admin signing (/dashboard).',
    dotClass: 'bg-[#7c3aed] dark:bg-[#a78bfa]',
  },
  {
    value: 'office',
    label: 'Office',
    description: 'Office-level manager & staff signing (branch workspace).',
    dotClass: 'bg-[#0f766e] dark:bg-[#2dd4bf]',
  },
];

function formatLayerName(layer: EntryScope): string {
  switch (layer) {
    case 'platform':
      return 'Platform';
    case 'tenant':
      return 'Tenant';
    case 'office':
      return 'Office';
  }
}

function isDemoEmail(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return DEMO_CREDENTIALS.some((item) => item.email === normalized);
}

export function LoginForm({ showDemoCredentials }: LoginFormProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialOAuthError = formatOAuthError(
    searchParams.get('error'),
    searchParams.get('error_description'),
  );

  const [signingLayer, setSigningLayer] = useState<SigningLayer>('auto');
  const [demoScopeFilter, setDemoScopeFilter] = useState<SigningLayer>('auto');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // Google and email-link sign-ins come back here when the account has two-factor on.
  const [mfaStep, setMfaStep] = useState(searchParams.get('twoFactor') === 'required');
  const [useBackupCode, setUseBackupCode] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);
  const [resendingVerification, setResendingVerification] = useState(false);
  const [resendSuccess, setResendSuccess] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialOAuthError);

  async function redirectAfterAuth(layerToEnforce: SigningLayer) {
    let target = '/dashboard';
    try {
      const res = await fetch('/api/v1/access-context', {
        method: 'GET',
        credentials: 'same-origin',
      });
      if (res.ok) {
        const access = (await res.json()) as AccessContextDto;
        if (layerToEnforce !== 'auto' && access.entryScope !== layerToEnforce) {
          await authClient.signOut();
          setMfaStep(false);
          setMfaCode('');
          setErrorMessage(
            `This account holds ${formatLayerName(access.entryScope)}-level credentials, not ${formatLayerName(layerToEnforce)}-level credentials. Switch signing layer to "${formatLayerName(access.entryScope)}" or "Auto".`,
          );
          return;
        }
        target = access.defaultRedirectPath;
      }
    } catch {
      // Fall back to /dashboard; SSR guard will redirect appropriately.
    }

    router.push(target);
    router.refresh();
  }

  async function performEmailSignIn(
    targetEmail: string,
    targetPassword: string,
    layerToEnforce: SigningLayer,
  ) {
    setSubmitting(true);
    setErrorMessage(null);
    setUnverifiedEmail(null);
    setResendSuccess(false);

    const normalizedEmail = targetEmail.trim();
    try {
      const result = await authClient.signIn.email({
        email: normalizedEmail,
        password: targetPassword,
      });

      if (result.error) {
        if (result.error.code === 'EMAIL_NOT_VERIFIED' || result.error.status === 403) {
          setUnverifiedEmail(normalizedEmail.toLowerCase());
          setErrorMessage('Please verify your email address before signing in.');
          return;
        }

        const baseMsg = formatAuthErrorMessage(result.error, 'Invalid email or password');
        if (showDemoCredentials && isDemoEmail(targetEmail)) {
          setErrorMessage(
            `${baseMsg}. Run "pnpm db:seed:demo" once to provision the local demo accounts.`,
          );
        } else {
          setErrorMessage(baseMsg);
        }
        return;
      }

      if (
        result.data &&
        typeof result.data === 'object' &&
        'twoFactorRedirect' in result.data &&
        result.data.twoFactorRedirect === true
      ) {
        setMfaStep(true);
        return;
      }

      await redirectAfterAuth(layerToEnforce);
    } catch {
      setErrorMessage('Network error while signing in');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResendVerification() {
    if (!unverifiedEmail) return;
    setResendingVerification(true);
    setErrorMessage(null);
    setResendSuccess(false);

    try {
      const result = await authClient.sendVerificationEmail({
        email: unverifiedEmail,
        callbackURL: '/dashboard',
      });

      if (result.error) {
        setErrorMessage(
          formatAuthErrorMessage(result.error, 'Unable to resend verification email'),
        );
        return;
      }

      setResendSuccess(true);
    } catch {
      setErrorMessage('Network error while resending verification email');
    } finally {
      setResendingVerification(false);
    }
  }

  async function performPortalDemoSignIn(demo: DemoCredential) {
    if (!demo.portalSlug) {
      await performEmailSignIn(demo.email, demo.password, demo.layer);
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      await authClient.signOut().catch(() => {});
      const res = await fetch(`/api/v1/t/${encodeURIComponent(demo.portalSlug)}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          email: demo.email,
          password: demo.password,
        }),
      });
      if (!res.ok) {
        setErrorMessage(
          `Sub-platform demo login failed (${res.status}). Run "pnpm db:seed:demo" once to provision demo accounts.`,
        );
        return;
      }
      const ctx = (await res.json()) as { defaultRedirectPath: string };
      router.push(ctx.defaultRedirectPath);
      router.refresh();
    } catch {
      setErrorMessage('Network error while signing in to tenant sub-platform');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleEmailSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await performEmailSignIn(email, password, signingLayer);
  }

  async function handleMfaVerify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);

    try {
      const trimmedCode = mfaCode.trim();
      const result = useBackupCode
        ? await authClient.twoFactor.verifyBackupCode({ code: trimmedCode })
        : await authClient.twoFactor.verifyTotp({ code: trimmedCode });

      if (result.error) {
        setErrorMessage(formatAuthErrorMessage(result.error, 'Invalid verification code'));
        return;
      }

      await redirectAfterAuth(signingLayer);
    } catch {
      setErrorMessage('Network error while verifying 2FA code');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleGoogleSignIn() {
    setErrorMessage(null);
    setUnverifiedEmail(null);
    setGoogleSubmitting(true);

    try {
      const result = await authClient.signIn.social({
        provider: 'google',
        callbackURL: '/auth/landing',
        errorCallbackURL: '/login',
      });

      if (result.error) {
        setErrorMessage(formatAuthErrorMessage(result.error, 'Unable to start Google sign-in'));
      }
    } catch {
      setErrorMessage('Network error while starting Google sign-in');
    } finally {
      setGoogleSubmitting(false);
    }
  }

  const activeLayerOption =
    LAYER_OPTIONS.find((item) => item.value === signingLayer) ?? LAYER_OPTIONS[0];

  return (
    <AuthShell
      title={mfaStep ? 'Two-factor verification' : 'Sign in to Qrew'}
      subtitle={
        mfaStep
          ? 'Verify your second factor to complete workspace access.'
          : 'Three-layer signing across Platform, Tenant, and Office scopes.'
      }
      asideBadge="Three-Layer Access"
      asideHeadline="One sign-in, three isolated scopes."
      asideCopy="Qrew verifies your identity first, then resolves live Platform, Tenant, or Office authorization from PostgreSQL to route you directly into your active operational layer."
    >
      {errorMessage ? (
        <div className="mb-4 space-y-2.5">
          <AlertBanner
            tone="error"
            testId="login-error"
            message={errorMessage}
            onDismiss={() => setErrorMessage(null)}
          />
          {unverifiedEmail ? (
            <button
              type="button"
              className="qrew-btn-secondary w-full"
              data-testid="login-resend-verification-btn"
              disabled={resendingVerification}
              onClick={handleResendVerification}
            >
              {resendingVerification ? 'Sending...' : 'Resend verification email'}
            </button>
          ) : null}
        </div>
      ) : null}

      {resendSuccess ? (
        <div className="mb-4">
          <AlertBanner
            tone="success"
            testId="login-resend-verification-success"
            message={`A new verification link has been sent to ${unverifiedEmail}.`}
          />
        </div>
      ) : null}

      {mfaStep ? (
        <form onSubmit={handleMfaVerify} className="space-y-4">
          <div className="flex items-start gap-2.5 rounded-md border border-[var(--status-info-border)] bg-[var(--status-info-bg)] p-3 text-xs text-[var(--text-primary)]">
            <ShieldCheck
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-info)]"
              aria-hidden="true"
            />
            <span>
              {useBackupCode
                ? 'Enter one of your backup recovery codes to continue.'
                : 'Enter the 6-digit code from your authenticator app to continue.'}
            </span>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="login-totp" className="qrew-label">
              {useBackupCode ? 'Backup recovery code' : 'Authenticator code'}
            </label>
            <input
              id="login-totp"
              data-testid="login-totp-input"
              name="mfaCode"
              type="text"
              inputMode={useBackupCode ? 'text' : 'numeric'}
              autoComplete="one-time-code"
              required
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)}
              placeholder={useBackupCode ? 'xxxxxxxx' : '123456'}
              className="qrew-input font-mono tracking-widest"
            />
          </div>

          <div className="space-y-2.5 pt-1">
            <button type="submit" className="qrew-btn-primary w-full" disabled={submitting}>
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              <span>{submitting ? 'Verifying...' : 'Verify and sign in'}</span>
            </button>

            <button
              type="button"
              className="qrew-btn-secondary w-full"
              onClick={() => {
                setErrorMessage(null);
                setMfaCode('');
                setUseBackupCode((prev) => !prev);
              }}
            >
              {useBackupCode ? 'Use authenticator code instead' : 'Use a backup recovery code'}
            </button>

            <button
              type="button"
              className="qrew-btn-secondary w-full"
              onClick={() => {
                setErrorMessage(null);
                setMfaCode('');
                setUseBackupCode(false);
                setMfaStep(false);
                router.replace('/login');
              }}
            >
              Start again
            </button>
          </div>
        </form>
      ) : (
        <div className="space-y-5">
          {/* 3-Layer Signing Mode Selector styled like wiring.qrew dashed workspace tabs */}
          <fieldset className="space-y-2">
            <legend className="qrew-label">Signing Layer</legend>
            <div className="grid grid-cols-4 gap-1 rounded-lg border-[1.5px] border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] p-1">
              {LAYER_OPTIONS.map((option) => {
                const active = signingLayer === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    data-testid={`signing-layer-${option.value}`}
                    aria-pressed={active}
                    onClick={() => {
                      setSigningLayer(option.value);
                      setErrorMessage(null);
                    }}
                    className={
                      active
                        ? 'inline-flex items-center justify-center gap-1.5 rounded-md border border-[var(--accent-border)] bg-[var(--accent-subtle)] px-2 py-1.5 text-xs font-semibold text-[var(--text-link)] shadow-xs'
                        : 'inline-flex items-center justify-center gap-1.5 rounded-md border border-transparent px-2 py-1.5 text-xs font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
                    }
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${option.dotClass}`}
                      aria-hidden="true"
                    />
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">{activeLayerOption?.description}</p>
          </fieldset>

          <form onSubmit={handleEmailSignIn} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="login-email" className="qrew-label">
                Email
              </label>
              <input
                id="login-email"
                name="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="asif@company.com"
                className="qrew-input"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor="login-password" className="qrew-label">
                  Password
                </label>
                <Link
                  href="/forgot-password"
                  data-testid="forgot-password-link"
                  className="text-xs font-medium text-[var(--text-link)] hover:underline"
                >
                  Forgot password?
                </Link>
              </div>
              <PasswordInput
                id="login-password"
                name="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={setPassword}
              />
            </div>

            <button
              type="submit"
              className="qrew-btn-primary w-full"
              disabled={submitting || googleSubmitting}
            >
              {submitting ? 'Signing in...' : 'Sign in'}
            </button>
          </form>

          {showDemoCredentials ? (
            <div
              data-testid="demo-credentials-panel"
              className="qrew-nested-surface space-y-2.5 p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                  <Sparkles className="h-3.5 w-3.5 text-[var(--text-link)]" />
                  <span>Demo Credentials ({DEMO_CREDENTIALS.length})</span>
                </div>
                <span className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--text-primary)]">
                  {DEMO_PASSWORD}
                </span>
              </div>

              <div className="grid grid-cols-4 gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
                {(
                  [
                    { value: 'auto', label: `All (${DEMO_CREDENTIALS.length})` },
                    { value: 'platform', label: 'Platform' },
                    { value: 'tenant', label: 'Tenant' },
                    { value: 'office', label: 'Office' },
                  ] as const
                ).map((tab) => {
                  const active = demoScopeFilter === tab.value;
                  return (
                    <button
                      key={tab.value}
                      type="button"
                      data-testid={`demo-filter-${tab.value}`}
                      onClick={() => setDemoScopeFilter(tab.value)}
                      className={
                        active
                          ? 'rounded-[4px] bg-[var(--accent-subtle)] px-1.5 py-1 text-[10px] font-semibold text-[var(--text-link)]'
                          : 'rounded-[4px] px-1.5 py-1 text-[10px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                {DEMO_CREDENTIALS.filter(
                  (demo) => demoScopeFilter === 'auto' || demo.layer === demoScopeFilter,
                ).map((demo) => (
                  <div
                    key={demo.id}
                    data-testid={`demo-credential-${demo.id}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-[4px] border px-1.5 py-0.5 text-[10px] font-semibold ${demo.badgeClass}`}
                        >
                          {demo.layer === 'platform' ? (
                            <Shield className="h-2.5 w-2.5" aria-hidden="true" />
                          ) : demo.layer === 'tenant' ? (
                            <Building2 className="h-2.5 w-2.5" aria-hidden="true" />
                          ) : (
                            <MapPin className="h-2.5 w-2.5" aria-hidden="true" />
                          )}
                          {demo.label}
                        </span>
                        <span className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                          {demo.role}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
                        {demo.email}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {demo.portalSlug ? (
                        <Link
                          href={`/t/${demo.portalSlug}/login`}
                          data-testid={`fill-demo-${demo.id}`}
                          className="qrew-btn-compact"
                        >
                          Portal
                        </Link>
                      ) : (
                        <button
                          type="button"
                          data-testid={`fill-demo-${demo.id}`}
                          aria-label={`Fill ${demo.label} ${demo.role} demo credentials`}
                          onClick={() => {
                            setErrorMessage(null);
                            setSigningLayer(demo.layer);
                            setEmail(demo.email);
                            setPassword(demo.password);
                          }}
                          className="qrew-btn-compact"
                        >
                          Fill
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid={`launch-demo-${demo.id}`}
                        aria-label={`Launch ${demo.label} ${demo.role} demo`}
                        disabled={submitting}
                        onClick={() => {
                          setSigningLayer(demo.layer);
                          setEmail(demo.email);
                          setPassword(demo.password);
                          void performPortalDemoSignIn(demo);
                        }}
                        className="qrew-btn-compact border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--text-link)] hover:bg-[var(--accent-border)]"
                      >
                        Launch
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                <Terminal className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>
                  Seed once locally with <code>pnpm db:seed:demo</code>.
                </span>
              </div>
            </div>
          ) : null}

          <div className="relative">
            <div className="absolute inset-0 flex items-center" aria-hidden="true">
              <div className="w-full border-t border-[var(--border-default)]" />
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-[var(--bg-surface)] px-2.5 text-[var(--text-muted)]">
                Or continue with
              </span>
            </div>
          </div>

          <button
            type="button"
            className="qrew-btn-secondary w-full"
            data-testid="google-signin-btn"
            disabled={submitting || googleSubmitting}
            onClick={handleGoogleSignIn}
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27c3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10c5.35 0 9.25-3.67 9.25-9.09c0-1.15-.15-1.81-.15-1.81Z"
              />
            </svg>
            <span>{googleSubmitting ? 'Redirecting to Google...' : 'Continue with Google'}</span>
          </button>

          <div className="space-y-1 text-center text-sm text-[var(--text-muted)]">
            <p>
              New to Qrew?{' '}
              <Link
                href="/register"
                className="font-semibold text-[var(--text-link)] hover:underline"
              >
                Create an account
              </Link>
            </p>
            <p className="text-xs">
              Need a verification link?{' '}
              <Link
                href="/verify-email"
                data-testid="resend-verification-link"
                className="font-semibold text-[var(--text-link)] hover:underline"
              >
                Resend verification email
              </Link>
            </p>
          </div>
          <p className="text-center text-xs text-[var(--text-muted)]">
            Invited team members sign in via their organization sub-platform URL (
            <code className="font-mono">/t/&lt;slug&gt;/login</code>).
          </p>
        </div>
      )}
    </AuthShell>
  );
}
