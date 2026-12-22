'use client';

import type {
  OfficeDto,
  OfficeWithRoleDto,
  PermissionCatalogItemDto,
  RoleDto,
  TenantInvitationDto,
  TenantMemberDto,
  TenantPortalAccessContextDto,
} from '@qrew/contracts';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Building2,
  KeyRound,
  LayoutDashboard,
  MapPin,
  Plus,
  Search,
  Shield,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { AppShell, type AppShellNavItem } from '@/components/ui/app-shell';
import { CopyButton } from '@/components/ui/copy-button';
import { StatCard } from '@/components/ui/stat-card';
import { StatusBadge } from '@/components/ui/status-badge';
import { AlertBanner } from '@/components/ui/toast-banner';
import { authClient } from '@/lib/auth-client';
import { getInitials, readApiErrorMessage, toSlugSuggestion } from '@/lib/ui-utils';
import { TenantMembersPanel } from './tenant-members-panel';
import { TenantRolesPanel } from './tenant-roles-panel';

type TenantTab = 'overview' | 'offices' | 'members' | 'roles';

interface TenantWorkspaceProps {
  readonly initialContext: TenantPortalAccessContextDto;
}

const TAB_TITLES: Record<TenantTab, string> = {
  overview: 'Tenant Overview',
  offices: 'Branch Offices',
  members: 'Members & Invitations',
  roles: 'Roles & Permissions',
};

export function TenantWorkspace({ initialContext }: TenantWorkspaceProps) {
  const router = useRouter();
  const [context, setContext] = useState<TenantPortalAccessContextDto>(initialContext);
  const [activeTab, setActiveTab] = useState<TenantTab>('overview');
  const [offices, setOffices] = useState<OfficeWithRoleDto[]>([]);
  const [loadingOffices, setLoadingOffices] = useState(false);

  const [roles, setRoles] = useState<RoleDto[]>([]);
  const [permissions, setPermissions] = useState<PermissionCatalogItemDto[]>([]);
  const [members, setMembers] = useState<TenantMemberDto[]>([]);
  const [invitations, setInvitations] = useState<TenantInvitationDto[]>([]);
  const [canManageMembers, setCanManageMembers] = useState(false);
  const [canManageRoles, setCanManageRoles] = useState(false);

  const [officeSearch, setOfficeSearch] = useState('');
  const [officeName, setOfficeName] = useState('');
  const [officeSlug, setOfficeSlug] = useState('');
  const [officeSlugTouched, setOfficeSlugTouched] = useState(false);
  const [submittingOffice, setSubmittingOffice] = useState(false);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const tenant = context.tenant;
  const membership = context.membership;
  const isTenantLocalActor = context.actorKind === 'tenant_member';
  const officeMutationSeqRef = useRef(0);

  const loadTenantDetails = useCallback(async (tenantId: string, isCancelled?: () => boolean) => {
    const officeSeqAtStart = officeMutationSeqRef.current;
    setLoadingOffices(true);
    try {
      const [officesRes, rolesRes, permsRes, membersRes, invitesRes] = await Promise.all([
        fetch(`/api/v1/tenants/${tenantId}/my-offices`, {
          method: 'GET',
          credentials: 'same-origin',
        }),
        fetch(`/api/v1/tenants/${tenantId}/roles`, { method: 'GET', credentials: 'same-origin' }),
        fetch('/api/v1/permissions', { method: 'GET', credentials: 'same-origin' }),
        fetch(`/api/v1/tenants/${tenantId}/members`, { method: 'GET', credentials: 'same-origin' }),
        fetch(`/api/v1/tenants/${tenantId}/invitations`, {
          method: 'GET',
          credentials: 'same-origin',
        }),
      ]);

      if (isCancelled?.()) return;

      if (officeMutationSeqRef.current === officeSeqAtStart) {
        if (!officesRes.ok) {
          setErrorMessage(await readApiErrorMessage(officesRes, 'Unable to load tenant offices'));
          setOffices([]);
        } else {
          setOffices((await officesRes.json()) as OfficeWithRoleDto[]);
        }
      }

      if (rolesRes.ok) {
        setRoles((await rolesRes.json()) as RoleDto[]);
        setCanManageRoles(true);
      } else {
        setRoles([]);
        setCanManageRoles(false);
      }

      if (permsRes.ok) {
        setPermissions((await permsRes.json()) as PermissionCatalogItemDto[]);
      }

      if (membersRes.ok) {
        setMembers((await membersRes.json()) as TenantMemberDto[]);
        setCanManageMembers(true);
      } else {
        setMembers([]);
        setCanManageMembers(false);
      }

      if (invitesRes.ok) {
        setInvitations((await invitesRes.json()) as TenantInvitationDto[]);
      } else {
        setInvitations([]);
      }
    } catch {
      if (!isCancelled?.()) {
        setErrorMessage('Network error while loading tenant workspace');
      }
    } finally {
      if (!isCancelled?.()) {
        setLoadingOffices(false);
      }
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadTenantDetails(tenant.id, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [tenant.id, loadTenantDetails]);

  const refreshSelectedTenant = useCallback(async () => {
    const ctxRes = await fetch(`/api/v1/t/${encodeURIComponent(tenant.slug)}/access-context`, {
      method: 'GET',
      credentials: 'same-origin',
    });
    if (ctxRes.ok) {
      setContext((await ctxRes.json()) as TenantPortalAccessContextDto);
    }
    await loadTenantDetails(tenant.id);
  }, [tenant.id, tenant.slug, loadTenantDetails]);

  const handleNotify = useCallback((type: 'error' | 'success', message: string) => {
    if (type === 'error') {
      setSuccessMessage(null);
      setErrorMessage(message);
    } else {
      setErrorMessage(null);
      setSuccessMessage(message);
    }
  }, []);

  async function handleSignOut() {
    if (isTenantLocalActor) {
      await fetch(`/api/v1/t/${encodeURIComponent(tenant.slug)}/auth/logout`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      router.push(`/t/${tenant.slug}/login`);
      router.refresh();
      return;
    }

    await authClient.signOut();
    router.push('/login');
    router.refresh();
  }

  async function handleCreateOffice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmittingOffice(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const res = await fetch(`/api/v1/tenants/${tenant.id}/offices`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          name: officeName.trim(),
          slug: officeSlug.trim().toLowerCase(),
        }),
      });

      if (!res.ok) {
        setErrorMessage(await readApiErrorMessage(res, 'Failed to create office'));
        return;
      }

      const created = (await res.json()) as OfficeDto;
      const createdWithRole: OfficeWithRoleDto = {
        ...created,
        tenantName: tenant.name,
        tenantSlug: tenant.slug,
        effectiveRoleKey: tenant.roleKey,
        effectiveRoleName: tenant.roleKey,
        officeRoleKey: null,
        assignmentId: null,
        assignmentStatus: null,
        customRoles: membership.customRoles,
        permissions: [],
      };
      officeMutationSeqRef.current += 1;
      setOffices((prev) =>
        prev.some((o) => o.id === createdWithRole.id) ? prev : [...prev, createdWithRole],
      );
      setLoadingOffices(false);
      setOfficeName('');
      setOfficeSlug('');
      setOfficeSlugTouched(false);
      setSuccessMessage(`Office "${created.name}" created.`);
    } catch {
      setErrorMessage('Network error while creating office');
    } finally {
      setSubmittingOffice(false);
    }
  }

  const filteredOffices = offices.filter((office) => {
    const q = officeSearch.trim().toLowerCase();
    if (!q) return true;
    return office.name.toLowerCase().includes(q) || office.slug.toLowerCase().includes(q);
  });

  const activeMembersCount = members.filter((m) => m.status === 'active').length;
  const pendingInvitesCount = invitations.filter((i) => i.status === 'pending').length;
  const currentTenantRole = roles.find((r) => r.key === tenant.roleKey);
  const canCreateOffice =
    membership.permissions.includes('office.create') ||
    (currentTenantRole
      ? currentTenantRole.permissions.includes('office.create')
      : offices.some((o) => o.permissions.includes('office.create')) ||
        tenant.roleKey === 'tenant_owner' ||
        tenant.roleKey === 'tenant_admin');

  const resolvedTab: TenantTab =
    (activeTab === 'members' && !canManageMembers) || (activeTab === 'roles' && !canManageRoles)
      ? 'overview'
      : activeTab;

  const navItems: AppShellNavItem[] = [
    {
      key: 'overview',
      label: 'Overview',
      testId: 'nav-tab-overview',
      icon: <LayoutDashboard className="h-[18px] w-[18px]" aria-hidden="true" />,
      active: resolvedTab === 'overview',
      onClick: () => setActiveTab('overview'),
    },
    {
      key: 'offices',
      label: 'Offices',
      testId: 'nav-tab-offices',
      icon: <MapPin className="h-[18px] w-[18px]" aria-hidden="true" />,
      active: resolvedTab === 'offices',
      badge: `${offices.length}`,
      dividerBefore: true,
      onClick: () => setActiveTab('offices'),
    },
    ...(canManageMembers
      ? [
          {
            key: 'members',
            label: 'Members & Invites',
            testId: 'nav-tab-members',
            icon: <Users className="h-[18px] w-[18px]" aria-hidden="true" />,
            active: resolvedTab === 'members',
            badge: `${members.length}`,
            dividerBefore: true,
            onClick: () => setActiveTab('members'),
          },
        ]
      : []),
    ...(canManageRoles
      ? [
          {
            key: 'roles',
            label: 'Tenant Roles',
            testId: 'nav-tab-roles',
            icon: <Shield className="h-[18px] w-[18px]" aria-hidden="true" />,
            active: resolvedTab === 'roles',
            badge: `${roles.length}`,
            onClick: () => setActiveTab('roles'),
          },
        ]
      : []),
    {
      key: 'monitoring',
      label: 'Monitoring',
      href: `/t/${tenant.slug}/monitoring`,
      icon: <Activity className="h-[18px] w-[18px]" aria-hidden="true" />,
      testId: 'open-tenant-monitoring-link',
      dividerBefore: true,
    },
  ];

  const domainSubPath = resolvedTab === 'overview' ? '' : `/${resolvedTab}`;

  return (
    <AppShell
      workspace="tenant"
      scopeLabel="Tenant Sub-Platform"
      brandName={tenant.name}
      brandMonogram={tenant.name.charAt(0).toUpperCase()}
      domainBadgeText={`qrew.org/t/${tenant.slug}${domainSubPath}`}
      title={TAB_TITLES[resolvedTab]}
      subtitle={
        <>
          <span>Active organization:</span>
          <strong className="text-[var(--text-primary)]">{tenant.name}</strong>
          <StatusBadge value={tenant.roleKey} testId="active-tenant-role" />
          <span className="inline-flex items-center gap-1.5">
            <span>· ID:</span>
            <code
              data-testid="active-tenant-id"
              className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px]"
            >
              {tenant.id}
            </code>
            <CopyButton value={tenant.id} ariaLabel="Copy active tenant ID" />
          </span>
        </>
      }
      navItems={navItems}
      onSignOut={handleSignOut}
      topbarLeftActions={
        context.canReturnToUniversalHub ? (
          <Link
            href="/dashboard"
            data-testid="back-to-universal-hub-link"
            className="qrew-topbar-dashed-btn"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Universal Account</span>
          </Link>
        ) : undefined
      }
      sidebarTopSlot={
        <div className="space-y-1.5 rounded-md border border-[var(--accent-border)] bg-[var(--accent-subtle)] p-2.5">
          <div className="text-[10px] font-semibold tracking-wider text-[var(--text-link)] uppercase">
            Tenant Sub-Platform
          </div>
          <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
            {tenant.name}
          </div>
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
            <code className="truncate font-mono">/t/{tenant.slug}</code>
            <StatusBadge value={tenant.roleKey} />
          </div>
          {context.canReturnToUniversalHub ? (
            <div className="border-t border-[var(--border-default)] pt-1.5">
              <Link
                href="/dashboard"
                className="text-[11px] font-semibold text-[var(--text-link)] hover:underline"
              >
                Switch tenant in Universal Hub →
              </Link>
            </div>
          ) : null}
        </div>
      }
      sidebarFooterSlot={
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[var(--accent-default)] text-xs font-bold text-white">
            {getInitials(membership.name || membership.email)}
          </div>
          <div className="min-w-0 space-y-0.5">
            <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
              {membership.name}
            </div>
            <div data-testid="user-email" className="truncate text-[11px] text-[var(--text-muted)]">
              Signed in as <strong>{membership.email}</strong>
            </div>
            <div
              data-testid="workspace-account-type"
              className="text-[10px] font-medium text-[var(--text-muted)]"
            >
              {context.actorKind === 'universal_user'
                ? 'Universal Account Session'
                : membership.accountType === 'universal'
                  ? 'Company Sign-In Session'
                  : 'Tenant-Local Member Session'}
            </div>
          </div>
        </div>
      }
    >
      {errorMessage ? (
        <AlertBanner tone="error" message={errorMessage} onDismiss={() => setErrorMessage(null)} />
      ) : null}

      {successMessage ? (
        <AlertBanner
          tone="success"
          testId="workspace-success"
          message={successMessage}
          onDismiss={() => setSuccessMessage(null)}
        />
      ) : null}

      {/* 1. OVERVIEW DASHBOARD */}
      {resolvedTab === 'overview' ? (
        <div className="space-y-6" data-testid="tenant-view-overview">
          <section
            aria-label="Workspace summary"
            className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
          >
            <StatCard
              label="Organization"
              value={tenant.name}
              caption={`/t/${tenant.slug} · ${tenant.roleKey}`}
              icon={<Building2 className="h-[18px] w-[18px]" aria-hidden="true" />}
              accent="panel"
            />
            <StatCard
              label="Offices"
              value={offices.length}
              caption="Locations in active tenant"
              icon={<MapPin className="h-[18px] w-[18px]" aria-hidden="true" />}
              accent="sky"
            />
            <StatCard
              label="Members"
              value={canManageMembers ? activeMembersCount : 'Restricted'}
              caption={
                canManageMembers
                  ? `${pendingInvitesCount} pending invites`
                  : 'Member list restricted'
              }
              icon={<Users className="h-[18px] w-[18px]" aria-hidden="true" />}
              accent="emerald"
            />
            <StatCard
              label="RBAC Roles"
              value={canManageRoles ? roles.length : 'Restricted'}
              caption={
                canManageRoles
                  ? `${roles.filter((r) => !r.isSystem).length} custom roles`
                  : 'Role list restricted'
              }
              icon={<KeyRound className="h-[18px] w-[18px]" aria-hidden="true" />}
              accent="amber"
            />
          </section>

          <section className="qrew-card-surface p-6">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-subtle)] pb-5">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-lg font-bold text-[var(--text-primary)]">{tenant.name}</h2>
                  <StatusBadge value={tenant.status} />
                  <StatusBadge value={tenant.roleKey} />
                </div>
                <p className="text-xs text-[var(--text-muted)]">
                  Sub-platform path: <code className="font-mono">/t/{tenant.slug}</code>
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {context.canReturnToUniversalHub ? (
                  <Link href="/dashboard" className="qrew-btn-secondary">
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                    <span>Universal Account Hub</span>
                  </Link>
                ) : null}
                <button
                  type="button"
                  className="qrew-btn-primary"
                  onClick={() => setActiveTab('offices')}
                >
                  <MapPin className="h-4 w-4" aria-hidden="true" />
                  <span>Open Offices ({offices.length})</span>
                </button>
              </div>
            </div>

            <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <button
                type="button"
                onClick={() => setActiveTab('offices')}
                className="qrew-nested-surface flex items-center justify-between gap-3 p-4 text-left transition-colors hover:border-[var(--text-link)]"
              >
                <div>
                  <div className="text-xs font-semibold text-[var(--text-muted)] uppercase">
                    Offices
                  </div>
                  <div className="mt-1 text-sm font-semibold text-[var(--text-primary)]">
                    {offices.length} branch office{offices.length === 1 ? '' : 's'}
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
              </button>

              {canManageMembers ? (
                <button
                  type="button"
                  onClick={() => setActiveTab('members')}
                  className="qrew-nested-surface flex items-center justify-between gap-3 p-4 text-left transition-colors hover:border-[var(--text-link)]"
                >
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-muted)] uppercase">
                      Members &amp; Invites
                    </div>
                    <div className="mt-1 text-sm font-semibold text-[var(--text-primary)]">
                      {members.length} members · {pendingInvitesCount} pending
                    </div>
                  </div>
                  <ArrowRight className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
                </button>
              ) : null}

              {canManageRoles ? (
                <button
                  type="button"
                  onClick={() => setActiveTab('roles')}
                  className="qrew-nested-surface flex items-center justify-between gap-3 p-4 text-left transition-colors hover:border-[var(--text-link)]"
                >
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-muted)] uppercase">
                      Tenant Roles
                    </div>
                    <div className="mt-1 text-sm font-semibold text-[var(--text-primary)]">
                      {roles.length} configured roles
                    </div>
                  </div>
                  <ArrowRight className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </section>
        </div>
      ) : null}

      {/* 2. OFFICES DASHBOARD */}
      {resolvedTab === 'offices' ? (
        <section
          id="offices"
          data-testid="tenant-view-offices"
          className="qrew-card-surface flex flex-col"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
            <div className="flex items-center gap-2.5">
              <MapPin className="h-4 w-4 text-[#0f766e] dark:text-[#2dd4bf]" aria-hidden="true" />
              <div>
                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                  Branch &amp; Facility Offices ({filteredOffices.length})
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  Scoped under <strong className="text-[var(--text-primary)]">{tenant.name}</strong>
                </p>
              </div>
            </div>

            {offices.length > 3 ? (
              <div className="relative w-full sm:w-56">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  aria-label="Filter offices"
                  placeholder="Search offices..."
                  value={officeSearch}
                  onChange={(e) => setOfficeSearch(e.target.value)}
                  className="qrew-input pl-8 text-xs"
                />
              </div>
            ) : null}
          </div>

          <div className="space-y-5 p-5">
            {loadingOffices ? (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
                <div className="h-24 animate-pulse rounded-lg bg-[var(--bg-subtle)]" />
                <div className="h-24 animate-pulse rounded-lg bg-[var(--bg-subtle)]" />
              </div>
            ) : offices.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] p-8 text-center text-sm text-[var(--text-muted)]">
                No offices yet in this tenant.
              </div>
            ) : (
              <ul data-testid="office-list" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {filteredOffices.map((office) => (
                  <li
                    key={office.id}
                    data-testid={`office-item-${office.slug}`}
                    className="flex flex-col justify-between gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3.5 shadow-xs transition-all hover:border-[#0f766e] dark:hover:border-[#2dd4bf]"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-[var(--text-primary)]">
                          <strong>{office.name}</strong>
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                          <code className="font-mono">{office.slug}</code>
                        </div>
                      </div>
                      <StatusBadge value={office.status} />
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                      <StatusBadge value={office.officeRoleKey ?? office.effectiveRoleKey} />
                      <Link
                        href={`/t/${tenant.slug}/offices/${office.id}`}
                        data-testid={`open-office-${office.slug}`}
                        className="qrew-btn-compact border-[#99f6e4] bg-[#f0fdfa] text-[#0f766e] hover:bg-[#ccfbf1] dark:border-[rgba(13,148,136,0.4)] dark:bg-[rgba(13,148,136,0.2)] dark:text-[#5eead4] dark:hover:bg-[rgba(13,148,136,0.3)]"
                      >
                        <span>Open office</span>
                        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {canCreateOffice ? (
              <div className="qrew-nested-surface p-4">
                <h3 className="mb-3 text-sm font-semibold text-[var(--text-primary)]">
                  Create office
                </h3>
                <form onSubmit={handleCreateOffice} className="grid gap-3.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="office-name" className="qrew-label">
                      Office name
                    </label>
                    <input
                      id="office-name"
                      name="officeName"
                      type="text"
                      required
                      minLength={2}
                      value={officeName}
                      onChange={(e) => {
                        const next = e.target.value;
                        setOfficeName(next);
                        if (!officeSlugTouched) {
                          setOfficeSlug(toSlugSuggestion(next));
                        }
                      }}
                      placeholder="Dhaka HQ"
                      className="qrew-input"
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="office-slug" className="qrew-label">
                      Office slug
                    </label>
                    <input
                      id="office-slug"
                      name="officeSlug"
                      type="text"
                      required
                      minLength={2}
                      value={officeSlug}
                      onChange={(e) => {
                        setOfficeSlugTouched(true);
                        setOfficeSlug(e.target.value);
                      }}
                      placeholder="dhaka-hq"
                      className="qrew-input font-mono text-xs"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <button
                      type="submit"
                      className="qrew-btn-primary w-full sm:w-auto"
                      disabled={submittingOffice}
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      <span>{submittingOffice ? 'Creating office...' : 'Create office'}</span>
                    </button>
                  </div>
                </form>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* 3. MEMBERS & INVITES DASHBOARD */}
      {resolvedTab === 'members' && canManageMembers ? (
        <TenantMembersPanel
          tenant={tenant}
          offices={offices}
          roles={roles}
          permissions={permissions}
          actorPermissions={membership.permissions}
          canAssignRoles={
            membership.permissions.includes('tenant.member.assign_role') ||
            tenant.roleKey === 'tenant_owner' ||
            tenant.roleKey === 'tenant_admin'
          }
          canCreateRoles={
            canManageRoles &&
            (membership.permissions.includes('tenant.role.create') ||
              tenant.roleKey === 'tenant_owner' ||
              tenant.roleKey === 'tenant_admin')
          }
          members={members}
          invitations={invitations}
          currentUserId={membership.userId}
          currentMembershipId={membership.id}
          onRefresh={refreshSelectedTenant}
          onNotify={handleNotify}
        />
      ) : null}

      {/* 4. ROLES & PERMISSIONS DASHBOARD */}
      {resolvedTab === 'roles' && canManageRoles ? (
        <TenantRolesPanel
          tenant={tenant}
          offices={offices}
          roles={roles}
          permissions={permissions}
          onRefresh={refreshSelectedTenant}
          onNotify={handleNotify}
        />
      ) : null}
    </AppShell>
  );
}
