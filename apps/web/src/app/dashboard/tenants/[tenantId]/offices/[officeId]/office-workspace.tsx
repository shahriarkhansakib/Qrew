'use client';

import type {
  AuditLogDto,
  OfficeAssignmentDto,
  OfficeWithRoleDto,
  PermissionCatalogItemDto,
  RoleDto,
  TenantMemberDto,
} from '@qrew/contracts';
import {
  Activity,
  ArrowLeft,
  Building2,
  KeyRound,
  MapPin,
  Pencil,
  Plus,
  Search,
  Settings2,
  Shield,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { AppShell, type AppShellNavItem } from '@/components/ui/app-shell';
import { AuditLogTable } from '@/components/ui/audit-log-table';
import { CopyButton } from '@/components/ui/copy-button';
import { CustomRolesMemberDialog } from '@/components/ui/custom-roles-member-dialog';
import { StatCard } from '@/components/ui/stat-card';
import { StatusBadge } from '@/components/ui/status-badge';
import { AlertBanner } from '@/components/ui/toast-banner';
import { authClient } from '@/lib/auth-client';
import { getInitials, readApiErrorMessage } from '@/lib/ui-utils';

type OfficeTab = 'overview' | 'members' | 'roles' | 'audit';

interface OfficeWorkspaceProps {
  readonly initialUser: {
    readonly id: string | null;
    readonly name: string;
    readonly email: string;
  };
  readonly initialOffice: OfficeWithRoleDto;
  readonly accessibleOffices: readonly OfficeWithRoleDto[];
  readonly portalSlug?: string;
  readonly actorKind?: 'universal_user' | 'tenant_member';
  readonly canReturnToUniversalHub?: boolean;
  readonly hasTenantWorkspaceAccess?: boolean;
}

export function OfficeWorkspace({
  initialUser,
  initialOffice,
  accessibleOffices,
  portalSlug,
  actorKind = 'universal_user',
  canReturnToUniversalHub = false,
  hasTenantWorkspaceAccess = true,
}: OfficeWorkspaceProps) {
  const tenantWorkspaceHref = portalSlug ? `/t/${portalSlug}/dashboard` : '/dashboard';
  const officeSwitchHref = (targetOfficeId: string) =>
    portalSlug
      ? `/t/${portalSlug}/offices/${targetOfficeId}`
      : `/dashboard/tenants/${initialOffice.tenantId}/offices/${targetOfficeId}`;
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<OfficeTab>('overview');
  const [office, setOffice] = useState<OfficeWithRoleDto>(initialOffice);
  const [officeMembers, setOfficeMembers] = useState<OfficeAssignmentDto[]>([]);
  const [tenantMembers, setTenantMembers] = useState<TenantMemberDto[]>([]);
  const [officeRoles, setOfficeRoles] = useState<RoleDto[]>([]);
  const [permissions, setPermissions] = useState<PermissionCatalogItemDto[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogDto[]>([]);
  const [loading, setLoading] = useState(false);

  const [editOfficeName, setEditOfficeName] = useState(initialOffice.name);
  const [editOfficeSlug, setEditOfficeSlug] = useState(initialOffice.slug);
  const [savingSettings, setSavingSettings] = useState(false);

  const [assignMode, setAssignMode] = useState<'member' | 'email'>('email');
  const [assignMembershipId, setAssignMembershipId] = useState('');
  const [assignEmail, setAssignEmail] = useState('');
  const [assignRoleId, setAssignRoleId] = useState('');
  const [submittingAssign, setSubmittingAssign] = useState(false);
  const [memberSearch, setMemberSearch] = useState('');
  const [memberStatusFilter, setMemberStatusFilter] = useState<'all' | 'active' | 'revoked'>('all');

  const [roleKey, setRoleKey] = useState('');
  const [roleName, setRoleName] = useState('');
  const [selectedPermissions, setSelectedPermissions] = useState<string[]>([]);
  const [permFilter, setPermFilter] = useState('');
  const [submittingRole, setSubmittingRole] = useState(false);
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null);
  const [editRoleName, setEditRoleName] = useState('');
  const [editRolePermissions, setEditRolePermissions] = useState<string[]>([]);
  const [managingAssignmentId, setManagingAssignmentId] = useState<string | null>(null);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const permSet = new Set(office.permissions);
  const isTenantAdminOrOwner =
    office.effectiveRoleKey === 'tenant_owner' || office.effectiveRoleKey === 'tenant_admin';

  const canManageOffice = permSet.has('office.profile.update');
  const canReadMembers = permSet.has('office.member.read');
  const canAddMember = permSet.has('office.member.add');
  const canUpdateMember = permSet.has('office.member.update');
  const canAssignMemberRole = permSet.has('office.member.assign_role');
  const canRemoveMember = permSet.has('office.member.remove');
  const canReadRoles = permSet.has('office.role.read');
  const canCreateRole = permSet.has('office.role.create');
  const canUpdateRole = permSet.has('office.role.update');
  const canDeleteRole = permSet.has('office.role.delete');
  const canGrantRolePerm = permSet.has('office.role.grant_permission');
  const canReadAudit = permSet.has('shared.audit.event.read');
  const canReadTenantMembers = permSet.has('tenant.member.read');

  const canDelegateRole = useCallback(
    (role: RoleDto) => {
      if (isTenantAdminOrOwner) return true;
      return role.permissions.every((p) => permSet.has(p));
    },
    [isTenantAdminOrOwner, permSet],
  );

  const loadOfficeScopeData = useCallback(async (tenantId: string, officeId: string) => {
    setLoading(true);
    try {
      const detailRes = await fetch(`/api/v1/tenants/${tenantId}/offices/${officeId}`, {
        method: 'GET',
        credentials: 'same-origin',
      });
      if (!detailRes.ok) {
        setErrorMessage(await readApiErrorMessage(detailRes, 'Unable to load office workspace'));
        return;
      }

      const fresh = (await detailRes.json()) as OfficeWithRoleDto;
      setOffice(fresh);

      const currentPerms = new Set(fresh.permissions);
      const [membersRes, rolesRes, permsRes, tenantMembersRes, auditRes] = await Promise.all([
        currentPerms.has('office.member.read')
          ? fetch(`/api/v1/tenants/${tenantId}/offices/${officeId}/members`, {
              method: 'GET',
              credentials: 'same-origin',
            })
          : Promise.resolve(null),
        currentPerms.has('office.role.read')
          ? fetch(`/api/v1/tenants/${tenantId}/offices/${officeId}/roles`, {
              method: 'GET',
              credentials: 'same-origin',
            })
          : Promise.resolve(null),
        currentPerms.has('office.role.create') || currentPerms.has('office.role.update')
          ? fetch('/api/v1/permissions', {
              method: 'GET',
              credentials: 'same-origin',
            })
          : Promise.resolve(null),
        currentPerms.has('tenant.member.read') && currentPerms.has('office.member.add')
          ? fetch(`/api/v1/tenants/${tenantId}/members`, {
              method: 'GET',
              credentials: 'same-origin',
            })
          : Promise.resolve(null),
        currentPerms.has('shared.audit.event.read')
          ? fetch(`/api/v1/tenants/${tenantId}/offices/${officeId}/audit-logs?limit=100`, {
              method: 'GET',
              credentials: 'same-origin',
            })
          : Promise.resolve(null),
      ]);

      if (membersRes?.ok) {
        setOfficeMembers((await membersRes.json()) as OfficeAssignmentDto[]);
      } else if (membersRes && !membersRes.ok) {
        setOfficeMembers([]);
      }

      if (rolesRes?.ok) {
        setOfficeRoles((await rolesRes.json()) as RoleDto[]);
      } else if (rolesRes && !rolesRes.ok) {
        setOfficeRoles([]);
      }

      if (permsRes?.ok) {
        setPermissions((await permsRes.json()) as PermissionCatalogItemDto[]);
      }

      if (tenantMembersRes?.ok) {
        const tm = (await tenantMembersRes.json()) as TenantMemberDto[];
        setTenantMembers(tm);
        if (tm.some((m) => m.status === 'active')) {
          setAssignMode('member');
        }
      } else {
        setTenantMembers([]);
        setAssignMode('email');
      }

      if (auditRes?.ok) {
        setAuditLogs((await auditRes.json()) as AuditLogDto[]);
      } else {
        setAuditLogs([]);
      }
    } catch {
      setErrorMessage('Network error while loading office workspace');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOfficeScopeData(initialOffice.tenantId, initialOffice.id);
  }, [initialOffice.tenantId, initialOffice.id, loadOfficeScopeData]);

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

  async function handleUpdateOfficeSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavingSettings(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const res = await fetch(`/api/v1/tenants/${office.tenantId}/offices/${office.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          name: editOfficeName.trim(),
          slug: editOfficeSlug.trim().toLowerCase(),
        }),
      });
      if (!res.ok) {
        setErrorMessage(await readApiErrorMessage(res, 'Unable to update office settings'));
        return;
      }
      const updated = (await res.json()) as {
        name: string;
        slug: string;
        status: 'active' | 'archived';
      };
      setOffice((prev) => ({
        ...prev,
        name: updated.name,
        slug: updated.slug,
        status: updated.status,
      }));
      setEditOfficeName(updated.name);
      setEditOfficeSlug(updated.slug);
      setSuccessMessage('Office settings updated.');
      await loadOfficeScopeData(office.tenantId, office.id);
    } catch {
      setErrorMessage('Network error while updating office settings');
    } finally {
      setSavingSettings(false);
    }
  }

  const assignableRoles = officeRoles.filter(canDelegateRole);
  const effectiveAssignRoleId = assignableRoles.some((r) => r.id === assignRoleId)
    ? assignRoleId
    : (assignableRoles.find((r) => r.key === 'office_member')?.id ?? assignableRoles[0]?.id ?? '');

  const activeTenantMembers = tenantMembers.filter((m) => m.status === 'active');
  const effectiveAssignMembershipId = activeTenantMembers.some((m) => m.id === assignMembershipId)
    ? assignMembershipId
    : (activeTenantMembers[0]?.id ?? '');

  async function handleAssignMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!effectiveAssignRoleId) return;

    const useMemberId =
      canReadTenantMembers && assignMode === 'member' && effectiveAssignMembershipId;
    if (!useMemberId && !assignEmail.trim()) {
      setErrorMessage('Enter a tenant member email address.');
      return;
    }

    setSubmittingAssign(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const res = await fetch(`/api/v1/tenants/${office.tenantId}/offices/${office.id}/members`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(
          useMemberId
            ? { membershipId: effectiveAssignMembershipId, roleId: effectiveAssignRoleId }
            : { email: assignEmail.trim().toLowerCase(), roleId: effectiveAssignRoleId },
        ),
      });
      if (!res.ok) {
        setErrorMessage(await readApiErrorMessage(res, 'Unable to assign member to office'));
        return;
      }
      setAssignEmail('');
      setSuccessMessage('Office member assignment saved.');
      await loadOfficeScopeData(office.tenantId, office.id);
    } catch {
      setErrorMessage('Network error while assigning office member');
    } finally {
      setSubmittingAssign(false);
    }
  }

  async function handleUpdateAssignment(
    assignmentId: string,
    payload: { roleId?: string; status?: 'active' | 'revoked' },
  ) {
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const res = await fetch(
        `/api/v1/tenants/${office.tenantId}/offices/${office.id}/members/${assignmentId}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify(payload),
        },
      );
      if (!res.ok) {
        setErrorMessage(await readApiErrorMessage(res, 'Unable to update office assignment'));
        return;
      }
      setSuccessMessage('Office assignment updated.');
      await loadOfficeScopeData(office.tenantId, office.id);
    } catch {
      setErrorMessage('Network error while updating office assignment');
    }
  }

  const attachableCustomOfficeRoles = officeRoles.filter((r) => !r.isSystem && canDelegateRole(r));
  const managingOfficeMember = officeMembers.find((m) => m.id === managingAssignmentId) ?? null;

  async function handleAttachOfficeCustomRole(
    assignmentId: string,
    targetRoleId: string,
  ): Promise<string | null> {
    try {
      const res = await fetch(
        `/api/v1/tenants/${office.tenantId}/offices/${office.id}/members/${assignmentId}/custom-roles`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ roleId: targetRoleId }),
        },
      );
      if (!res.ok) {
        return await readApiErrorMessage(res, 'Unable to add office custom role');
      }
      setSuccessMessage('Custom role added to office member.');
      await loadOfficeScopeData(office.tenantId, office.id);
      return null;
    } catch {
      return 'Network error while adding office custom role';
    }
  }

  async function handleDetachOfficeCustomRole(
    assignmentId: string,
    targetRoleId: string,
  ): Promise<string | null> {
    try {
      const res = await fetch(
        `/api/v1/tenants/${office.tenantId}/offices/${office.id}/members/${assignmentId}/custom-roles/${targetRoleId}`,
        {
          method: 'DELETE',
          credentials: 'same-origin',
        },
      );
      if (!res.ok) {
        const msg = await readApiErrorMessage(res, 'Unable to remove office custom role');
        setErrorMessage(msg);
        return msg;
      }
      setSuccessMessage('Custom role removed from office member.');
      await loadOfficeScopeData(office.tenantId, office.id);
      return null;
    } catch {
      return 'Network error while removing office custom role';
    }
  }

  async function handleCreateAndAttachOfficeCustomRole(
    assignmentId: string,
    input: { readonly name: string; readonly key: string; readonly permissions: readonly string[] },
  ): Promise<{ readonly ok: boolean; readonly errorMessage?: string }> {
    try {
      const createRes = await fetch(
        `/api/v1/tenants/${office.tenantId}/offices/${office.id}/roles`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            key: input.key,
            name: input.name,
            permissions: input.permissions,
          }),
        },
      );
      if (!createRes.ok) {
        return {
          ok: false,
          errorMessage: await readApiErrorMessage(createRes, 'Unable to create office custom role'),
        };
      }
      const created = (await createRes.json()) as RoleDto;
      const attachErr = await handleAttachOfficeCustomRole(assignmentId, created.id);
      if (attachErr) {
        return { ok: false, errorMessage: attachErr };
      }
      return { ok: true };
    } catch {
      return { ok: false, errorMessage: 'Network error while creating office custom role' };
    }
  }

  function togglePermission(
    list: readonly string[],
    setList: (next: string[]) => void,
    key: string,
  ) {
    if (list.includes(key)) {
      setList(list.filter((item) => item !== key));
    } else {
      setList([...list, key]);
    }
  }

  const eligibleOfficePermissions = permissions.filter((perm) => {
    if (!perm.isActive) return false;
    if (perm.scopeType !== 'office' && perm.scopeType !== 'shared') return false;
    if (office.effectiveRoleKey !== 'tenant_owner' && !permSet.has(perm.key)) return false;
    return true;
  });

  const filteredPermissions = eligibleOfficePermissions.filter((perm) => {
    const q = permFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      perm.key.toLowerCase().includes(q) ||
      perm.moduleKey.toLowerCase().includes(q) ||
      perm.description.toLowerCase().includes(q)
    );
  });

  async function handleCreateOfficeRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmittingRole(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const res = await fetch(`/api/v1/tenants/${office.tenantId}/offices/${office.id}/roles`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          key: roleKey.trim().toLowerCase(),
          name: roleName.trim(),
          permissions: selectedPermissions,
        }),
      });
      if (!res.ok) {
        setErrorMessage(await readApiErrorMessage(res, 'Unable to create office role'));
        return;
      }
      setRoleKey('');
      setRoleName('');
      setSelectedPermissions([]);
      setSuccessMessage('Office custom role created.');
      await loadOfficeScopeData(office.tenantId, office.id);
    } catch {
      setErrorMessage('Network error while creating office role');
    } finally {
      setSubmittingRole(false);
    }
  }

  async function handleSaveRoleEdit(roleId: string) {
    setSubmittingRole(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const res = await fetch(
        `/api/v1/tenants/${office.tenantId}/offices/${office.id}/roles/${roleId}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            name: editRoleName.trim(),
            permissions: editRolePermissions,
          }),
        },
      );
      if (!res.ok) {
        setErrorMessage(await readApiErrorMessage(res, 'Unable to update office role'));
        return;
      }
      setEditingRoleId(null);
      setSuccessMessage('Office custom role updated.');
      await loadOfficeScopeData(office.tenantId, office.id);
    } catch {
      setErrorMessage('Network error while updating office role');
    } finally {
      setSubmittingRole(false);
    }
  }

  async function handleDeleteOfficeRole(roleId: string) {
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const res = await fetch(
        `/api/v1/tenants/${office.tenantId}/offices/${office.id}/roles/${roleId}`,
        {
          method: 'DELETE',
          credentials: 'same-origin',
        },
      );
      if (!res.ok) {
        setErrorMessage(await readApiErrorMessage(res, 'Unable to delete office role'));
        return;
      }
      setSuccessMessage('Office custom role deleted.');
      await loadOfficeScopeData(office.tenantId, office.id);
    } catch {
      setErrorMessage('Network error while deleting office role');
    }
  }

  const activeMembersCount = officeMembers.filter((m) => m.status === 'active').length;
  const customOfficeRolesCount = officeRoles.filter(
    (r) => !r.isSystem && r.officeId === office.id,
  ).length;
  const filteredOfficeMembers = officeMembers.filter((member) => {
    if (memberStatusFilter !== 'all' && member.status !== memberStatusFilter) return false;
    const q = memberSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      member.userName.toLowerCase().includes(q) ||
      member.userEmail.toLowerCase().includes(q) ||
      (member.roleKey ?? '').toLowerCase().includes(q)
    );
  });

  const editingRole = officeRoles.find((r) => r.id === editingRoleId) ?? null;

  const resolvedTab: OfficeTab =
    (activeTab === 'members' && !canReadMembers) || (activeTab === 'roles' && !canReadRoles)
      ? 'overview'
      : activeTab;

  const navItems: AppShellNavItem[] = [
    {
      key: 'overview',
      label: 'Office Overview',
      testId: 'nav-tab-overview',
      icon: <MapPin className="h-[18px] w-[18px]" aria-hidden="true" />,
      active: resolvedTab === 'overview',
      onClick: () => setActiveTab('overview'),
    },
    ...(canReadMembers
      ? [
          {
            key: 'members',
            label: 'Office Members',
            testId: 'nav-tab-members',
            icon: <Users className="h-[18px] w-[18px]" aria-hidden="true" />,
            active: resolvedTab === 'members',
            badge: `${activeMembersCount}`,
            dividerBefore: true,
            onClick: () => setActiveTab('members'),
          },
        ]
      : []),
    ...(canReadRoles
      ? [
          {
            key: 'roles',
            label: 'Office Roles',
            testId: 'nav-tab-roles',
            icon: <Shield className="h-[18px] w-[18px]" aria-hidden="true" />,
            active: resolvedTab === 'roles',
            badge: `${officeRoles.length}`,
            onClick: () => setActiveTab('roles'),
          },
        ]
      : []),
    {
      key: 'audit',
      label: 'Office Audit Log',
      testId: 'nav-tab-audit',
      icon: <Activity className="h-[18px] w-[18px]" aria-hidden="true" />,
      active: resolvedTab === 'audit',
      badge: canReadAudit ? `${auditLogs.length}` : undefined,
      dividerBefore: true,
      onClick: () => setActiveTab('audit'),
    },
    ...(hasTenantWorkspaceAccess
      ? [
          {
            key: 'tenant-layer',
            label: 'Tenant Scope',
            href: tenantWorkspaceHref,
            icon: <Building2 className="h-[18px] w-[18px]" aria-hidden="true" />,
            dividerBefore: true,
          },
        ]
      : []),
  ];

  const domainSubPath = resolvedTab === 'overview' ? '' : `/${resolvedTab}`;

  return (
    <AppShell
      testId="office-workspace"
      workspace="office"
      brandName={office.tenantName}
      brandMonogram={office.tenantName.charAt(0).toUpperCase()}
      scopeLabel={office.name}
      domainBadgeText={`${portalSlug ?? office.tenantSlug}.${office.slug}.qrew${domainSubPath}`}
      title={office.name}
      subtitle={
        <div className="flex flex-wrap items-center gap-2">
          <span>
            Tenant: <strong className="text-[var(--text-primary)]">{office.tenantName}</strong>
          </span>
          <span>· Role:</span>
          <StatusBadge value={office.effectiveRoleKey} testId="active-office-role" />
          <StatusBadge value={office.status} />
          <span className="inline-flex items-center gap-1.5">
            <span>· ID:</span>
            <code
              data-testid="active-office-id"
              className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px]"
            >
              {office.id}
            </code>
            <CopyButton value={office.id} ariaLabel="Copy active office ID" />
          </span>
        </div>
      }
      navItems={navItems}
      onSignOut={handleSignOut}
      topbarLeftActions={
        hasTenantWorkspaceAccess || canReturnToUniversalHub ? (
          <div className="flex flex-wrap items-center gap-2">
            {hasTenantWorkspaceAccess ? (
              <Link
                href={tenantWorkspaceHref}
                data-testid="back-to-tenant-link"
                className="qrew-topbar-dashed-btn"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Back to Tenant</span>
              </Link>
            ) : null}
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
        ) : undefined
      }
      headerActions={
        accessibleOffices.length > 1 ? (
          <select
            aria-label="Switch office"
            data-testid="switch-office-select"
            value={office.id}
            onChange={(e) => {
              router.push(officeSwitchHref(e.target.value));
            }}
            className="qrew-select w-auto max-w-[220px] min-w-[150px] truncate py-1.5 text-xs font-semibold"
          >
            {accessibleOffices.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.slug})
              </option>
            ))}
          </select>
        ) : null
      }
      sidebarTopSlot={
        <div className="space-y-1.5 rounded-md border border-[var(--accent-border)] bg-[var(--accent-subtle)] p-2.5">
          <div className="text-[10px] font-semibold tracking-wider text-[var(--text-link)] uppercase">
            Active Office Layer
          </div>
          <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
            {office.name}
          </div>
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
            <code className="truncate font-mono">{office.slug}</code>
            <StatusBadge value={office.effectiveRoleKey} />
          </div>
          <div className="border-t border-[var(--border-default)] pt-1.5 text-[11px] text-[var(--text-muted)]">
            Parent tenant:{' '}
            <span className="font-medium text-[var(--text-primary)]">{office.tenantName}</span>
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
            <div
              data-testid="office-user-email"
              className="truncate text-[11px] text-[var(--text-muted)]"
            >
              {initialUser.email}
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
          testId="office-workspace-success"
          message={successMessage}
          onDismiss={() => setSuccessMessage(null)}
        />
      ) : null}

      {/* 1. OFFICE OVERVIEW + SETTINGS */}
      {resolvedTab === 'overview' ? (
        <div className="space-y-6" data-testid="office-view-overview">
          <section
            id="office-overview"
            aria-label="Office summary"
            className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
          >
            <StatCard
              label="Office Status"
              value={office.status}
              caption={`Slug: ${office.slug}`}
              icon={<MapPin className="h-[18px] w-[18px]" aria-hidden="true" />}
              accent="panel"
            />
            <StatCard
              label="Effective Role"
              value={office.effectiveRoleKey}
              caption={
                office.officeRoleKey
                  ? `Assigned role (${office.officeRoleKey})`
                  : 'Inherited from tenant scope'
              }
              icon={<Shield className="h-[18px] w-[18px]" aria-hidden="true" />}
              accent="indigo"
            />
            <StatCard
              label="Office Members"
              value={canReadMembers ? activeMembersCount : 'Restricted'}
              caption={
                canReadMembers
                  ? `${officeMembers.filter((m) => m.status === 'revoked').length} revoked assignments`
                  : 'Member list restricted'
              }
              icon={<Users className="h-[18px] w-[18px]" aria-hidden="true" />}
              accent="emerald"
            />
            <StatCard
              label="Office Roles"
              value={canReadRoles ? officeRoles.length : 'Restricted'}
              caption={
                canReadRoles
                  ? `${customOfficeRolesCount} office-specific custom roles`
                  : 'Role list restricted'
              }
              icon={<KeyRound className="h-[18px] w-[18px]" aria-hidden="true" />}
              accent="amber"
            />
          </section>

          <section id="office-settings" className="qrew-card-surface overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
              <div className="flex items-center gap-2.5">
                <Settings2 className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
                <div>
                  <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                    Office Settings
                  </h2>
                  <p className="text-[12.5px] text-[var(--text-muted)]">
                    Manage profile metadata isolated to this operational branch.
                  </p>
                </div>
              </div>
            </div>

            <div className="p-5">
              {canManageOffice ? (
                <form onSubmit={handleUpdateOfficeSettings} className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="office-edit-name" className="qrew-label">
                      Office name
                    </label>
                    <input
                      id="office-edit-name"
                      type="text"
                      required
                      minLength={2}
                      value={editOfficeName}
                      onChange={(e) => setEditOfficeName(e.target.value)}
                      className="qrew-input"
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="office-edit-slug" className="qrew-label">
                      Office slug
                    </label>
                    <input
                      id="office-edit-slug"
                      type="text"
                      required
                      minLength={2}
                      value={editOfficeSlug}
                      onChange={(e) => setEditOfficeSlug(e.target.value)}
                      className="qrew-input font-mono text-xs"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <button
                      type="submit"
                      className="qrew-btn-primary"
                      data-testid="save-office-settings-btn"
                      disabled={savingSettings}
                    >
                      <span>{savingSettings ? 'Saving settings...' : 'Save office settings'}</span>
                    </button>
                  </div>
                </form>
              ) : (
                <div className="grid gap-4 text-sm sm:grid-cols-3">
                  <div>
                    <div className="text-[11px] font-semibold text-[var(--text-muted)] uppercase">
                      Office Name
                    </div>
                    <div className="mt-1 font-semibold text-[var(--text-primary)]">
                      {office.name}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold text-[var(--text-muted)] uppercase">
                      Slug
                    </div>
                    <div className="mt-1">
                      <code className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-xs">
                        {office.slug}
                      </code>
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold text-[var(--text-muted)] uppercase">
                      Permissions
                    </div>
                    <div className="mt-1 text-xs text-[var(--text-muted)]">
                      Read-only office view (<code>office.profile.update</code> required to edit).
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      ) : null}

      {/* 2. OFFICE MEMBERS */}
      {resolvedTab === 'members' && canReadMembers ? (
        <section
          id="office-members"
          className="qrew-card-surface overflow-hidden"
          data-testid="office-members-panel"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
            <div className="flex items-center gap-2.5">
              <Users className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
              <div>
                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                  Office Members ({filteredOfficeMembers.length})
                </h2>
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  Members assigned specifically to {office.name}.
                </p>
              </div>
            </div>
            {loading ? <span className="text-xs text-[var(--text-muted)]">Syncing...</span> : null}
          </div>

          {canAddMember ? (
            <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  Assign tenant member to this office
                </h3>
                {canReadTenantMembers && activeTenantMembers.length > 0 ? (
                  <div className="flex rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setAssignMode('member')}
                      className={
                        assignMode === 'member'
                          ? 'rounded-[4px] bg-[var(--accent-default)] px-2.5 py-1 font-semibold text-white'
                          : 'rounded-[4px] px-2.5 py-1 font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }
                    >
                      Select member
                    </button>
                    <button
                      type="button"
                      onClick={() => setAssignMode('email')}
                      className={
                        assignMode === 'email'
                          ? 'rounded-[4px] bg-[var(--accent-default)] px-2.5 py-1 font-semibold text-white'
                          : 'rounded-[4px] px-2.5 py-1 font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }
                    >
                      By email
                    </button>
                  </div>
                ) : null}
              </div>

              <form onSubmit={handleAssignMember} className="grid gap-3.5 sm:grid-cols-3">
                {canReadTenantMembers &&
                assignMode === 'member' &&
                activeTenantMembers.length > 0 ? (
                  <div className="space-y-1">
                    <label htmlFor="office-assign-member-select" className="qrew-label">
                      Tenant member
                    </label>
                    <select
                      id="office-assign-member-select"
                      value={effectiveAssignMembershipId}
                      onChange={(e) => setAssignMembershipId(e.target.value)}
                      className="qrew-select"
                    >
                      {activeTenantMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({m.email})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label htmlFor="office-assign-email" className="qrew-label">
                      Tenant member email
                    </label>
                    <input
                      id="office-assign-email"
                      data-testid="office-assign-email-input"
                      type="email"
                      required
                      value={assignEmail}
                      onChange={(e) => setAssignEmail(e.target.value)}
                      placeholder="teammate@company.com"
                      className="qrew-input"
                    />
                  </div>
                )}

                <div className="space-y-1">
                  <label htmlFor="office-assign-role" className="qrew-label">
                    Office role
                  </label>
                  <select
                    id="office-assign-role"
                    data-testid="office-assign-role-select"
                    value={effectiveAssignRoleId}
                    onChange={(e) => setAssignRoleId(e.target.value)}
                    className="qrew-select"
                  >
                    {assignableRoles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.key})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-end">
                  <button
                    type="submit"
                    data-testid="office-assign-submit-btn"
                    className="qrew-btn-primary w-full"
                    disabled={submittingAssign || !effectiveAssignRoleId}
                  >
                    <UserCheck className="h-4 w-4" aria-hidden="true" />
                    <span>{submittingAssign ? 'Assigning...' : 'Assign to office'}</span>
                  </button>
                </div>
              </form>
            </div>
          ) : null}

          <div className="p-5">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)] p-0.5">
                {(['all', 'active', 'revoked'] as const).map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setMemberStatusFilter(status)}
                    className={
                      memberStatusFilter === status
                        ? 'rounded-[4px] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-semibold text-[var(--text-primary)] shadow-xs'
                        : 'rounded-[4px] px-2.5 py-1 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }
                  >
                    {status === 'all' ? 'All' : status}
                  </button>
                ))}
              </div>

              <div className="relative min-w-[200px] sm:w-64">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  aria-label="Search office members"
                  placeholder="Search office members..."
                  value={memberSearch}
                  onChange={(e) => setMemberSearch(e.target.value)}
                  className="qrew-input pl-8 text-xs"
                />
              </div>
            </div>

            {filteredOfficeMembers.length === 0 ? (
              <p className="py-6 text-center text-[13px] text-[var(--text-muted)]">
                No members assigned to this office yet.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-[var(--border-default)]">
                <table
                  className="w-full border-collapse text-left text-[13px]"
                  data-testid="office-members-table"
                >
                  <thead>
                    <tr className="qrew-table-th">
                      <th className="px-4 py-2.5">Member</th>
                      <th className="px-4 py-2.5">Office Role</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {filteredOfficeMembers.map((member) => (
                      <tr
                        key={member.id}
                        data-testid={`office-member-row-${member.userEmail}`}
                        className="qrew-table-row"
                      >
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[var(--text-primary)]">
                            {member.userName}
                          </div>
                          <div className="text-xs text-[var(--text-muted)]">{member.userEmail}</div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="space-y-1.5">
                            {canUpdateMember && canAssignMemberRole ? (
                              <select
                                aria-label={`Office role for ${member.userEmail}`}
                                value={member.roleId ?? ''}
                                onChange={(e) =>
                                  handleUpdateAssignment(member.id, { roleId: e.target.value })
                                }
                                className="qrew-select w-auto min-w-[150px] py-1.5 text-xs"
                              >
                                {officeRoles
                                  .filter((r) => r.id === member.roleId || canDelegateRole(r))
                                  .map((r) => (
                                    <option key={r.id} value={r.id}>
                                      {r.name}
                                    </option>
                                  ))}
                              </select>
                            ) : (
                              <StatusBadge value={member.roleKey} />
                            )}

                            {member.customRoles.length > 0 || canAssignMemberRole ? (
                              <div className="flex flex-wrap items-center gap-1">
                                {member.customRoles.map((cr) => (
                                  <span
                                    key={cr.id}
                                    data-testid={`office-member-custom-role-${member.userEmail}-${cr.key}`}
                                    className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--accent-border)] bg-[var(--accent-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)]"
                                  >
                                    <span>+{cr.name}</span>
                                    {canAssignMemberRole ? (
                                      <button
                                        type="button"
                                        aria-label={`Remove ${cr.name} from ${member.userEmail}`}
                                        data-testid={`remove-office-custom-role-${member.userEmail}-${cr.key}`}
                                        onClick={() =>
                                          void handleDetachOfficeCustomRole(member.id, cr.id)
                                        }
                                        className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]"
                                      >
                                        <X className="h-2.5 w-2.5" aria-hidden="true" />
                                      </button>
                                    ) : null}
                                  </span>
                                ))}
                                {canAssignMemberRole ? (
                                  <button
                                    type="button"
                                    data-testid={`add-office-custom-role-${member.userEmail}`}
                                    onClick={() => setManagingAssignmentId(member.id)}
                                    className="inline-flex items-center gap-0.5 rounded-[4px] border border-dashed border-[var(--border-strong)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-link)] transition-colors hover:border-[var(--text-link)] hover:bg-[var(--accent-subtle)]"
                                  >
                                    <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                                    <span>Custom role</span>
                                  </button>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge
                            value={member.status}
                            testId={`office-member-status-${member.userEmail}`}
                          />
                        </td>
                        <td className="px-4 py-3 text-right">
                          {member.status === 'active' && canUpdateMember && canRemoveMember ? (
                            <button
                              type="button"
                              className="qrew-btn-danger-soft"
                              data-testid={`revoke-office-member-${member.userEmail}`}
                              onClick={() =>
                                handleUpdateAssignment(member.id, { status: 'revoked' })
                              }
                            >
                              Revoke
                            </button>
                          ) : member.status === 'revoked' && canUpdateMember ? (
                            <button
                              type="button"
                              className="qrew-btn-compact"
                              data-testid={`activate-office-member-${member.userEmail}`}
                              onClick={() =>
                                handleUpdateAssignment(member.id, { status: 'active' })
                              }
                            >
                              Reactivate
                            </button>
                          ) : (
                            <span className="text-xs text-[var(--text-muted)]">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      ) : null}

      {/* 3. OFFICE ROLES */}
      {resolvedTab === 'roles' && canReadRoles ? (
        <section
          id="office-roles"
          className="qrew-card-surface overflow-hidden"
          data-testid="office-roles-panel"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
            <div className="flex items-center gap-2.5">
              <Shield className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
              <div>
                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                  Office Roles ({officeRoles.length})
                </h2>
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  Roles scoped exclusively to office operations and access control.
                </p>
              </div>
            </div>
          </div>

          <div className="grid gap-5 p-5 xl:grid-cols-12">
            {canCreateRole ? (
              <div className="qrew-nested-surface p-4 xl:col-span-5">
                <h3 className="mb-3 text-sm font-semibold text-[var(--text-primary)]">
                  Create office custom role
                </h3>
                <form onSubmit={handleCreateOfficeRole} className="space-y-3.5">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label htmlFor="office-role-name" className="qrew-label">
                        Role name
                      </label>
                      <input
                        id="office-role-name"
                        type="text"
                        required
                        minLength={2}
                        value={roleName}
                        onChange={(e) => setRoleName(e.target.value)}
                        placeholder="Branch Coordinator"
                        className="qrew-input"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="office-role-key" className="qrew-label">
                        Role key
                      </label>
                      <input
                        id="office-role-key"
                        type="text"
                        required
                        minLength={2}
                        value={roleKey}
                        onChange={(e) => setRoleKey(e.target.value)}
                        placeholder="branch-coord"
                        className="qrew-input font-mono text-xs"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="office-perm-filter" className="qrew-label">
                      Office permissions ({selectedPermissions.length} selected)
                    </label>
                    <input
                      id="office-perm-filter"
                      type="text"
                      value={permFilter}
                      onChange={(e) => setPermFilter(e.target.value)}
                      placeholder="Filter office permissions..."
                      className="qrew-input text-xs"
                    />
                    <div className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                      {filteredPermissions.slice(0, 60).map((perm) => (
                        <label
                          key={perm.key}
                          className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                        >
                          <input
                            type="checkbox"
                            className="qrew-permission-checkbox"
                            checked={selectedPermissions.includes(perm.key)}
                            onChange={() =>
                              togglePermission(
                                selectedPermissions,
                                setSelectedPermissions,
                                perm.key,
                              )
                            }
                          />
                          <code className="font-mono">{perm.key}</code>
                        </label>
                      ))}
                    </div>
                  </div>

                  <button
                    type="submit"
                    data-testid="create-office-role-btn"
                    className="qrew-btn-primary w-full"
                    disabled={submittingRole}
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>{submittingRole ? 'Creating role...' : 'Create office role'}</span>
                  </button>
                </form>
              </div>
            ) : null}

            <div className={canCreateRole ? 'space-y-4 xl:col-span-7' : 'space-y-4 xl:col-span-12'}>
              <div className="overflow-x-auto rounded-lg border border-[var(--border-default)]">
                <table
                  className="w-full border-collapse text-left text-[13px]"
                  data-testid="office-roles-table"
                >
                  <thead>
                    <tr className="qrew-table-th">
                      <th className="px-4 py-2.5">Role</th>
                      <th className="px-4 py-2.5">Origin</th>
                      <th className="px-4 py-2.5">Permissions</th>
                      <th className="px-4 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {officeRoles.map((role) => {
                      const isOwnedByThisOffice = !role.isSystem && role.officeId === office.id;
                      return (
                        <tr
                          key={role.id}
                          data-testid={`office-role-row-${role.key}`}
                          className="qrew-table-row"
                        >
                          <td className="px-4 py-3">
                            <div className="font-semibold text-[var(--text-primary)]">
                              {role.name}
                            </div>
                            <div className="text-xs text-[var(--text-muted)]">
                              <code className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono">
                                {role.key}
                              </code>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs text-[var(--text-muted)]">
                            {role.isSystem
                              ? 'System preset'
                              : role.officeId === office.id
                                ? 'This office'
                                : 'Tenant-wide template'}
                          </td>
                          <td className="px-4 py-3">
                            <span className="inline-flex items-center rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-xs font-semibold text-[var(--text-link)]">
                              {role.permissions.length} perms
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            {isOwnedByThisOffice ? (
                              <div className="flex justify-end gap-1.5">
                                {canUpdateRole && canGrantRolePerm ? (
                                  <button
                                    type="button"
                                    className="qrew-btn-compact"
                                    onClick={() => {
                                      setEditingRoleId(role.id);
                                      setEditRoleName(role.name);
                                      setEditRolePermissions([...role.permissions]);
                                    }}
                                  >
                                    <Pencil className="h-3 w-3" aria-hidden="true" />
                                    <span>Edit</span>
                                  </button>
                                ) : null}
                                {canDeleteRole ? (
                                  <button
                                    type="button"
                                    className="qrew-btn-danger-soft"
                                    data-testid={`delete-office-role-${role.key}`}
                                    onClick={() => handleDeleteOfficeRole(role.id)}
                                  >
                                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                                    <span>Delete</span>
                                  </button>
                                ) : null}
                              </div>
                            ) : (
                              <span className="text-xs text-[var(--text-muted)]">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {editingRole ? (
                <div className="rounded-lg border border-[var(--text-link)] bg-[var(--accent-subtle)] p-4">
                  <h4 className="mb-3 text-sm font-semibold text-[var(--text-primary)]">
                    Edit office role: <code className="font-mono">{editingRole.key}</code>
                  </h4>
                  <div className="mb-3 space-y-1">
                    <label htmlFor="edit-office-role-name" className="qrew-label">
                      Role name
                    </label>
                    <input
                      id="edit-office-role-name"
                      type="text"
                      value={editRoleName}
                      onChange={(e) => setEditRoleName(e.target.value)}
                      className="qrew-input"
                    />
                  </div>
                  <div className="mb-3 max-h-40 space-y-1 overflow-y-auto rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                    {eligibleOfficePermissions.slice(0, 60).map((perm) => (
                      <label
                        key={perm.key}
                        className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                      >
                        <input
                          type="checkbox"
                          className="qrew-permission-checkbox"
                          checked={editRolePermissions.includes(perm.key)}
                          onChange={() =>
                            togglePermission(editRolePermissions, setEditRolePermissions, perm.key)
                          }
                        />
                        <code className="font-mono">{perm.key}</code>
                      </label>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="qrew-btn-primary"
                      disabled={submittingRole}
                      onClick={() => handleSaveRoleEdit(editingRole.id)}
                    >
                      Save role
                    </button>
                    <button
                      type="button"
                      className="qrew-btn-secondary"
                      onClick={() => setEditingRoleId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      {/* 4. OFFICE AUDIT LOG TRAIL */}
      {resolvedTab === 'audit' ? (
        <div id="office-audit">
          <AuditLogTable
            title="Office Audit Log Trail"
            description={`Events scoped exclusively to ${office.name}.`}
            logs={auditLogs}
            scopeOptions={['office']}
            sectionTestId="office-audit-log-section"
            tableTestId="office-audit-logs-table"
            scopeSelectLabel="Filter office audit scope"
            searchLabel="Search office audit events"
            restrictedMessage={
              canReadAudit
                ? null
                : 'Your current office role does not hold shared.audit.event.read.'
            }
          />
        </div>
      ) : null}

      <CustomRolesMemberDialog
        open={managingOfficeMember !== null}
        onClose={() => setManagingAssignmentId(null)}
        scopeLabel={`Office · ${office.name}`}
        targetName={managingOfficeMember?.userName ?? ''}
        targetEmail={managingOfficeMember?.userEmail ?? ''}
        primaryRoleName={managingOfficeMember?.roleName ?? ''}
        primaryRoleKey={managingOfficeMember?.roleKey ?? ''}
        attachedRoles={managingOfficeMember?.customRoles ?? []}
        availableCustomRoles={attachableCustomOfficeRoles}
        canCreateRole={canCreateRole}
        eligiblePermissions={eligibleOfficePermissions}
        onAttachRole={(roleId) =>
          managingOfficeMember
            ? handleAttachOfficeCustomRole(managingOfficeMember.id, roleId)
            : Promise.resolve(null)
        }
        onDetachRole={(roleId) =>
          managingOfficeMember
            ? handleDetachOfficeCustomRole(managingOfficeMember.id, roleId)
            : Promise.resolve(null)
        }
        onCreateAndAttachRole={(input) =>
          managingOfficeMember
            ? handleCreateAndAttachOfficeCustomRole(managingOfficeMember.id, input)
            : Promise.resolve({ ok: false })
        }
      />
    </AppShell>
  );
}
