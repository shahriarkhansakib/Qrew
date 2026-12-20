'use client';

import type {
  AuditLogDto,
  OfficeDto,
  PermissionCatalogItemDto,
  RoleDto,
  TenantInvitationDto,
  TenantMemberDto,
  TenantWithRoleDto,
} from '@qrew/contracts';
import {
  Activity,
  ArrowLeft,
  BookOpen,
  Building2,
  KeyRound,
  Mail,
  MapPin,
  RefreshCw,
  Search,
  Shield,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { AppShell, type AppShellNavItem } from '@/components/ui/app-shell';
import { AuditLogTable } from '@/components/ui/audit-log-table';
import { CopyButton } from '@/components/ui/copy-button';
import { StatCard } from '@/components/ui/stat-card';
import { StatusBadge } from '@/components/ui/status-badge';
import { AlertBanner } from '@/components/ui/toast-banner';
import { authClient } from '@/lib/auth-client';
import { getInitials, readApiErrorMessage } from '@/lib/ui-utils';

interface TenantMonitoringPanelProps {
  readonly initialUser: {
    readonly id: string | null;
    readonly name: string;
    readonly email: string;
  };
  readonly initialTenants: TenantWithRoleDto[];
  readonly portalSlug?: string;
  readonly actorKind?: 'universal_user' | 'tenant_member';
  readonly canReturnToUniversalHub?: boolean;
}

type MonitoringTab = 'overview' | 'audit' | 'catalog';

export function TenantMonitoringPanel({
  initialUser,
  initialTenants,
  portalSlug,
  actorKind = 'universal_user',
  canReturnToUniversalHub = false,
}: TenantMonitoringPanelProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<MonitoringTab>('overview');
  const [tenants] = useState<TenantWithRoleDto[]>(initialTenants);
  const [selectedTenantId, setSelectedTenantId] = useState<string | null>(
    (portalSlug ? initialTenants.find((t) => t.slug === portalSlug)?.id : undefined) ??
      initialTenants[0]?.id ??
      null,
  );
  const workspaceHref = portalSlug ? `/t/${portalSlug}/dashboard` : '/dashboard';
  const [offices, setOffices] = useState<OfficeDto[]>([]);
  const [members, setMembers] = useState<TenantMemberDto[]>([]);
  const [invitations, setInvitations] = useState<TenantInvitationDto[]>([]);
  const [roles, setRoles] = useState<RoleDto[]>([]);
  const [permissions, setPermissions] = useState<PermissionCatalogItemDto[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogDto[]>([]);
  const [auditPermitted, setAuditPermitted] = useState(true);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  const [permScopeFilter, setPermScopeFilter] = useState<'all' | 'tenant' | 'office' | 'shared'>(
    'all',
  );
  const [permSearch, setPermSearch] = useState('');

  const selectedTenant = tenants.find((t) => t.id === selectedTenantId) ?? null;

  const loadMonitoringData = useCallback(async (tenantId: string) => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const [officesRes, membersRes, invitesRes, rolesRes, permsRes, auditRes] = await Promise.all([
        fetch(`/api/v1/tenants/${tenantId}/my-offices`, {
          method: 'GET',
          credentials: 'same-origin',
        }),
        fetch(`/api/v1/tenants/${tenantId}/members`, { method: 'GET', credentials: 'same-origin' }),
        fetch(`/api/v1/tenants/${tenantId}/invitations`, {
          method: 'GET',
          credentials: 'same-origin',
        }),
        fetch(`/api/v1/tenants/${tenantId}/roles`, { method: 'GET', credentials: 'same-origin' }),
        fetch('/api/v1/permissions', { method: 'GET', credentials: 'same-origin' }),
        fetch(`/api/v1/tenants/${tenantId}/audit-logs?limit=100`, {
          method: 'GET',
          credentials: 'same-origin',
        }),
      ]);

      if (!officesRes.ok) {
        setErrorMessage(
          await readApiErrorMessage(officesRes, 'Unable to load tenant monitoring data'),
        );
        setOffices([]);
      } else {
        setOffices((await officesRes.json()) as OfficeDto[]);
      }

      setMembers(membersRes.ok ? ((await membersRes.json()) as TenantMemberDto[]) : []);
      setInvitations(invitesRes.ok ? ((await invitesRes.json()) as TenantInvitationDto[]) : []);
      setRoles(rolesRes.ok ? ((await rolesRes.json()) as RoleDto[]) : []);
      setPermissions(permsRes.ok ? ((await permsRes.json()) as PermissionCatalogItemDto[]) : []);

      if (auditRes.ok) {
        setAuditLogs((await auditRes.json()) as AuditLogDto[]);
        setAuditPermitted(true);
      } else if (auditRes.status === 403) {
        setAuditLogs([]);
        setAuditPermitted(false);
      }

      setLastUpdatedAt(new Date().toISOString());
    } catch {
      setErrorMessage('Network error while loading monitoring data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedTenantId) return;
    void loadMonitoringData(selectedTenantId);
  }, [selectedTenantId, loadMonitoringData]);

  async function handleSignOut() {
    if (actorKind === 'tenant_member' && portalSlug) {
      await fetch(`/api/v1/t/${encodeURIComponent(portalSlug)}/auth/logout`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      router.push(`/t/${portalSlug}/login`);
      router.refresh();
      return;
    }

    await authClient.signOut();
    router.push('/login');
    router.refresh();
  }

  const activeMembers = members.filter((m) => m.status === 'active').length;
  const suspendedMembers = members.filter((m) => m.status === 'suspended').length;
  const revokedMembers = members.filter((m) => m.status === 'revoked').length;
  const activeOfficeAssignments = members.reduce(
    (sum, m) => sum + m.officeAssignments.filter((oa) => oa.status === 'active').length,
    0,
  );
  const pendingInvites = invitations.filter((i) => i.status === 'pending').length;
  const acceptedInvites = invitations.filter((i) => i.status === 'accepted').length;
  const revokedInvites = invitations.filter((i) => i.status === 'revoked').length;
  const customRolesCount = roles.filter((r) => !r.isSystem).length;

  const filteredPermissions = permissions.filter((perm) => {
    if (permScopeFilter !== 'all' && perm.scopeType !== permScopeFilter) return false;
    const q = permSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      perm.key.toLowerCase().includes(q) ||
      perm.moduleKey.toLowerCase().includes(q) ||
      perm.description.toLowerCase().includes(q)
    );
  });

  const navItems: AppShellNavItem[] = [
    {
      key: 'workspace',
      label: portalSlug ? 'Tenant Workspace' : 'Tenants & Offices',
      href: workspaceHref,
      icon: <Building2 className="h-[18px] w-[18px]" aria-hidden="true" />,
    },
    {
      key: 'monitoring',
      label: 'Monitoring',
      icon: <Activity className="h-[18px] w-[18px]" aria-hidden="true" />,
      active: activeTab === 'overview',
      onClick: () => setActiveTab('overview'),
      testId: 'nav-tab-monitoring',
      dividerBefore: true,
    },
    {
      key: 'audit',
      label: 'Audit Stream',
      icon: <Shield className="h-[18px] w-[18px]" aria-hidden="true" />,
      active: activeTab === 'audit',
      onClick: () => setActiveTab('audit'),
      testId: 'nav-tab-audit',
      dividerBefore: true,
    },
    {
      key: 'catalog',
      label: 'Permission Catalog',
      icon: <BookOpen className="h-[18px] w-[18px]" aria-hidden="true" />,
      active: activeTab === 'catalog',
      onClick: () => setActiveTab('catalog'),
      testId: 'nav-tab-catalog',
    },
  ];

  return (
    <AppShell
      testId="tenant-monitoring-panel"
      workspace="tenant"
      scopeLabel="Tenant Telemetry"
      brandName={selectedTenant ? selectedTenant.name : 'Qrew'}
      brandMonogram={selectedTenant ? selectedTenant.name.charAt(0).toUpperCase() : undefined}
      domainBadgeText={
        portalSlug
          ? `qrew.org/t/${portalSlug}/monitoring`
          : selectedTenant
            ? `app.${selectedTenant.slug}.com/monitoring`
            : 'app.qrew.com/monitoring'
      }
      title="Tenant & Authorization Monitoring"
      subtitle={
        <>
          <span>Signed in as</span>
          <strong className="text-[var(--text-primary)]">{initialUser.email}</strong>
          {lastUpdatedAt ? (
            <span>· Last synced {new Date(lastUpdatedAt).toLocaleTimeString()}</span>
          ) : null}
        </>
      }
      navItems={navItems}
      onSignOut={handleSignOut}
      topbarLeftActions={
        <div className="flex flex-wrap items-center gap-2">
          <Link href={workspaceHref} className="qrew-topbar-dashed-btn">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to workspace</span>
          </Link>
          {canReturnToUniversalHub ? (
            <Link
              href="/dashboard"
              data-testid="back-to-universal-hub-link"
              className="qrew-topbar-dashed-btn"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Universal Account</span>
            </Link>
          ) : null}
        </div>
      }
      headerActions={
        selectedTenantId ? (
          <button
            type="button"
            className="qrew-btn-secondary"
            data-testid="refresh-tenant-monitoring-btn"
            disabled={loading}
            onClick={() => void loadMonitoringData(selectedTenantId)}
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </button>
        ) : null
      }
      sidebarTopSlot={
        selectedTenant ? (
          <div className="rounded-md border border-[var(--accent-border)] bg-[var(--accent-subtle)] p-2.5">
            <div className="text-[10px] font-semibold tracking-wider text-[var(--text-link)] uppercase">
              Monitored Tenant
            </div>
            <div className="mt-0.5 truncate text-[13px] font-semibold text-[var(--text-primary)]">
              {selectedTenant.name}
            </div>
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
              <code className="truncate font-mono">{selectedTenant.slug}</code>
              <StatusBadge value={selectedTenant.roleKey} />
            </div>
          </div>
        ) : null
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
      {errorMessage ? (
        <AlertBanner tone="error" message={errorMessage} onDismiss={() => setErrorMessage(null)} />
      ) : null}

      {tenants.length === 0 ? (
        <section className="qrew-card-surface p-8 text-center">
          <p className="text-sm text-[var(--text-muted)]">
            No active tenants yet. Create or accept an invitation in your{' '}
            <Link
              href={workspaceHref}
              className="font-semibold text-[var(--text-link)] hover:underline"
            >
              workspace dashboard
            </Link>{' '}
            to monitor tenant telemetry.
          </p>
        </section>
      ) : (
        <>
          {/* Tenant Selector Bar */}
          <section className="qrew-card-surface p-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="min-w-[260px] flex-1 space-y-1.5 sm:max-w-md">
                <label htmlFor="monitor-tenant-select" className="qrew-label">
                  Monitored Tenant
                </label>
                <select
                  id="monitor-tenant-select"
                  value={selectedTenantId ?? ''}
                  onChange={(e) => setSelectedTenantId(e.target.value)}
                  className="qrew-select"
                >
                  {tenants.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.slug}) · {t.roleKey}
                    </option>
                  ))}
                </select>
              </div>

              {selectedTenant ? (
                <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)]">
                  <div className="flex items-center gap-1.5">
                    <span>Tenant ID:</span>
                    <code className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px]">
                      {selectedTenant.id}
                    </code>
                    <CopyButton value={selectedTenant.id} ariaLabel="Copy monitored tenant ID" />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span>Status:</span>
                    <StatusBadge value={selectedTenant.status} testId="monitor-tenant-status" />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span>Your Role:</span>
                    <StatusBadge value={selectedTenant.roleKey} />
                  </div>
                </div>
              ) : null}
            </div>
          </section>

          {/* Live Authorization & Tenancy Telemetry & Office Coverage */}
          {activeTab === 'overview' && (
            <>
              <section data-testid="tenant-monitoring-kpis" className="space-y-3">
                <h2 className="text-xs font-semibold tracking-[0.8px] text-[var(--text-muted)] uppercase">
                  Live Authorization &amp; Tenancy Telemetry
                </h2>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
                  <StatCard
                    label="Members"
                    value={`${activeMembers} active`}
                    caption={`${suspendedMembers} suspended · ${revokedMembers} revoked`}
                    icon={<Users className="h-[18px] w-[18px]" aria-hidden="true" />}
                    testId="kpi-active-members"
                    accent="emerald"
                  />
                  <StatCard
                    label="Offices"
                    value={`${offices.length} active`}
                    caption={`${activeOfficeAssignments} office assignments`}
                    icon={<MapPin className="h-[18px] w-[18px]" aria-hidden="true" />}
                    testId="kpi-offices"
                    accent="sky"
                  />
                  <StatCard
                    label="Invitations"
                    value={`${pendingInvites} pending`}
                    caption={`${acceptedInvites} accepted · ${revokedInvites} revoked`}
                    icon={<Mail className="h-[18px] w-[18px]" aria-hidden="true" />}
                    testId="kpi-pending-invites"
                    accent="amber"
                  />
                  <StatCard
                    label="Roles"
                    value={`${roles.length} total`}
                    caption={`${customRolesCount} custom · ${roles.length - customRolesCount} system`}
                    icon={<KeyRound className="h-[18px] w-[18px]" aria-hidden="true" />}
                    testId="kpi-roles"
                    accent="panel"
                  />
                  <StatCard
                    label="Audit Events"
                    value={auditPermitted ? auditLogs.length : 'Restricted'}
                    caption={`${permissions.length} active catalog permissions`}
                    icon={<Activity className="h-[18px] w-[18px]" aria-hidden="true" />}
                    testId="kpi-audit-events"
                    accent="panel"
                  />
                </div>
              </section>

              {/* Office Coverage & Assignments */}
              <section className="qrew-card-surface overflow-hidden">
                <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-5 py-4">
                  <MapPin
                    className="h-4 w-4 text-[#0f766e] dark:text-[#2dd4bf]"
                    aria-hidden="true"
                  />
                  <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                    Office Coverage &amp; Member Assignments
                  </h2>
                </div>

                {loading && offices.length === 0 ? (
                  <div className="space-y-3 p-5" aria-busy="true">
                    <div className="h-10 animate-pulse rounded-md bg-[var(--bg-subtle)]" />
                    <div className="h-10 animate-pulse rounded-md bg-[var(--bg-subtle)]" />
                  </div>
                ) : offices.length === 0 ? (
                  <div className="px-5 py-8 text-center text-[13px] text-[var(--text-muted)]">
                    No offices created yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table
                      className="w-full border-collapse text-left text-[13px]"
                      data-testid="monitoring-offices-table"
                    >
                      <thead>
                        <tr className="qrew-table-th">
                          <th className="px-4 py-2.5">Office</th>
                          <th className="px-4 py-2.5">Slug</th>
                          <th className="px-4 py-2.5">Status</th>
                          <th className="px-4 py-2.5">Assigned Members</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {offices.map((office) => {
                          const assigned = members.flatMap((m) =>
                            m.officeAssignments
                              .filter((oa) => oa.officeId === office.id && oa.status === 'active')
                              .map((oa) => ({
                                id: oa.id,
                                email: m.email,
                                roleKey: oa.roleKey,
                              })),
                          );
                          return (
                            <tr key={office.id} className="qrew-table-row">
                              <td className="px-4 py-3 font-semibold text-[var(--text-primary)]">
                                <Link
                                  href={
                                    portalSlug
                                      ? `/t/${portalSlug}/offices/${office.id}`
                                      : `/dashboard/tenants/${selectedTenant?.id ?? ''}/offices/${office.id}`
                                  }
                                  className="text-[var(--text-link)] hover:underline"
                                >
                                  {office.name}
                                </Link>
                              </td>
                              <td className="px-4 py-3">
                                <code className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-xs text-[var(--text-muted)]">
                                  {office.slug}
                                </code>
                              </td>
                              <td className="px-4 py-3">
                                <StatusBadge value={office.status} />
                              </td>
                              <td className="px-4 py-3">
                                {assigned.length === 0 ? (
                                  <span className="text-xs text-[var(--text-muted)]">
                                    No active assignments
                                  </span>
                                ) : (
                                  <div className="flex flex-wrap gap-1.5">
                                    {assigned.map((item) => (
                                      <span
                                        key={item.id}
                                        className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-0.5 text-xs"
                                      >
                                        <span className="font-medium text-[var(--text-primary)]">
                                          {item.email}
                                        </span>
                                        <code className="font-mono text-[11px] text-[var(--text-link)]">
                                          ({item.roleKey})
                                        </code>
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}

          {/* Live Tenant Audit Log Trail */}
          {activeTab === 'audit' && (
            <div id="audit-logs">
              <AuditLogTable
                title="Live Audit Log Trail"
                description="Recent authorization, role, invitation, and office mutations scoped to this tenant."
                logs={auditLogs}
                scopeOptions={['tenant', 'office']}
                sectionTestId="tenant-audit-log-section"
                tableTestId="tenant-audit-logs-table"
                scopeSelectLabel="Filter audit scope"
                searchLabel="Search audit events"
                restrictedMessage={
                  auditPermitted ? null : 'Your current role does not hold shared.audit.event.read.'
                }
              />
            </div>
          )}

          {/* Permission Catalog Explorer */}
          {activeTab === 'catalog' && (
            <section id="permission-catalog" className="qrew-card-surface overflow-hidden">
              <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-2">
                  <BookOpen className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
                  <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                    Permission Catalog Explorer ({filteredPermissions.length})
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Filter permission scope"
                    value={permScopeFilter}
                    onChange={(e) =>
                      setPermScopeFilter(e.target.value as 'all' | 'tenant' | 'office' | 'shared')
                    }
                    className="qrew-select w-auto min-w-[130px]"
                  >
                    <option value="all">All scopes</option>
                    <option value="tenant">Tenant</option>
                    <option value="office">Office</option>
                    <option value="shared">Shared</option>
                  </select>

                  <div className="relative min-w-[220px] flex-1 sm:w-64 sm:flex-none">
                    <Search
                      className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      aria-label="Search permission catalog"
                      placeholder="Search catalog (e.g. clients, finance)..."
                      value={permSearch}
                      onChange={(e) => setPermSearch(e.target.value)}
                      className="qrew-input pl-9"
                    />
                  </div>
                </div>
              </div>

              <div className="max-h-96 overflow-auto">
                <table
                  className="w-full border-collapse text-left text-[13px]"
                  data-testid="permission-catalog-table"
                >
                  <thead>
                    <tr className="qrew-table-th sticky top-0 z-10">
                      <th className="px-4 py-2.5">Code</th>
                      <th className="px-4 py-2.5">Key</th>
                      <th className="px-4 py-2.5">Scope</th>
                      <th className="px-4 py-2.5">Module</th>
                      <th className="px-4 py-2.5">Description</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {filteredPermissions.slice(0, 100).map((perm) => (
                      <tr key={perm.id} className="qrew-table-row">
                        <td className="px-4 py-2.5 text-xs">
                          <code className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono">
                            {perm.catalogCode}
                          </code>
                        </td>
                        <td className="px-4 py-2.5 text-xs">
                          <code className="font-mono font-semibold text-[var(--text-link)]">
                            {perm.key}
                          </code>
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusBadge value={perm.scopeType} />
                        </td>
                        <td className="px-4 py-2.5 text-xs font-medium text-[var(--text-primary)]">
                          {perm.moduleKey}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-[var(--text-muted)]">
                          {perm.description}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </AppShell>
  );
}
