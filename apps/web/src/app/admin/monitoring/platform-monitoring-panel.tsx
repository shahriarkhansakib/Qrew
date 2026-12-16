'use client';

import type {
  AuditLogDto,
  AuthenticatedUserDto,
  HealthResponse,
  PaginatedPlatformTenantsResponse,
  PlatformAdminListItemDto,
  PlatformRoleKeyDto,
  PlatformStatusDto,
  PlatformTenantSummaryDto,
} from '@qrew/contracts';
import {
  Activity,
  ArrowLeft,
  Building2,
  Database,
  LayoutDashboard,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AppShell, type AppShellNavItem } from '@/components/ui/app-shell';
import { AuditLogTable } from '@/components/ui/audit-log-table';
import { StatCard } from '@/components/ui/stat-card';
import { StatusBadge } from '@/components/ui/status-badge';
import { authClient } from '@/lib/auth-client';
import { getInitials } from '@/lib/ui-utils';

interface PlatformMonitoringPanelProps {
  readonly initialUser: AuthenticatedUserDto;
  readonly initialHealth: HealthResponse | null;
  readonly initialStatus: PlatformStatusDto | null;
  readonly initialAdmins: PlatformAdminListItemDto[];
  readonly initialTenants: PlatformTenantSummaryDto[];
  readonly initialAuditLogs: AuditLogDto[];
  readonly initialRequirePlatformMfa: boolean;
  readonly roleKey: PlatformRoleKeyDto;
}

type MonitoringTab = 'overview' | 'fleet' | 'audit';

export function PlatformMonitoringPanel({
  initialUser,
  initialHealth,
  initialStatus,
  initialAdmins,
  initialTenants,
  initialAuditLogs,
  initialRequirePlatformMfa,
  roleKey,
}: PlatformMonitoringPanelProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<MonitoringTab>('overview');
  const [health, setHealth] = useState<HealthResponse | null>(initialHealth);
  const [status, setStatus] = useState<PlatformStatusDto | null>(initialStatus);
  const [admins, setAdmins] = useState<PlatformAdminListItemDto[]>(initialAdmins);
  const [tenants, setTenants] = useState<PlatformTenantSummaryDto[]>(initialTenants);
  const [auditLogs, setAuditLogs] = useState<AuditLogDto[]>(initialAuditLogs);
  const [refreshing, setRefreshing] = useState(false);
  const [tenantSearch, setTenantSearch] = useState('');

  async function handleRefreshAll() {
    setRefreshing(true);
    try {
      const [healthRes, statusRes, adminsRes, tenantsRes, auditRes] = await Promise.all([
        fetch('/api/health', { method: 'GET', cache: 'no-store' }),
        fetch('/api/v1/platform/status', { method: 'GET', credentials: 'same-origin' }),
        fetch('/api/v1/platform/admins', { method: 'GET', credentials: 'same-origin' }),
        fetch('/api/v1/platform/tenants?page=1&pageSize=100', {
          method: 'GET',
          credentials: 'same-origin',
        }),
        fetch('/api/v1/platform/audit-logs?limit=100', {
          method: 'GET',
          credentials: 'same-origin',
        }),
      ]);

      if (healthRes.ok || healthRes.status === 503) {
        setHealth((await healthRes.json()) as HealthResponse);
      }
      if (statusRes.ok) setStatus((await statusRes.json()) as PlatformStatusDto);
      if (adminsRes.ok) setAdmins((await adminsRes.json()) as PlatformAdminListItemDto[]);
      if (tenantsRes.ok) {
        const data = (await tenantsRes.json()) as PaginatedPlatformTenantsResponse;
        setTenants(data.items);
      }
      if (auditRes.ok) setAuditLogs((await auditRes.json()) as AuditLogDto[]);
    } finally {
      setRefreshing(false);
    }
  }

  async function handleSignOut() {
    await authClient.signOut();
    router.push('/login');
    router.refresh();
  }

  const activeAdmins = admins.filter((a) => a.status === 'active');
  const mfaEnrolledAdmins = activeAdmins.filter((a) => a.mfaEnabled).length;
  const activeTenants = tenants.filter((t) => t.status === 'active').length;
  const suspendedTenants = tenants.filter((t) => t.status === 'suspended').length;
  const totalMembers = tenants.reduce((acc, t) => acc + t.memberCount, 0);
  const totalOffices = tenants.reduce((acc, t) => acc + t.officeCount, 0);
  const requireMfa = status?.requirePlatformMfa ?? initialRequirePlatformMfa;
  const effectiveRoleKey = status?.roleKey ?? roleKey;

  const filteredTenants = tenants.filter((tenant) => {
    const q = tenantSearch.trim().toLowerCase();
    if (!q) return true;
    return tenant.name.toLowerCase().includes(q) || tenant.slug.toLowerCase().includes(q);
  });

  const navItems: AppShellNavItem[] = [
    {
      key: 'controls',
      label: 'Platform Controls',
      href: '/admin',
      icon: <LayoutDashboard className="h-[18px] w-[18px]" aria-hidden="true" />,
    },
    {
      key: 'monitoring',
      label: 'System Monitoring',
      icon: <Activity className="h-[18px] w-[18px]" aria-hidden="true" />,
      active: activeTab === 'overview',
      onClick: () => setActiveTab('overview'),
      testId: 'nav-tab-monitoring',
      dividerBefore: true,
    },
    {
      key: 'fleet',
      label: 'Tenant Fleet',
      icon: <Building2 className="h-[18px] w-[18px]" aria-hidden="true" />,
      badge: `${tenants.length}`,
      active: activeTab === 'fleet',
      onClick: () => setActiveTab('fleet'),
      testId: 'nav-tab-fleet',
      dividerBefore: true,
    },
    {
      key: 'audit',
      label: 'Global Audit Stream',
      icon: <ShieldCheck className="h-[18px] w-[18px]" aria-hidden="true" />,
      badge: `${auditLogs.length}`,
      active: activeTab === 'audit',
      onClick: () => setActiveTab('audit'),
      testId: 'nav-tab-audit',
    },
  ];

  return (
    <AppShell
      testId="platform-monitoring-panel"
      workspace="platform"
      scopeLabel="Platform Telemetry"
      domainBadgeText="app.qrew.com/admin/monitoring"
      title="Qrew System Monitoring"
      subtitle={
        <div className="flex flex-wrap items-center gap-1.5">
          <span>Operator:</span>
          <strong className="text-[var(--text-primary)]">{initialUser.email}</strong>
          <StatusBadge value={effectiveRoleKey} />
        </div>
      }
      navItems={navItems}
      onSignOut={handleSignOut}
      topbarLeftActions={
        <Link href="/admin" className="qrew-topbar-dashed-btn">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back to admin controls</span>
        </Link>
      }
      headerActions={
        <button
          type="button"
          className="qrew-btn-secondary"
          data-testid="refresh-system-monitoring-btn"
          disabled={refreshing}
          onClick={handleRefreshAll}
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{refreshing ? 'Refreshing...' : 'Refresh telemetry'}</span>
        </button>
      }
      sidebarTopSlot={
        <div className="rounded-md border border-[var(--status-success-border)] bg-[var(--status-success-bg)] p-2.5">
          <div className="text-[10px] font-semibold tracking-wider text-[var(--status-success)] uppercase">
            Live Readiness
          </div>
          <div className="mt-1 flex items-center justify-between text-xs text-[var(--text-primary)]">
            <span>API / PostgreSQL</span>
            <span className="font-mono font-semibold text-[var(--status-success)]">
              {health?.status ?? 'unknown'} / {health?.database ?? 'unknown'}
            </span>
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
      {/* Service & Database Readiness KPIs */}
      {activeTab === 'overview' && (
        <section data-testid="system-health-card" className="space-y-3">
          <h2 className="text-xs font-semibold tracking-[0.8px] text-[var(--text-muted)] uppercase">
            Service &amp; Database Readiness
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            <StatCard
              label="API Status"
              value={health?.status ?? 'unknown'}
              caption="Hono REST & OpenAPI"
              icon={<Server className="h-[18px] w-[18px]" aria-hidden="true" />}
              testId="health-api-status"
              accent={health?.status === 'ok' ? 'emerald' : 'amber'}
            />
            <StatCard
              label="PostgreSQL 18"
              value={health?.database ?? 'unknown'}
              caption="Primary relational store"
              icon={<Database className="h-[18px] w-[18px]" aria-hidden="true" />}
              testId="health-db-status"
              accent={health?.database === 'connected' ? 'emerald' : 'rose'}
            />
            <StatCard
              label="Platform 2FA Policy"
              value={requireMfa ? 'Required (ON)' : 'Optional (OFF)'}
              caption="Global admin policy"
              icon={<ShieldCheck className="h-[18px] w-[18px]" aria-hidden="true" />}
              accent={requireMfa ? 'emerald' : 'amber'}
            />
            <StatCard
              label="Admin MFA Coverage"
              value={`${mfaEnrolledAdmins} / ${activeAdmins.length} active`}
              caption="Enrolled operators"
              icon={<Users className="h-[18px] w-[18px]" aria-hidden="true" />}
              accent="sky"
            />
            <StatCard
              label="Tenant Fleet"
              value={`${activeTenants} active · ${suspendedTenants} suspended`}
              caption={`${totalMembers} active members · ${totalOffices} active offices`}
              icon={<Building2 className="h-[18px] w-[18px]" aria-hidden="true" />}
              accent="panel"
            />
          </div>
        </section>
      )}

      {/* Tenant Fleet Health */}
      {activeTab === 'fleet' && (
        <section id="fleet" className="qrew-card-surface overflow-hidden">
          <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                Tenant Fleet Health ({filteredTenants.length})
              </h2>
            </div>

            <div className="relative min-w-[200px] sm:w-64">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="Search tenant fleet"
                placeholder="Search tenants..."
                value={tenantSearch}
                onChange={(e) => setTenantSearch(e.target.value)}
                className="qrew-input pl-8 text-xs"
              />
            </div>
          </div>

          {filteredTenants.length === 0 ? (
            <p className="px-5 py-8 text-center text-[13px] text-[var(--text-muted)]">
              No tenants provisioned yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table
                className="w-full border-collapse text-left text-[13px]"
                data-testid="monitoring-tenants-table"
              >
                <thead>
                  <tr className="qrew-table-th">
                    <th className="px-4 py-2.5">Name</th>
                    <th className="px-4 py-2.5">Slug</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Active Members</th>
                    <th className="px-4 py-2.5">Active Offices</th>
                    <th className="px-4 py-2.5">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {filteredTenants.map((tenant) => (
                    <tr key={tenant.id} className="qrew-table-row">
                      <td className="px-4 py-3 font-semibold text-[var(--text-primary)]">
                        {tenant.name}
                      </td>
                      <td className="px-4 py-3">
                        <code className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-xs text-[var(--text-muted)]">
                          {tenant.slug}
                        </code>
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge value={tenant.status} />
                      </td>
                      <td className="px-4 py-3 text-[var(--text-primary)]">{tenant.memberCount}</td>
                      <td className="px-4 py-3 text-[var(--text-primary)]">{tenant.officeCount}</td>
                      <td className="px-4 py-3 text-xs text-[var(--text-muted)]">
                        {new Date(tenant.createdAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Global Platform Audit Stream */}
      {activeTab === 'audit' && (
        <div id="global-audit">
          <AuditLogTable
            title="Global Platform Audit Stream"
            description="Cross-platform administrative, authentication, tenant, and office audit events."
            logs={auditLogs}
            scopeOptions={['platform', 'tenant', 'office', 'authn']}
            tableTestId="platform-audit-logs-table"
            scopeSelectLabel="Filter global audit scope"
            searchLabel="Search platform audit events"
          />
        </div>
      )}
    </AppShell>
  );
}
