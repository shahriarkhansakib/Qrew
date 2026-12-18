'use client';

import type {
  OfficeDto,
  PermissionCatalogItemDto,
  RoleDto,
  TenantWithRoleDto,
} from '@qrew/contracts';
import { KeyRound, Pencil, Plus, Search, Shield, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { StatusBadge } from '@/components/ui/status-badge';
import { readApiErrorMessage } from '@/lib/ui-utils';

interface TenantRolesPanelProps {
  readonly tenant: TenantWithRoleDto;
  readonly offices: readonly OfficeDto[];
  readonly roles: readonly RoleDto[];
  readonly permissions: readonly PermissionCatalogItemDto[];
  readonly onRefresh: () => Promise<void>;
  readonly onNotify: (type: 'error' | 'success', message: string) => void;
}

export function TenantRolesPanel({
  tenant,
  offices,
  roles,
  permissions,
  onRefresh,
  onNotify,
}: TenantRolesPanelProps) {
  const [roleKey, setRoleKey] = useState('');
  const [roleName, setRoleName] = useState('');
  const [scopeType, setScopeType] = useState<'tenant' | 'office'>('tenant');
  const [officeId, setOfficeId] = useState('');
  const [selectedPermissions, setSelectedPermissions] = useState<string[]>([]);
  const [permFilter, setPermFilter] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [roleSearch, setRoleSearch] = useState('');
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editPermissions, setEditPermissions] = useState<string[]>([]);

  const eligiblePermissions = permissions.filter((perm) => {
    if (!perm.isActive || perm.key === 'tenant.owner.transfer') return false;
    if (scopeType === 'office') {
      return perm.scopeType === 'office' || perm.scopeType === 'shared';
    }
    return perm.scopeType !== 'platform';
  });

  const filteredPermissions = eligiblePermissions.filter((perm) => {
    const q = permFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      perm.key.toLowerCase().includes(q) ||
      perm.moduleKey.toLowerCase().includes(q) ||
      perm.description.toLowerCase().includes(q)
    );
  });

  const filteredRoles = roles.filter((role) => {
    const q = roleSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      role.name.toLowerCase().includes(q) ||
      role.key.toLowerCase().includes(q) ||
      role.scopeType.toLowerCase().includes(q)
    );
  });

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

  async function handleCreateRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    try {
      const res = await fetch(`/api/v1/tenants/${tenant.id}/roles`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          key: roleKey.trim().toLowerCase(),
          name: roleName.trim(),
          scopeType,
          ...(scopeType === 'office' && officeId ? { officeId } : {}),
          permissions: selectedPermissions,
        }),
      });
      if (!res.ok) {
        onNotify('error', await readApiErrorMessage(res, 'Unable to create custom role'));
        return;
      }
      setRoleKey('');
      setRoleName('');
      setOfficeId('');
      setSelectedPermissions([]);
      onNotify('success', 'Custom role created.');
      await onRefresh();
    } catch {
      onNotify('error', 'Network error while creating custom role');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSaveEdit(roleId: string) {
    setSubmitting(true);
    try {
      const res = await fetch(`/api/v1/tenants/${tenant.id}/roles/${roleId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          name: editName.trim(),
          permissions: editPermissions,
        }),
      });
      if (!res.ok) {
        onNotify('error', await readApiErrorMessage(res, 'Unable to update custom role'));
        return;
      }
      setEditingRoleId(null);
      onNotify('success', 'Custom role updated.');
      await onRefresh();
    } catch {
      onNotify('error', 'Network error while updating custom role');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteRole(roleId: string) {
    try {
      const res = await fetch(`/api/v1/tenants/${tenant.id}/roles/${roleId}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        onNotify('error', await readApiErrorMessage(res, 'Unable to delete custom role'));
        return;
      }
      onNotify('success', 'Custom role deleted.');
      await onRefresh();
    } catch {
      onNotify('error', 'Network error while deleting custom role');
    }
  }

  const editingRole = roles.find((r) => r.id === editingRoleId) ?? null;

  return (
    <section id="roles" className="qrew-card-surface overflow-hidden" data-testid="roles-panel">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-[var(--accent-subtle)] text-[var(--text-link)]">
            <Shield className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              Roles &amp; Permission Assignment
            </h2>
            <p className="text-[12.5px] text-[var(--text-muted)]">
              Compose custom tenant-wide or office-scoped roles from the active permission catalog.
            </p>
          </div>
        </div>
        <span className="rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--text-muted)]">
          {roles.filter((r) => !r.isSystem).length} custom ·{' '}
          {roles.filter((r) => r.isSystem).length} system
        </span>
      </div>

      <div className="grid gap-5 p-5 xl:grid-cols-12">
        {/* Create Custom Role Builder */}
        <div className="qrew-nested-surface p-4 xl:col-span-5">
          <div className="mb-3 flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">Create custom role</h3>
          </div>

          <form onSubmit={handleCreateRole} className="space-y-3.5">
            <div className="grid gap-3.5 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="custom-role-name" className="qrew-label">
                  Role name
                </label>
                <input
                  id="custom-role-name"
                  type="text"
                  required
                  minLength={2}
                  value={roleName}
                  onChange={(e) => setRoleName(e.target.value)}
                  placeholder="Operations Lead"
                  className="qrew-input"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="custom-role-key" className="qrew-label">
                  Role key
                </label>
                <input
                  id="custom-role-key"
                  type="text"
                  required
                  minLength={2}
                  value={roleKey}
                  onChange={(e) => setRoleKey(e.target.value)}
                  placeholder="ops-lead"
                  className="qrew-input font-mono text-xs"
                />
              </div>
            </div>

            <div className="grid gap-3.5 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="custom-role-scope" className="qrew-label">
                  Role scope
                </label>
                <select
                  id="custom-role-scope"
                  value={scopeType}
                  onChange={(e) => {
                    const next = e.target.value as 'tenant' | 'office';
                    setScopeType(next);
                    setOfficeId('');
                    setSelectedPermissions([]);
                  }}
                  className="qrew-select"
                >
                  <option value="tenant">Tenant-wide</option>
                  <option value="office">Office-scoped</option>
                </select>
              </div>

              {scopeType === 'office' && offices.length > 0 ? (
                <div className="space-y-1">
                  <label htmlFor="custom-role-office" className="qrew-label">
                    Specific office (optional)
                  </label>
                  <select
                    id="custom-role-office"
                    value={officeId}
                    onChange={(e) => setOfficeId(e.target.value)}
                    className="qrew-select"
                  >
                    <option value="">All offices in tenant</option>
                    {offices.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="perm-filter" className="qrew-label">
                  Permissions ({selectedPermissions.length} selected)
                </label>
                {selectedPermissions.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setSelectedPermissions([])}
                    className="text-[11px] font-medium text-[var(--text-link)] hover:underline"
                  >
                    Clear selection
                  </button>
                ) : null}
              </div>

              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                  aria-hidden="true"
                />
                <input
                  id="perm-filter"
                  type="text"
                  value={permFilter}
                  onChange={(e) => setPermFilter(e.target.value)}
                  placeholder="Filter permissions (e.g. office.read)"
                  className="qrew-input pl-8 text-xs"
                />
              </div>

              <div className="max-h-52 space-y-1.5 overflow-y-auto rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                {filteredPermissions.length === 0 ? (
                  <p className="py-3 text-center text-xs text-[var(--text-muted)]">
                    No matching permissions.
                  </p>
                ) : (
                  filteredPermissions.slice(0, 60).map((perm) => (
                    <div
                      key={perm.key}
                      className="rounded-[4px] px-2 py-1.5 transition-colors hover:bg-[var(--bg-subtle)]"
                    >
                      <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
                        <input
                          type="checkbox"
                          className="qrew-permission-checkbox"
                          checked={selectedPermissions.includes(perm.key)}
                          onChange={() =>
                            togglePermission(selectedPermissions, setSelectedPermissions, perm.key)
                          }
                        />
                        <code className="font-mono font-semibold">{perm.key}</code>
                      </label>
                      <div className="mt-0.5 pl-6 text-[11px] text-[var(--text-muted)]">
                        {perm.moduleKey} · {perm.description}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <button
              type="submit"
              className="qrew-btn-primary w-full"
              data-testid="create-custom-role-btn"
              disabled={submitting}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{submitting ? 'Creating role...' : 'Create custom role'}</span>
            </button>
          </form>
        </div>

        {/* Role Directory & Editor */}
        <div className="space-y-4 xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Tenant &amp; Office Roles ({filteredRoles.length})
            </h3>
            <div className="relative min-w-[200px] flex-1 sm:w-60 sm:flex-none">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="Filter roles"
                placeholder="Filter roles..."
                value={roleSearch}
                onChange={(e) => setRoleSearch(e.target.value)}
                className="qrew-input pl-8 text-xs"
              />
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-[var(--border-default)]">
            <table
              className="w-full border-collapse text-left text-[13px]"
              data-testid="roles-table"
            >
              <thead>
                <tr className="qrew-table-th">
                  <th className="px-4 py-2.5">Role</th>
                  <th className="px-4 py-2.5">Scope</th>
                  <th className="px-4 py-2.5">Permissions</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filteredRoles.map((role) => (
                  <tr key={role.id} data-testid={`role-row-${role.key}`} className="qrew-table-row">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-[var(--text-primary)]">{role.name}</div>
                      <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                        <code className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono">
                          {role.key}
                        </code>{' '}
                        · {role.isSystem ? 'system preset' : 'custom role'}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge value={role.scopeType} />
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-xs font-semibold text-[var(--text-link)]">
                        {role.permissions.length} perms
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {role.isSystem ? (
                        <span className="text-xs text-[var(--text-muted)]">—</span>
                      ) : (
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            className="qrew-btn-compact"
                            onClick={() => {
                              setEditingRoleId(role.id);
                              setEditName(role.name);
                              setEditPermissions([...role.permissions]);
                            }}
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            className="qrew-btn-danger-soft"
                            data-testid={`delete-role-${role.key}`}
                            onClick={() => handleDeleteRole(role.id)}
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            <span>Delete</span>
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {editingRole ? (
            <div className="rounded-lg border border-[var(--text-link)] bg-[var(--accent-subtle)] p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                  Edit role: <code className="font-mono">{editingRole.key}</code>
                </h4>
                <StatusBadge value={editingRole.scopeType} />
              </div>

              <div className="mb-3 space-y-1">
                <label htmlFor="edit-role-name" className="qrew-label">
                  Role name
                </label>
                <input
                  id="edit-role-name"
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="qrew-input"
                />
              </div>

              <div className="mb-3 max-h-40 space-y-1 overflow-y-auto rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                {permissions
                  .filter(
                    (perm) =>
                      perm.isActive &&
                      perm.key !== 'tenant.owner.transfer' &&
                      (editingRole.scopeType === 'office'
                        ? perm.scopeType === 'office' || perm.scopeType === 'shared'
                        : perm.scopeType !== 'platform'),
                  )
                  .slice(0, 60)
                  .map((perm) => (
                    <label
                      key={perm.key}
                      className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                    >
                      <input
                        type="checkbox"
                        className="qrew-permission-checkbox"
                        checked={editPermissions.includes(perm.key)}
                        onChange={() =>
                          togglePermission(editPermissions, setEditPermissions, perm.key)
                        }
                      />
                      <code className="font-mono">{perm.key}</code>
                    </label>
                  ))}
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="qrew-btn-primary"
                  disabled={submitting}
                  onClick={() => handleSaveEdit(editingRole.id)}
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
  );
}
