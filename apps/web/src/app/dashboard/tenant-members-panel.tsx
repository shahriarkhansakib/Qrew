'use client';

import type {
  OfficeDto,
  PermissionCatalogItemDto,
  RoleDto,
  TenantInvitationDto,
  TenantMemberDto,
  TenantWithRoleDto,
} from '@qrew/contracts';
import {
  Building2,
  Mail,
  MapPin,
  Plus,
  Search,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { CustomRolesMemberDialog } from '@/components/ui/custom-roles-member-dialog';
import { StatusBadge } from '@/components/ui/status-badge';
import { getInitials, readApiErrorMessage } from '@/lib/ui-utils';

interface TenantMembersPanelProps {
  readonly tenant: TenantWithRoleDto;
  readonly offices: readonly OfficeDto[];
  readonly roles: readonly RoleDto[];
  readonly permissions?: readonly PermissionCatalogItemDto[];
  readonly actorPermissions?: readonly string[];
  readonly canAssignRoles?: boolean;
  readonly canCreateRoles?: boolean;
  readonly members: readonly TenantMemberDto[];
  readonly invitations: readonly TenantInvitationDto[];
  readonly currentUserId: string | null;
  readonly currentMembershipId?: string;
  readonly onRefresh: () => Promise<void>;
  readonly onNotify: (type: 'error' | 'success', message: string) => void;
}

export function TenantMembersPanel({
  tenant,
  offices,
  roles,
  permissions = [],
  actorPermissions = [],
  canAssignRoles = true,
  canCreateRoles = false,
  members,
  invitations,
  currentUserId,
  currentMembershipId,
  onRefresh,
  onNotify,
}: TenantMembersPanelProps) {
  const tenantRoles = roles.filter((r) => r.scopeType === 'tenant');
  const invitableTenantRoles = tenantRoles.filter((r) => r.key !== 'tenant_owner');
  const defaultInviteRoleId =
    invitableTenantRoles.find((r) => r.key === 'tenant_admin')?.id ??
    invitableTenantRoles[0]?.id ??
    '';

  const [managingMembershipId, setManagingMembershipId] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRoleId, setInviteRoleId] = useState(defaultInviteRoleId);
  const [inviteOfficeId, setInviteOfficeId] = useState('');
  const [inviteOfficeRoleId, setInviteOfficeRoleId] = useState('');
  const [submittingInvite, setSubmittingInvite] = useState(false);

  const [assignOfficeId, setAssignOfficeId] = useState(offices[0]?.id ?? '');
  const [assignMembershipId, setAssignMembershipId] = useState('');
  const [assignOfficeRoleId, setAssignOfficeRoleId] = useState('');
  const [submittingAssign, setSubmittingAssign] = useState(false);

  const [memberSearch, setMemberSearch] = useState('');
  const [memberStatusFilter, setMemberStatusFilter] = useState<
    'all' | 'active' | 'suspended' | 'revoked'
  >('all');

  const effectiveInviteRoleId = invitableTenantRoles.some((r) => r.id === inviteRoleId)
    ? inviteRoleId
    : defaultInviteRoleId;

  const officeRolesForInvite = roles.filter(
    (r) => r.scopeType === 'office' && (r.officeId === null || r.officeId === inviteOfficeId),
  );
  const effectiveAssignOfficeId = offices.some((o) => o.id === assignOfficeId)
    ? assignOfficeId
    : (offices[0]?.id ?? '');
  const officeRolesForAssign = roles.filter(
    (r) =>
      r.scopeType === 'office' && (r.officeId === null || r.officeId === effectiveAssignOfficeId),
  );
  const activeMembers = members.filter((m) => m.status === 'active');
  const effectiveAssignMembershipId = activeMembers.some((m) => m.id === assignMembershipId)
    ? assignMembershipId
    : (activeMembers[0]?.id ?? '');
  const effectiveAssignRoleId = officeRolesForAssign.some((r) => r.id === assignOfficeRoleId)
    ? assignOfficeRoleId
    : (officeRolesForAssign.find((r) => r.key === 'office_member')?.id ??
      officeRolesForAssign[0]?.id ??
      '');

  const isOwner = tenant.roleKey === 'tenant_owner';

  const filteredMembers = members.filter((member) => {
    if (memberStatusFilter !== 'all' && member.status !== memberStatusFilter) return false;
    const q = memberSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      member.name.toLowerCase().includes(q) ||
      member.email.toLowerCase().includes(q) ||
      (member.roleKey ?? '').toLowerCase().includes(q)
    );
  });

  async function handleInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!effectiveInviteRoleId) return;
    setSubmittingInvite(true);
    try {
      const res = await fetch(`/api/v1/tenants/${tenant.id}/invitations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          email: inviteEmail.trim(),
          roleId: effectiveInviteRoleId,
          ...(inviteOfficeId ? { officeId: inviteOfficeId } : {}),
          ...(inviteOfficeId && inviteOfficeRoleId ? { officeRoleId: inviteOfficeRoleId } : {}),
        }),
      });
      if (!res.ok) {
        onNotify('error', await readApiErrorMessage(res, 'Unable to send invitation'));
        return;
      }
      setInviteEmail('');
      setInviteOfficeId('');
      setInviteOfficeRoleId('');
      onNotify('success', 'Invitation sent.');
      await onRefresh();
    } catch {
      onNotify('error', 'Network error while sending invitation');
    } finally {
      setSubmittingInvite(false);
    }
  }

  async function handleRevokeInvitation(invitationId: string) {
    try {
      const res = await fetch(`/api/v1/tenants/${tenant.id}/invitations/${invitationId}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        onNotify('error', await readApiErrorMessage(res, 'Unable to revoke invitation'));
        return;
      }
      onNotify('success', 'Invitation revoked.');
      await onRefresh();
    } catch {
      onNotify('error', 'Network error while revoking invitation');
    }
  }

  async function handleRoleChange(membershipId: string, roleId: string) {
    try {
      const res = await fetch(`/api/v1/tenants/${tenant.id}/members/${membershipId}/role`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ roleId }),
      });
      if (!res.ok) {
        onNotify('error', await readApiErrorMessage(res, 'Unable to update member role'));
        return;
      }
      onNotify('success', 'Member role updated.');
      await onRefresh();
    } catch {
      onNotify('error', 'Network error while updating member role');
    }
  }

  async function handleStatusChange(
    membershipId: string,
    status: 'active' | 'suspended' | 'revoked',
  ) {
    try {
      const res = await fetch(`/api/v1/tenants/${tenant.id}/members/${membershipId}/status`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        onNotify('error', await readApiErrorMessage(res, 'Unable to update member status'));
        return;
      }
      onNotify('success', `Member status set to ${status}.`);
      await onRefresh();
    } catch {
      onNotify('error', 'Network error while updating member status');
    }
  }

  async function handleTransferOwnership(targetMembershipId: string) {
    try {
      const res = await fetch(`/api/v1/tenants/${tenant.id}/ownership/transfer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ targetMembershipId }),
      });
      if (!res.ok) {
        onNotify('error', await readApiErrorMessage(res, 'Unable to transfer ownership'));
        return;
      }
      onNotify(
        'success',
        'Tenant ownership transferred. The new owner now has a universal platform account.',
      );
      await onRefresh();
    } catch {
      onNotify('error', 'Network error while transferring ownership');
    }
  }

  async function handleDeletePermanently(membershipId: string, email: string) {
    try {
      const res = await fetch(`/api/v1/tenants/${tenant.id}/members/${membershipId}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        onNotify('error', await readApiErrorMessage(res, 'Unable to permanently delete member'));
        return;
      }
      onNotify('success', `Member ${email} permanently deleted. You can re-invite this email.`);
      await onRefresh();
    } catch {
      onNotify('error', 'Network error while permanently deleting member');
    }
  }

  async function handleAssignOffice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!effectiveAssignOfficeId || !effectiveAssignMembershipId || !effectiveAssignRoleId) return;
    setSubmittingAssign(true);
    try {
      const res = await fetch(
        `/api/v1/tenants/${tenant.id}/offices/${effectiveAssignOfficeId}/members`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            membershipId: effectiveAssignMembershipId,
            roleId: effectiveAssignRoleId,
          }),
        },
      );
      if (!res.ok) {
        onNotify('error', await readApiErrorMessage(res, 'Unable to assign member to office'));
        return;
      }
      onNotify('success', 'Office assignment updated.');
      await onRefresh();
    } catch {
      onNotify('error', 'Network error while assigning member to office');
    } finally {
      setSubmittingAssign(false);
    }
  }

  async function handleRevokeOfficeAssignment(officeId: string, assignmentId: string) {
    try {
      const res = await fetch(
        `/api/v1/tenants/${tenant.id}/offices/${officeId}/members/${assignmentId}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ status: 'revoked' }),
        },
      );
      if (!res.ok) {
        onNotify('error', await readApiErrorMessage(res, 'Unable to revoke office assignment'));
        return;
      }
      onNotify('success', 'Office assignment revoked.');
      await onRefresh();
    } catch {
      onNotify('error', 'Network error while revoking office assignment');
    }
  }

  const actorPermSet = new Set(actorPermissions);
  const attachableCustomTenantRoles = tenantRoles.filter(
    (r) =>
      !r.isSystem &&
      (isOwner ||
        actorPermSet.size === 0 ||
        r.permissions.every((permission) => actorPermSet.has(permission))),
  );
  const eligibleTenantPermissions = permissions.filter((perm) => {
    if (!perm.isActive || perm.scopeType === 'platform' || perm.key === 'tenant.owner.transfer') {
      return false;
    }
    if (!isOwner && actorPermSet.size > 0 && !actorPermSet.has(perm.key)) {
      return false;
    }
    return true;
  });
  const managingMember = members.find((m) => m.id === managingMembershipId) ?? null;

  async function handleAttachCustomRole(
    membershipId: string,
    roleId: string,
  ): Promise<string | null> {
    try {
      const res = await fetch(`/api/v1/tenants/${tenant.id}/members/${membershipId}/custom-roles`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ roleId }),
      });
      if (!res.ok) {
        return await readApiErrorMessage(res, 'Unable to add custom role');
      }
      onNotify('success', 'Custom role added to member.');
      await onRefresh();
      return null;
    } catch {
      return 'Network error while adding custom role';
    }
  }

  async function handleDetachCustomRole(
    membershipId: string,
    roleId: string,
  ): Promise<string | null> {
    try {
      const res = await fetch(
        `/api/v1/tenants/${tenant.id}/members/${membershipId}/custom-roles/${roleId}`,
        {
          method: 'DELETE',
          credentials: 'same-origin',
        },
      );
      if (!res.ok) {
        const msg = await readApiErrorMessage(res, 'Unable to remove custom role');
        onNotify('error', msg);
        return msg;
      }
      onNotify('success', 'Custom role removed from member.');
      await onRefresh();
      return null;
    } catch {
      return 'Network error while removing custom role';
    }
  }

  async function handleCreateAndAttachCustomRole(
    membershipId: string,
    input: { readonly name: string; readonly key: string; readonly permissions: readonly string[] },
  ): Promise<{ readonly ok: boolean; readonly errorMessage?: string }> {
    try {
      const createRes = await fetch(`/api/v1/tenants/${tenant.id}/roles`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          key: input.key,
          name: input.name,
          scopeType: 'tenant',
          permissions: input.permissions,
        }),
      });
      if (!createRes.ok) {
        return {
          ok: false,
          errorMessage: await readApiErrorMessage(createRes, 'Unable to create custom role'),
        };
      }
      const created = (await createRes.json()) as RoleDto;
      const attachErr = await handleAttachCustomRole(membershipId, created.id);
      if (attachErr) {
        return { ok: false, errorMessage: attachErr };
      }
      return { ok: true };
    } catch {
      return { ok: false, errorMessage: 'Network error while creating custom role' };
    }
  }

  return (
    <section id="members" className="space-y-6" data-testid="members-panel">
      {/* Header + Action Forms */}
      <div className="qrew-card-surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-[var(--accent-subtle)] text-[var(--text-link)]">
              <Users className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                Members, Invitations &amp; Office Assignments
              </h2>
              <p className="text-[12.5px] text-[var(--text-muted)]">
                Invite verified teammates, scope office roles, and manage membership access state.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            <span className="rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-1 font-medium">
              {activeMembers.length} active members
            </span>
            <span className="rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-1 font-medium">
              {invitations.filter((i) => i.status === 'pending').length} pending invites
            </span>
          </div>
        </div>

        <div className="grid gap-5 p-5 lg:grid-cols-2">
          {/* Invite Form */}
          <div className="qrew-nested-surface p-4">
            <div className="mb-3 flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">Invite member</h3>
            </div>

            <form onSubmit={handleInvite} className="space-y-3.5">
              <div className="grid gap-3.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="invite-email" className="qrew-label">
                    Invitee email
                  </label>
                  <input
                    id="invite-email"
                    type="email"
                    required
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="teammate@company.com"
                    className="qrew-input"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="invite-role" className="qrew-label">
                    Tenant role
                  </label>
                  <select
                    id="invite-role"
                    value={effectiveInviteRoleId}
                    onChange={(e) => setInviteRoleId(e.target.value)}
                    className="qrew-select"
                  >
                    {invitableTenantRoles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.key})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {offices.length > 0 ? (
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="invite-office" className="qrew-label">
                      Initial office (optional)
                    </label>
                    <select
                      id="invite-office"
                      value={inviteOfficeId}
                      onChange={(e) => {
                        setInviteOfficeId(e.target.value);
                        setInviteOfficeRoleId('');
                      }}
                      className="qrew-select"
                    >
                      <option value="">No initial office</option>
                      {offices.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name} ({o.slug})
                        </option>
                      ))}
                    </select>
                  </div>

                  {inviteOfficeId ? (
                    <div className="space-y-1">
                      <label htmlFor="invite-office-role" className="qrew-label">
                        Initial office role
                      </label>
                      <select
                        id="invite-office-role"
                        value={inviteOfficeRoleId}
                        onChange={(e) => setInviteOfficeRoleId(e.target.value)}
                        className="qrew-select"
                      >
                        <option value="">Default (Office Member)</option>
                        {officeRolesForInvite.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name} ({r.key})
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <button
                type="submit"
                className="qrew-btn-primary w-full sm:w-auto"
                data-testid="send-invitation-btn"
                disabled={submittingInvite}
              >
                <Mail className="h-4 w-4" aria-hidden="true" />
                <span>{submittingInvite ? 'Sending invitation...' : 'Send invitation'}</span>
              </button>
            </form>
          </div>

          {/* Office Assignment Form */}
          <div className="qrew-nested-surface p-4">
            <div className="mb-3 flex items-center gap-2">
              <MapPin className="h-4 w-4 text-[#0f766e] dark:text-[#2dd4bf]" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Assign member to office
              </h3>
            </div>

            {offices.length === 0 || activeMembers.length === 0 ? (
              <div className="flex min-h-[132px] items-center justify-center rounded-md border border-dashed border-[var(--border-strong)] p-4 text-center text-xs text-[var(--text-muted)]">
                Create at least one office and active member to assign office roles.
              </div>
            ) : (
              <form onSubmit={handleAssignOffice} className="space-y-3.5">
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="assign-office" className="qrew-label">
                      Office
                    </label>
                    <select
                      id="assign-office"
                      value={effectiveAssignOfficeId}
                      onChange={(e) => setAssignOfficeId(e.target.value)}
                      className="qrew-select"
                    >
                      {offices.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="assign-office-role" className="qrew-label">
                      Office role
                    </label>
                    <select
                      id="assign-office-role"
                      value={effectiveAssignRoleId}
                      onChange={(e) => setAssignOfficeRoleId(e.target.value)}
                      className="qrew-select"
                    >
                      {officeRolesForAssign.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} ({r.key})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-1">
                  <label htmlFor="assign-member" className="qrew-label">
                    Tenant member
                  </label>
                  <select
                    id="assign-member"
                    value={effectiveAssignMembershipId}
                    onChange={(e) => setAssignMembershipId(e.target.value)}
                    className="qrew-select"
                  >
                    {activeMembers.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.email})
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="submit"
                  className="qrew-btn-primary w-full sm:w-auto"
                  data-testid="assign-office-btn"
                  disabled={submittingAssign}
                >
                  <UserCheck className="h-4 w-4" aria-hidden="true" />
                  <span>{submittingAssign ? 'Assigning...' : 'Assign to office'}</span>
                </button>
              </form>
            )}
          </div>
        </div>

        {/* Members Table */}
        <div className="border-t border-[var(--border-subtle)] px-5 py-4">
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Tenant Members ({filteredMembers.length})
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)] p-0.5">
                {(['all', 'active', 'suspended', 'revoked'] as const).map((status) => (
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

              <div className="relative min-w-[200px] flex-1 sm:w-56 sm:flex-none">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  aria-label="Search tenant members"
                  placeholder="Search name or email..."
                  value={memberSearch}
                  onChange={(e) => setMemberSearch(e.target.value)}
                  className="qrew-input pl-8 text-xs"
                />
              </div>
            </div>
          </div>

          {filteredMembers.length === 0 ? (
            <p className="py-6 text-center text-[13px] text-[var(--text-muted)]">
              No members found.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-[var(--border-default)]">
              <table
                className="w-full border-collapse text-left text-[13px]"
                data-testid="tenant-members-table"
              >
                <thead>
                  <tr className="qrew-table-th">
                    <th className="px-4 py-2.5">Member</th>
                    <th className="px-4 py-2.5">Role</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Offices</th>
                    <th className="px-4 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {filteredMembers.map((member) => {
                    const isSelf =
                      (currentMembershipId !== undefined && member.id === currentMembershipId) ||
                      (currentUserId !== null && member.userId === currentUserId);
                    return (
                      <tr
                        key={member.id}
                        data-testid={`member-row-${member.email}`}
                        className="qrew-table-row"
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[var(--accent-subtle)] text-xs font-bold text-[var(--text-link)]">
                              {getInitials(member.name || member.email)}
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate font-semibold text-[var(--text-primary)]">
                                  {member.name}
                                </span>
                                <span
                                  data-testid={`member-account-type-${member.email}`}
                                  className={
                                    member.accountType === 'universal'
                                      ? 'rounded-[4px] border border-[#bfdbfe] bg-[#eff6ff] px-1.5 py-0.5 text-[10px] font-semibold text-[#1d4ed8] dark:border-[rgba(37,99,235,0.4)] dark:bg-[rgba(37,99,235,0.2)] dark:text-[#93c5fd]'
                                      : 'rounded-[4px] border border-[#ddd6fe] bg-[#f5f3ff] px-1.5 py-0.5 text-[10px] font-semibold text-[#6d28d9] dark:border-[rgba(124,58,237,0.4)] dark:bg-[rgba(124,58,237,0.2)] dark:text-[#c4b5fd]'
                                  }
                                >
                                  {member.accountType === 'universal'
                                    ? 'Universal'
                                    : 'Tenant Local'}
                                </span>
                              </div>
                              <div className="truncate text-xs text-[var(--text-muted)]">
                                {member.email}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="space-y-1.5">
                            <select
                              aria-label={`Role for ${member.email}`}
                              value={member.roleId ?? ''}
                              disabled={!isOwner && member.roleKey === 'tenant_owner'}
                              onChange={(e) => handleRoleChange(member.id, e.target.value)}
                              className="qrew-select w-auto min-w-[140px] py-1.5 text-xs"
                            >
                              {tenantRoles
                                .filter(
                                  (r) =>
                                    isOwner || r.key !== 'tenant_owner' || r.id === member.roleId,
                                )
                                .map((r) => (
                                  <option key={r.id} value={r.id}>
                                    {r.name}
                                  </option>
                                ))}
                            </select>

                            {member.customRoles.length > 0 || canAssignRoles ? (
                              <div className="flex flex-wrap items-center gap-1">
                                {member.customRoles.map((cr) => (
                                  <span
                                    key={cr.id}
                                    data-testid={`member-custom-role-${member.email}-${cr.key}`}
                                    className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--accent-border)] bg-[var(--accent-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)]"
                                  >
                                    <span>+{cr.name}</span>
                                    {canAssignRoles ? (
                                      <button
                                        type="button"
                                        aria-label={`Remove ${cr.name} from ${member.email}`}
                                        data-testid={`remove-member-custom-role-${member.email}-${cr.key}`}
                                        onClick={() =>
                                          void handleDetachCustomRole(member.id, cr.id)
                                        }
                                        className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]"
                                      >
                                        <X className="h-2.5 w-2.5" aria-hidden="true" />
                                      </button>
                                    ) : null}
                                  </span>
                                ))}
                                {canAssignRoles ? (
                                  <button
                                    type="button"
                                    data-testid={`add-member-custom-role-${member.email}`}
                                    onClick={() => setManagingMembershipId(member.id)}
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
                            testId={`member-status-${member.email}`}
                          />
                        </td>
                        <td className="px-4 py-3">
                          {member.officeAssignments.length === 0 ? (
                            <span className="text-xs text-[var(--text-muted)]">None</span>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {member.officeAssignments.map((oa) => (
                                <span
                                  key={oa.id}
                                  className="inline-flex items-center gap-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-0.5 text-xs text-[var(--text-primary)]"
                                >
                                  <Building2
                                    className="h-3 w-3 text-[var(--text-muted)]"
                                    aria-hidden="true"
                                  />
                                  <span className="font-medium">{oa.officeName}:</span>
                                  <code className="font-mono text-[11px]">{oa.roleKey}</code>
                                  <span className="text-[10px] text-[var(--text-muted)]">
                                    ({oa.status})
                                  </span>
                                  {oa.status === 'active' ? (
                                    <button
                                      type="button"
                                      aria-label={`Revoke ${oa.officeName} assignment`}
                                      onClick={() =>
                                        handleRevokeOfficeAssignment(oa.officeId, oa.id)
                                      }
                                      className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]"
                                    >
                                      <X className="h-3 w-3" aria-hidden="true" />
                                    </button>
                                  ) : null}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="flex flex-wrap justify-end gap-1.5">
                            {member.status === 'active' ? (
                              <>
                                <button
                                  type="button"
                                  className="qrew-btn-compact"
                                  data-testid={`suspend-member-${member.email}`}
                                  onClick={() => handleStatusChange(member.id, 'suspended')}
                                >
                                  Suspend
                                </button>
                                <button
                                  type="button"
                                  className="qrew-btn-danger-soft"
                                  data-testid={`revoke-member-${member.email}`}
                                  onClick={() => handleStatusChange(member.id, 'revoked')}
                                >
                                  Revoke
                                </button>
                                {isOwner && !isSelf && member.roleKey !== 'tenant_owner' ? (
                                  <button
                                    type="button"
                                    className="qrew-btn-compact"
                                    data-testid={`transfer-owner-${member.email}`}
                                    onClick={() => handleTransferOwnership(member.id)}
                                  >
                                    Make owner
                                  </button>
                                ) : null}
                              </>
                            ) : (
                              <button
                                type="button"
                                className="qrew-btn-compact"
                                data-testid={`activate-member-${member.email}`}
                                onClick={() => handleStatusChange(member.id, 'active')}
                              >
                                Reactivate
                              </button>
                            )}
                            {!isSelf && member.roleKey !== 'tenant_owner' ? (
                              <button
                                type="button"
                                className="qrew-btn-danger-soft inline-flex items-center gap-1"
                                data-testid={`delete-member-${member.email}`}
                                onClick={() => handleDeletePermanently(member.id, member.email)}
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                                <span>Delete permanently</span>
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Invitations Table */}
        <div className="border-t border-[var(--border-subtle)] px-5 py-4">
          <h3 className="mb-3 text-sm font-semibold text-[var(--text-primary)]">
            Invitations ({invitations.length})
          </h3>
          {invitations.length === 0 ? (
            <p className="text-[13px] text-[var(--text-muted)]">No invitations sent yet.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-[var(--border-default)]">
              <table
                className="w-full border-collapse text-left text-[13px]"
                data-testid="invitations-table"
              >
                <thead>
                  <tr className="qrew-table-th">
                    <th className="px-4 py-2.5">Email</th>
                    <th className="px-4 py-2.5">Role</th>
                    <th className="px-4 py-2.5">Office</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {invitations.map((inv) => (
                    <tr
                      key={inv.id}
                      data-testid={`invitation-row-${inv.email}`}
                      className="qrew-table-row"
                    >
                      <td className="px-4 py-3 font-medium text-[var(--text-primary)]">
                        {inv.email}
                      </td>
                      <td className="px-4 py-3 text-[var(--text-primary)]">{inv.roleName}</td>
                      <td className="px-4 py-3 text-[var(--text-muted)]">
                        {inv.officeName ?? '—'}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge value={inv.status} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        {inv.status === 'pending' ? (
                          <button
                            type="button"
                            className="qrew-btn-danger-soft"
                            data-testid={`revoke-invite-${inv.email}`}
                            onClick={() => handleRevokeInvitation(inv.id)}
                          >
                            Revoke
                          </button>
                        ) : (
                          <span className="text-[var(--text-muted)]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <CustomRolesMemberDialog
        open={managingMember !== null}
        onClose={() => setManagingMembershipId(null)}
        scopeLabel={`Tenant · ${tenant.name}`}
        targetName={managingMember?.name ?? ''}
        targetEmail={managingMember?.email ?? ''}
        primaryRoleName={managingMember?.roleName ?? ''}
        primaryRoleKey={managingMember?.roleKey ?? ''}
        attachedRoles={managingMember?.customRoles ?? []}
        availableCustomRoles={attachableCustomTenantRoles}
        canCreateRole={canCreateRoles}
        eligiblePermissions={eligibleTenantPermissions}
        onAttachRole={(roleId) =>
          managingMember ? handleAttachCustomRole(managingMember.id, roleId) : Promise.resolve(null)
        }
        onDetachRole={(roleId) =>
          managingMember ? handleDetachCustomRole(managingMember.id, roleId) : Promise.resolve(null)
        }
        onCreateAndAttachRole={(input) =>
          managingMember
            ? handleCreateAndAttachCustomRole(managingMember.id, input)
            : Promise.resolve({ ok: false })
        }
      />
    </section>
  );
}
