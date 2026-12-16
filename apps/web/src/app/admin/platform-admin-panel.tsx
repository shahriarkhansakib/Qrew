'use client';

import type {
  AuthenticatedUserDto,
  PaginatedPlatformTenantsResponse,
  PlatformAdminListItemDto,
  PlatformRoleKeyDto,
  PlatformSecuritySettingsDto,
  PlatformStatusDto,
  PlatformTenantSummaryDto,
} from '@qrew/contracts';
import {
  Activity,
  ArrowRight,
  Building2,
  KeyRound,
  LayoutDashboard,
  Search,
  Server,
  Shield,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { PasswordInput } from '@/components/password-input';
import { AppShell, type AppShellNavItem } from '@/components/ui/app-shell';
import { CopyButton } from '@/components/ui/copy-button';
import { StatCard } from '@/components/ui/stat-card';
import { StatusBadge } from '@/components/ui/status-badge';
import { AlertBanner } from '@/components/ui/toast-banner';
import { authClient } from '@/lib/auth-client';
import { extractTotpSecret, getInitials, readApiErrorMessage } from '@/lib/ui-utils';

type PlatformTab = 'overview' | 'security' | 'admins' | 'tenants';

const TAB_TITLES: Record<PlatformTab, string> = {
  overview: 'Platform Dashboard',
  security: 'Platform Security & 2FA',
  admins: 'Platform Administrators',
  tenants: 'Tenant Oversight',
};

interface PlatformAdminPanelProps {
  readonly initialUser: AuthenticatedUserDto;
  readonly initialStatus: PlatformStatusDto | null;
  readonly initialAdmins: PlatformAdminListItemDto[];
  readonly initialTenants: PlatformTenantSummaryDto[];
  readonly initialRequirePlatformMfa: boolean;
  readonly roleKey: PlatformRoleKeyDto;
}

export function PlatformAdminPanel({
  initialUser,
  initialStatus,
  initialAdmins,
  initialTenants,
  initialRequirePlatformMfa,
  roleKey,
}: PlatformAdminPanelProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<PlatformTab>('overview');
  const [admins, setAdmins] = useState<PlatformAdminListItemDto[]>(initialAdmins);
  const [tenants, setTenants] = useState<PlatformTenantSummaryDto[]>(initialTenants);
  const [mfaEnabled, setMfaEnabled] = useState(initialUser.mfaEnabled);
  const [requirePlatformMfa, setRequirePlatformMfa] = useState(
    initialStatus?.requirePlatformMfa ?? initialRequirePlatformMfa,
  );

  const [email, setEmail] = useState('');
  const [submittingProvision, setSubmittingProvision] = useState(false);
  const [submittingPolicy, setSubmittingPolicy] = useState(false);

  const [setupPassword, setSetupPassword] = useState('');
  const [totpURI, setTotpURI] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<readonly string[]>([]);
  const [verificationCode, setVerificationCode] = useState('');
  const [disablePassword, setDisablePassword] = useState('');
  const [submittingPersonalMfa, setSubmittingPersonalMfa] = useState(false);

  const [adminSearch, setAdminSearch] = useState('');
  const [tenantSearch, setTenantSearch] = useState('');

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const effectiveRoleKey = initialStatus?.roleKey ?? roleKey;
  const isSuperAdmin = effectiveRoleKey === 'super_admin';
  const totpSecret = totpURI ? extractTotpSecret(totpURI) : null;

  async function handleSignOut() {
    await authClient.signOut();
    router.push('/login');
    router.refresh();
  }

  async function refreshAdmins() {
    const res = await fetch('/api/v1/platform/admins', {
      method: 'GET',
      credentials: 'same-origin',
    });
    if (res.ok) {
      const updated = (await res.json()) as PlatformAdminListItemDto[];
      setAdmins(updated);
    }
  }

  async function refreshTenants() {
    const res = await fetch('/api/v1/platform/tenants?page=1&pageSize=100', {
      method: 'GET',
      credentials: 'same-origin',
    });
    if (res.ok) {
      const updated = (await res.json()) as PaginatedPlatformTenantsResponse;
      setTenants(updated.items);
    }
  }

  async function handleToggleAdminStatus(admin: PlatformAdminListItemDto) {
    setErrorMessage(null);
    setSuccessMessage(null);
    const nextStatus = admin.status === 'active' ? 'revoked' : 'active';
    try {
      const res = await fetch(`/api/v1/platform/admins/${admin.id}/status`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        setErrorMessage(await readApiErrorMessage(res, 'Unable to update administrator status'));
        return;
      }
      setSuccessMessage(`Platform admin ${admin.email} is now ${nextStatus}.`);
      await refreshAdmins();
    } catch {
      setErrorMessage('Network error while updating administrator status');
    }
  }

  async function handleToggleTenantStatus(tenant: PlatformTenantSummaryDto) {
    setErrorMessage(null);
    setSuccessMessage(null);
    const nextStatus = tenant.status === 'active' ? 'suspended' : 'active';
    try {
      const res = await fetch(`/api/v1/platform/tenants/${tenant.id}/status`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        setErrorMessage(await readApiErrorMessage(res, 'Unable to update tenant status'));
        return;
      }
      setSuccessMessage(`Tenant ${tenant.name} is now ${nextStatus}.`);
      await refreshTenants();
    } catch {
      setErrorMessage('Network error while updating tenant status');
    }
  }

  async function handleTogglePlatformMfa() {
    setSubmittingPolicy(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    const nextValue = !requirePlatformMfa;
    try {
      const res = await fetch('/api/v1/platform/security-settings', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ requirePlatformMfa: nextValue }),
      });

      if (!res.ok) {
        setErrorMessage(await readApiErrorMessage(res, 'Unable to update platform MFA setting'));
        return;
      }

      const updated = (await res.json()) as PlatformSecuritySettingsDto;
      setRequirePlatformMfa(updated.requirePlatformMfa);
      setSuccessMessage(
        updated.requirePlatformMfa
          ? 'Platform-wide 2FA requirement is now ON.'
          : 'Platform-wide 2FA requirement is now OFF.',
      );
      router.refresh();
    } catch {
      setErrorMessage('Network error while updating platform security settings');
    } finally {
      setSubmittingPolicy(false);
    }
  }

  async function handleEnablePersonalMfa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmittingPersonalMfa(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const result = await authClient.twoFactor.enable({ password: setupPassword });
      if (result.error) {
        setErrorMessage(result.error.message ?? 'Unable to initialize 2FA setup');
        return;
      }

      const data = result.data as { totpURI?: string; backupCodes?: string[] } | null;
      if (!data?.totpURI) {
        setErrorMessage('Authenticator setup response did not include a TOTP URI');
        return;
      }

      setTotpURI(data.totpURI);
      setBackupCodes(Array.isArray(data.backupCodes) ? data.backupCodes : []);
      setSetupPassword('');
    } catch {
      setErrorMessage('Network error while initializing 2FA setup');
    } finally {
      setSubmittingPersonalMfa(false);
    }
  }

  async function handleVerifyPersonalMfa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmittingPersonalMfa(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const result = await authClient.twoFactor.verifyTotp({
        code: verificationCode.trim(),
      });
      if (result.error) {
        setErrorMessage(result.error.message ?? 'Invalid 6-digit verification code');
        return;
      }

      setMfaEnabled(true);
      setTotpURI(null);
      setBackupCodes([]);
      setVerificationCode('');
      setSuccessMessage('Personal 2FA is now enabled.');
      await refreshAdmins();
      router.refresh();
    } catch {
      setErrorMessage('Network error while verifying TOTP code');
    } finally {
      setSubmittingPersonalMfa(false);
    }
  }

  async function handleDisablePersonalMfa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmittingPersonalMfa(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const result = await authClient.twoFactor.disable({ password: disablePassword });
      if (result.error) {
        setErrorMessage(result.error.message ?? 'Unable to disable personal 2FA');
        return;
      }

      setMfaEnabled(false);
      setDisablePassword('');
      setSuccessMessage('Personal 2FA has been disabled.');
      await refreshAdmins();
      router.refresh();
    } catch {
      setErrorMessage('Network error while disabling 2FA');
    } finally {
      setSubmittingPersonalMfa(false);
    }
  }

  async function handleProvisionAdmin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmittingProvision(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const normalizedEmail = email.trim().toLowerCase();
      const res = await fetch('/api/v1/platform/admins', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          email: normalizedEmail,
          roleKey: 'platform_admin',
        }),
      });

      if (!res.ok) {
        setErrorMessage(
          await readApiErrorMessage(res, 'Unable to provision platform administrator'),
        );
        return;
      }

      setEmail('');
      setSuccessMessage(`Provisioned ${normalizedEmail} as platform_admin.`);
      await refreshAdmins();
    } catch {
      setErrorMessage('Network error while provisioning platform administrator');
    } finally {
      setSubmittingProvision(false);
    }
  }

  const filteredAdmins = admins.filter((admin) => {
    const q = adminSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      admin.name.toLowerCase().includes(q) ||
      admin.email.toLowerCase().includes(q) ||
      admin.roleKey.toLowerCase().includes(q)
    );
  });

  const filteredTenants = tenants.filter((tenant) => {
    const q = tenantSearch.trim().toLowerCase();
    if (!q) return true;
    return tenant.name.toLowerCase().includes(q) || tenant.slug.toLowerCase().includes(q);
  });

  const navItems: AppShellNavItem[] = [
    {
      key: 'overview',
      label: 'Platform Overview',
      testId: 'nav-tab-overview',
      icon: <LayoutDashboard className="h-[18px] w-[18px]" aria-hidden="true" />,
      active: activeTab === 'overview',
      onClick: () => setActiveTab('overview'),
    },
    {
      key: 'security',
      label: 'Security & 2FA',
      testId: 'nav-tab-security',
      icon: <Shield className="h-[18px] w-[18px]" aria-hidden="true" />,
      active: activeTab === 'security',
      dividerBefore: true,
      onClick: () => setActiveTab('security'),
    },
    {
      key: 'admins',
      label: 'Administrators',
      testId: 'nav-tab-admins',
      icon: <Users className="h-[18px] w-[18px]" aria-hidden="true" />,
      active: activeTab === 'admins',
      badge: `${admins.length}`,
      onClick: () => setActiveTab('admins'),
    },
    {
      key: 'tenants',
      label: 'Tenant Oversight',
      testId: 'nav-tab-tenants',
      icon: <Building2 className="h-[18px] w-[18px]" aria-hidden="true" />,
      active: activeTab === 'tenants',
      badge: `${tenants.length}`,
      dividerBefore: true,
      onClick: () => setActiveTab('tenants'),
    },
    {
      key: 'monitoring',
      label: 'System Monitoring',
      href: '/admin/monitoring',
      icon: <Activity className="h-[18px] w-[18px]" aria-hidden="true" />,
      testId: 'open-system-monitoring-link',
      dividerBefore: true,
    },
  ];

  const domainSubPath = activeTab === 'overview' ? '' : `/${activeTab}`;

  return (
    <AppShell
      testId="platform-admin-panel"
      workspace="platform"
      scopeLabel="Platform Admin"
      domainBadgeText={`app.qrew.com/admin${domainSubPath}`}
      title={TAB_TITLES[activeTab]}
      subtitle={
        <div data-testid="admin-user-email" className="flex flex-wrap items-center gap-1.5">
          <span>Signed in as</span>
          <strong className="text-[var(--text-primary)]">{initialUser.email}</strong>
          <span>· Role:</span>
          <StatusBadge value={effectiveRoleKey} testId="admin-role-badge" />
          <span>· Personal 2FA:</span>
          <StatusBadge value={mfaEnabled ? 'Enabled' : 'Disabled'} testId="platform-mfa-status" />
        </div>
      }
      navItems={navItems}
      onSignOut={handleSignOut}
      sidebarTopSlot={
        <div className="rounded-md border border-[var(--accent-border)] bg-[var(--accent-subtle)] p-2.5">
          <div className="text-[10px] font-semibold tracking-wider text-[var(--text-link)] uppercase">
            Privileged Operator Scope
          </div>
          <div className="mt-1 text-[11.5px] leading-snug text-[var(--text-muted)]">
            Platform governance is isolated from customer tenant workspaces.
          </div>
        </div>
      }
      sidebarFooterSlot={
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[var(--accent-default)] text-xs font-bold text-white">
            {getInitials(initialUser.name || initialUser.email)}
          </div>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
              {initialUser.name}
            </div>
            <div className="truncate text-[11px] text-[var(--text-muted)]">{initialUser.email}</div>
          </div>
        </div>
      }
    >
      {!requirePlatformMfa ? (
        <AlertBanner
          tone="warning"
          testId="mfa-policy-off-banner"
          message={
            <>
              Platform-wide 2FA requirement is currently <strong>OFF</strong> (optional). Enable it
              in Security &amp; 2FA whenever enforcement is needed.
            </>
          }
        />
      ) : null}

      {errorMessage ? (
        <AlertBanner
          tone="error"
          testId="platform-admin-error"
          message={errorMessage}
          onDismiss={() => setErrorMessage(null)}
        />
      ) : null}

      {successMessage ? (
        <AlertBanner
          tone="success"
          testId="provision-success"
          message={successMessage}
          onDismiss={() => setSuccessMessage(null)}
        />
      ) : null}

      {/* 1. PLATFORM OVERVIEW */}
      {activeTab === 'overview' ? (
        <div className="space-y-6" data-testid="platform-view-overview">
          <section id="overview" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Platform Status"
              value={initialStatus?.status ?? 'ok'}
              caption="Core control plane"
              icon={<Server className="h-[18px] w-[18px]" aria-hidden="true" />}
              accent="emerald"
            />
            <StatCard
              label="Total Tenants"
              value={initialStatus?.totalTenants ?? 0}
              caption={`${tenants.filter((t) => t.status === 'active').length} active organizations`}
              icon={<Building2 className="h-[18px] w-[18px]" aria-hidden="true" />}
              testId="platform-total-tenants"
              accent="panel"
            />
            <StatCard
              label="Platform Admins"
              value={admins.length}
              caption={`${admins.filter((a) => a.mfaEnabled).length} MFA enrolled`}
              icon={<Users className="h-[18px] w-[18px]" aria-hidden="true" />}
              accent="sky"
            />
            <StatCard
              label="Platform 2FA Policy"
              value={requirePlatformMfa ? 'Required (ON)' : 'Optional (OFF)'}
              caption={requirePlatformMfa ? 'Strict operator MFA active' : 'Enforcement paused'}
              icon={<ShieldCheck className="h-[18px] w-[18px]" aria-hidden="true" />}
              testId="platform-mfa-policy-status"
              accent={requirePlatformMfa ? 'emerald' : 'amber'}
            />
          </section>

          <section className="qrew-card-surface p-6">
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              Control Plane Sections
            </h2>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Select a section from the sidebar or jump directly below.
            </p>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <button
                type="button"
                onClick={() => setActiveTab('security')}
                className="qrew-nested-surface flex items-center justify-between gap-3 p-4 text-left transition-colors hover:border-[var(--text-link)]"
              >
                <div>
                  <div className="text-xs font-semibold text-[var(--text-muted)] uppercase">
                    Security &amp; 2FA
                  </div>
                  <div className="mt-1 text-sm font-semibold text-[var(--text-primary)]">
                    Policy &amp; TOTP
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('admins')}
                className="qrew-nested-surface flex items-center justify-between gap-3 p-4 text-left transition-colors hover:border-[var(--text-link)]"
              >
                <div>
                  <div className="text-xs font-semibold text-[var(--text-muted)] uppercase">
                    Administrators
                  </div>
                  <div className="mt-1 text-sm font-semibold text-[var(--text-primary)]">
                    {admins.length} operators
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('tenants')}
                className="qrew-nested-surface flex items-center justify-between gap-3 p-4 text-left transition-colors hover:border-[var(--text-link)]"
              >
                <div>
                  <div className="text-xs font-semibold text-[var(--text-muted)] uppercase">
                    Tenant Oversight
                  </div>
                  <div className="mt-1 text-sm font-semibold text-[var(--text-primary)]">
                    {tenants.length} organizations
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
              </button>

              <Link
                href="/admin/monitoring"
                className="qrew-nested-surface flex items-center justify-between gap-3 p-4 text-left transition-colors hover:border-[var(--text-link)]"
              >
                <div>
                  <div className="text-xs font-semibold text-[var(--text-muted)] uppercase">
                    Monitoring
                  </div>
                  <div className="mt-1 text-sm font-semibold text-[var(--text-primary)]">
                    Health &amp; Audit
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
              </Link>
            </div>
          </section>
        </div>
      ) : null}

      {/* 2. PLATFORM SECURITY & 2FA */}
      {activeTab === 'security' ? (
        <section
          id="security"
          className="qrew-card-surface overflow-hidden"
          data-testid="platform-security-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-md bg-[var(--accent-subtle)] text-[var(--text-link)]">
                <KeyRound className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                  Platform Security &amp; 2FA
                </h2>
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  Manage global platform MFA enforcement and your personal authenticator factor.
                </p>
              </div>
            </div>
            <StatusBadge value={mfaEnabled ? 'Enabled' : 'Disabled'} />
          </div>

          <div className="grid gap-5 p-5 lg:grid-cols-2">
            <div className="qrew-nested-surface p-4">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Global Enforcement Policy
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                When active, all platform operators must enroll and verify TOTP before unlocking
                administrative endpoints.
              </p>

              <div className="mt-4">
                {isSuperAdmin ? (
                  <div className="space-y-2.5">
                    <button
                      type="button"
                      className="qrew-btn-primary"
                      data-testid="toggle-platform-mfa-btn"
                      disabled={submittingPolicy}
                      onClick={handleTogglePlatformMfa}
                    >
                      <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {submittingPolicy
                          ? 'Updating...'
                          : requirePlatformMfa
                            ? 'Turn OFF platform 2FA requirement'
                            : 'Turn ON platform 2FA requirement'}
                      </span>
                    </button>
                    {!requirePlatformMfa && !mfaEnabled ? (
                      <p className="text-xs text-[var(--status-warning)]">
                        Enable your personal 2FA first before turning on platform-wide enforcement
                        so you do not lock yourself out.
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <p className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-muted)]">
                    Only a <code>super_admin</code> can toggle platform-wide 2FA enforcement.
                  </p>
                )}
              </div>
            </div>

            <div className="qrew-nested-surface p-4">
              <h3 className="mb-3 text-sm font-semibold text-[var(--text-primary)]">
                Your Personal 2FA
              </h3>

              {!mfaEnabled ? (
                !totpURI ? (
                  <form onSubmit={handleEnablePersonalMfa} className="space-y-3">
                    <div className="space-y-1.5">
                      <label htmlFor="panel-mfa-password" className="qrew-label">
                        Confirm password to set up 2FA
                      </label>
                      <PasswordInput
                        id="panel-mfa-password"
                        name="setupPassword"
                        required
                        autoComplete="current-password"
                        value={setupPassword}
                        onChange={setSetupPassword}
                      />
                    </div>
                    <button
                      type="submit"
                      className="qrew-btn-primary"
                      disabled={submittingPersonalMfa}
                    >
                      {submittingPersonalMfa ? 'Generating key...' : 'Set up personal 2FA'}
                    </button>
                  </form>
                ) : (
                  <div className="space-y-4">
                    <div className="space-y-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5 text-xs">
                      {totpSecret ? (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span>
                            Manual setup key:{' '}
                            <code
                              data-testid="panel-mfa-secret"
                              className="font-mono font-semibold text-[var(--text-link)]"
                            >
                              {totpSecret}
                            </code>
                          </span>
                          <CopyButton value={totpSecret} label="Copy key" />
                        </div>
                      ) : null}
                      <div className="break-all">
                        <span className="text-[var(--text-muted)]">TOTP URI: </span>
                        <code data-testid="panel-mfa-totp-uri" className="font-mono">
                          {totpURI}
                        </code>
                      </div>
                      {backupCodes.length > 0 ? (
                        <div className="text-[var(--text-muted)]">
                          Backup codes: <code className="font-mono">{backupCodes.join(', ')}</code>
                        </div>
                      ) : null}
                    </div>

                    <form onSubmit={handleVerifyPersonalMfa} className="space-y-3">
                      <div className="space-y-1.5">
                        <label htmlFor="panel-mfa-code" className="qrew-label">
                          Enter 6-digit verification code
                        </label>
                        <input
                          id="panel-mfa-code"
                          name="verificationCode"
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          required
                          value={verificationCode}
                          onChange={(e) => setVerificationCode(e.target.value)}
                          placeholder="123456"
                          className="qrew-input font-mono tracking-widest"
                        />
                      </div>
                      <button
                        type="submit"
                        className="qrew-btn-primary"
                        disabled={submittingPersonalMfa}
                      >
                        {submittingPersonalMfa ? 'Verifying...' : 'Verify & activate personal 2FA'}
                      </button>
                    </form>
                  </div>
                )
              ) : requirePlatformMfa ? (
                <div className="rounded-md border border-[var(--status-success-border)] bg-[var(--status-success-bg)] p-3 text-xs text-[var(--status-success)]">
                  Personal 2FA is active. Turn off the platform-wide 2FA requirement first before
                  disabling your personal authenticator.
                </div>
              ) : (
                <form onSubmit={handleDisablePersonalMfa} className="space-y-3">
                  <div className="space-y-1.5">
                    <label htmlFor="panel-disable-mfa-password" className="qrew-label">
                      Confirm password to disable your 2FA
                    </label>
                    <PasswordInput
                      id="panel-disable-mfa-password"
                      name="disablePassword"
                      required
                      autoComplete="current-password"
                      value={disablePassword}
                      onChange={setDisablePassword}
                    />
                  </div>
                  <button
                    type="submit"
                    className="qrew-btn-secondary"
                    disabled={submittingPersonalMfa}
                  >
                    {submittingPersonalMfa ? 'Disabling...' : 'Disable personal 2FA'}
                  </button>
                </form>
              )}
            </div>
          </div>
        </section>
      ) : null}

      {/* 3. ADMINISTRATORS */}
      {activeTab === 'admins' ? (
        <div id="admins" className="grid gap-5 xl:grid-cols-12" data-testid="platform-view-admins">
          <section
            className={`qrew-card-surface overflow-hidden ${isSuperAdmin ? 'xl:col-span-8' : 'xl:col-span-12'}`}
          >
            <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                Platform Administrators ({filteredAdmins.length})
              </h2>
              <div className="relative min-w-[200px] sm:w-56">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  aria-label="Search platform administrators"
                  placeholder="Search admins..."
                  value={adminSearch}
                  onChange={(e) => setAdminSearch(e.target.value)}
                  className="qrew-input pl-8 text-xs"
                />
              </div>
            </div>

            {filteredAdmins.length === 0 ? (
              <p className="px-5 py-8 text-center text-[13px] text-[var(--text-muted)]">
                No platform administrators found.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table
                  className="w-full border-collapse text-left text-[13px]"
                  data-testid="platform-admins-table"
                >
                  <thead>
                    <tr className="qrew-table-th">
                      <th className="px-4 py-2.5">Administrator</th>
                      <th className="px-4 py-2.5">Role</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">MFA</th>
                      {isSuperAdmin ? <th className="px-4 py-2.5 text-right">Action</th> : null}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {filteredAdmins.map((admin) => (
                      <tr
                        key={admin.id}
                        data-testid={`admin-row-${admin.email}`}
                        className="qrew-table-row"
                      >
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[var(--text-primary)]">
                            {admin.name}
                          </div>
                          <div className="text-xs text-[var(--text-muted)]">{admin.email}</div>
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge value={admin.roleKey} />
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge value={admin.status} />
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge value={admin.mfaEnabled ? 'Enabled' : 'Pending'} />
                        </td>
                        {isSuperAdmin ? (
                          <td className="px-4 py-3 text-right">
                            {admin.roleKey !== 'super_admin' ? (
                              <button
                                type="button"
                                className={
                                  admin.status === 'active'
                                    ? 'qrew-btn-danger-soft'
                                    : 'qrew-btn-compact'
                                }
                                data-testid={`toggle-admin-status-${admin.email}`}
                                onClick={() => handleToggleAdminStatus(admin)}
                              >
                                {admin.status === 'active' ? 'Revoke' : 'Restore'}
                              </button>
                            ) : (
                              <span className="text-xs text-[var(--text-muted)]">—</span>
                            )}
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {isSuperAdmin ? (
            <section className="qrew-card-surface flex flex-col xl:col-span-4">
              <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-5 py-4">
                <UserPlus className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                  Provision Platform Admin
                </h2>
              </div>

              <div className="flex-1 p-5">
                <p className="mb-4 text-xs leading-relaxed text-[var(--text-muted)]">
                  Target account must already exist, have a verified email address, and belong to
                  zero customer tenants.
                </p>

                <form onSubmit={handleProvisionAdmin} className="space-y-3.5">
                  <div className="space-y-1.5">
                    <label htmlFor="provision-admin-email" className="qrew-label">
                      Verified user email
                    </label>
                    <input
                      id="provision-admin-email"
                      name="email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="operator@qrew.io"
                      className="qrew-input"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="provision-admin-role" className="qrew-label">
                      Platform role
                    </label>
                    <select
                      id="provision-admin-role"
                      name="roleKey"
                      value="platform_admin"
                      disabled
                      className="qrew-select"
                    >
                      <option value="platform_admin">platform_admin</option>
                    </select>
                  </div>

                  <button
                    type="submit"
                    className="qrew-btn-primary w-full"
                    disabled={submittingProvision}
                  >
                    <UserPlus className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {submittingProvision ? 'Provisioning...' : 'Provision platform admin'}
                    </span>
                  </button>
                </form>
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      {/* 4. TENANT OVERSIGHT */}
      {activeTab === 'tenants' ? (
        <section
          id="tenants"
          className="qrew-card-surface overflow-hidden"
          data-testid="platform-view-tenants"
        >
          <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                Tenant Oversight ({filteredTenants.length})
              </h2>
            </div>
            <div className="relative min-w-[200px] sm:w-64">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="Search customer tenants"
                placeholder="Search tenant name or slug..."
                value={tenantSearch}
                onChange={(e) => setTenantSearch(e.target.value)}
                className="qrew-input pl-8 text-xs"
              />
            </div>
          </div>

          {filteredTenants.length === 0 ? (
            <p className="px-5 py-8 text-center text-[13px] text-[var(--text-muted)]">
              No customer tenants found.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table
                className="w-full border-collapse text-left text-[13px]"
                data-testid="platform-tenants-table"
              >
                <thead>
                  <tr className="qrew-table-th">
                    <th className="px-4 py-2.5">Name</th>
                    <th className="px-4 py-2.5">Slug</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Members</th>
                    <th className="px-4 py-2.5">Offices</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {filteredTenants.map((tenant) => (
                    <tr
                      key={tenant.id}
                      data-testid={`platform-tenant-row-${tenant.slug}`}
                      className="qrew-table-row"
                    >
                      <td className="px-4 py-3 font-semibold text-[var(--text-primary)]">
                        {tenant.name}
                      </td>
                      <td className="px-4 py-3">
                        <code className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-xs text-[var(--text-muted)]">
                          {tenant.slug}
                        </code>
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge
                          value={tenant.status}
                          testId={`tenant-status-${tenant.slug}`}
                        />
                      </td>
                      <td className="px-4 py-3 text-[var(--text-primary)]">{tenant.memberCount}</td>
                      <td className="px-4 py-3 text-[var(--text-primary)]">{tenant.officeCount}</td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          className={
                            tenant.status === 'active' ? 'qrew-btn-danger-soft' : 'qrew-btn-compact'
                          }
                          data-testid={`toggle-tenant-status-${tenant.slug}`}
                          onClick={() => handleToggleTenantStatus(tenant)}
                        >
                          {tenant.status === 'active' ? 'Suspend' : 'Reactivate'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
    </AppShell>
  );
}
