'use client';

import type { AttachedRoleDto, PermissionCatalogItemDto, RoleDto } from '@qrew/contracts';
import { Plus, Search, Shield, Sparkles, X } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { AlertBanner } from '@/components/ui/toast-banner';
import { toSlugSuggestion } from '@/lib/ui-utils';

export interface CustomRolesMemberDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly scopeLabel: string;
  readonly targetName: string;
  readonly targetEmail: string;
  readonly primaryRoleName: string;
  readonly primaryRoleKey: string;
  readonly attachedRoles: readonly AttachedRoleDto[];
  readonly availableCustomRoles: readonly RoleDto[];
  readonly canCreateRole: boolean;
  readonly eligiblePermissions: readonly PermissionCatalogItemDto[];
  readonly onAttachRole: (roleId: string) => Promise<string | null>;
  readonly onDetachRole: (roleId: string) => Promise<string | null>;
  readonly onCreateAndAttachRole: (input: {
    readonly name: string;
    readonly key: string;
    readonly permissions: readonly string[];
  }) => Promise<{ readonly ok: boolean; readonly errorMessage?: string }>;
}

export function CustomRolesMemberDialog({
  open,
  onClose,
  scopeLabel,
  targetName,
  targetEmail,
  primaryRoleName,
  primaryRoleKey,
  attachedRoles,
  availableCustomRoles,
  canCreateRole,
  eligiblePermissions,
  onAttachRole,
  onDetachRole,
  onCreateAndAttachRole,
}: CustomRolesMemberDialogProps) {
  const attachedIds = new Set(attachedRoles.map((r) => r.id));
  const attachableRoles = availableCustomRoles.filter((r) => !attachedIds.has(r.id));

  const [selectedRoleId, setSelectedRoleId] = useState('');
  const [roleName, setRoleName] = useState('');
  const [roleKey, setRoleKey] = useState('');
  const [roleKeyTouched, setRoleKeyTouched] = useState(false);
  const [permFilter, setPermFilter] = useState('');
  const [selectedPermissions, setSelectedPermissions] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const effectiveSelectedRoleId = attachableRoles.some((r) => r.id === selectedRoleId)
    ? selectedRoleId
    : (attachableRoles[0]?.id ?? '');

  useEffect(() => {
    if (!open) return;
    setErrorMessage(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const filteredPermissions = eligiblePermissions.filter((perm) => {
    const q = permFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      perm.key.toLowerCase().includes(q) ||
      perm.moduleKey.toLowerCase().includes(q) ||
      perm.description.toLowerCase().includes(q)
    );
  });

  async function handleAttachSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!effectiveSelectedRoleId) return;
    setBusy(true);
    setErrorMessage(null);
    const err = await onAttachRole(effectiveSelectedRoleId);
    if (err) {
      setErrorMessage(err);
    }
    setBusy(false);
  }

  async function handleDetachClick(roleId: string) {
    setBusy(true);
    setErrorMessage(null);
    const err = await onDetachRole(roleId);
    if (err) {
      setErrorMessage(err);
    }
    setBusy(false);
  }

  async function handleCreateSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setErrorMessage(null);
    const res = await onCreateAndAttachRole({
      name: roleName.trim(),
      key: roleKey.trim().toLowerCase(),
      permissions: selectedPermissions,
    });
    if (!res.ok) {
      setErrorMessage(res.errorMessage ?? 'Unable to create and assign custom role');
    } else {
      setRoleName('');
      setRoleKey('');
      setRoleKeyTouched(false);
      setPermFilter('');
      setSelectedPermissions([]);
    }
    setBusy(false);
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="custom-roles-dialog-title"
      data-testid="custom-roles-member-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
    >
      <div className="qrew-card-surface flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-[var(--accent-subtle)] text-[var(--text-link)]">
              <Shield className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <div className="text-[11px] font-semibold tracking-wider text-[var(--text-link)] uppercase">
                {scopeLabel}
              </div>
              <h2
                id="custom-roles-dialog-title"
                className="text-[15px] font-bold text-[var(--text-primary)]"
              >
                Custom Roles · {targetName}
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                {targetEmail} · Base role:{' '}
                <strong className="text-[var(--text-primary)]">{primaryRoleName}</strong> (
                <code className="font-mono">{primaryRoleKey}</code>)
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close custom roles dialog"
            data-testid="close-custom-roles-dialog-btn"
            onClick={onClose}
            className="rounded-md p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto p-5">
          {errorMessage ? (
            <AlertBanner
              tone="error"
              testId="custom-roles-dialog-error"
              message={errorMessage}
              onDismiss={() => setErrorMessage(null)}
            />
          ) : null}

          {/* Attached Custom Roles */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold tracking-wide text-[var(--text-muted)] uppercase">
              Attached Custom Roles ({attachedRoles.length})
            </h3>
            {attachedRoles.length === 0 ? (
              <div className="rounded-md border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-muted)]">
                No extra custom roles attached yet. Attach an existing custom role below or create a
                new one.
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {attachedRoles.map((role) => (
                  <span
                    key={role.id}
                    data-testid={`dialog-attached-role-${role.key}`}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--accent-border)] bg-[var(--accent-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)]"
                  >
                    <span>{role.name}</span>
                    <code className="font-mono text-[10.5px] text-[var(--text-muted)]">
                      {role.key}
                    </code>
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Remove custom role ${role.name}`}
                      data-testid={`dialog-detach-role-${role.key}`}
                      onClick={() => void handleDetachClick(role.id)}
                      className="rounded p-0.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Attach Existing Custom Role */}
          <div className="qrew-nested-surface space-y-3 p-4">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Attach existing custom role
            </h3>
            {attachableRoles.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">
                {availableCustomRoles.length === 0
                  ? 'No custom roles have been created for this scope yet.'
                  : 'All eligible custom roles for this scope are already attached.'}
              </p>
            ) : (
              <form onSubmit={handleAttachSubmit} className="flex flex-wrap items-end gap-3">
                <div className="min-w-[220px] flex-1 space-y-1">
                  <label htmlFor="dialog-attach-role-select" className="qrew-label">
                    Custom role
                  </label>
                  <select
                    id="dialog-attach-role-select"
                    data-testid="dialog-select-existing-custom-role"
                    value={effectiveSelectedRoleId}
                    onChange={(e) => setSelectedRoleId(e.target.value)}
                    className="qrew-select"
                  >
                    {attachableRoles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.key})
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={busy || !effectiveSelectedRoleId}
                  data-testid="dialog-attach-existing-role-btn"
                  className="qrew-btn-primary"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Add role</span>
                </button>
              </form>
            )}
          </div>

          {/* Inline Create & Attach Custom Role */}
          {canCreateRole ? (
            <div className="qrew-nested-surface space-y-3 p-4">
              <div className="flex items-center gap-1.5">
                <Sparkles className="h-4 w-4 text-[var(--text-link)]" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  Create &amp; add new custom role
                </h3>
              </div>

              <form onSubmit={handleCreateSubmit} className="space-y-3.5">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="dialog-create-role-name" className="qrew-label">
                      Role name
                    </label>
                    <input
                      id="dialog-create-role-name"
                      data-testid="dialog-create-role-name"
                      type="text"
                      required
                      minLength={2}
                      maxLength={100}
                      value={roleName}
                      onChange={(e) => {
                        const next = e.target.value;
                        setRoleName(next);
                        if (!roleKeyTouched) {
                          setRoleKey(toSlugSuggestion(next));
                        }
                      }}
                      placeholder="Finance Approver"
                      className="qrew-input"
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="dialog-create-role-key" className="qrew-label">
                      Role key
                    </label>
                    <input
                      id="dialog-create-role-key"
                      data-testid="dialog-create-role-key"
                      type="text"
                      required
                      minLength={2}
                      maxLength={63}
                      value={roleKey}
                      onChange={(e) => {
                        setRoleKeyTouched(true);
                        setRoleKey(e.target.value);
                      }}
                      placeholder="finance-approver"
                      className="qrew-input font-mono text-xs"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="dialog-perm-filter" className="qrew-label">
                    Permissions ({selectedPermissions.length} selected)
                  </label>
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                      aria-hidden="true"
                    />
                    <input
                      id="dialog-perm-filter"
                      data-testid="dialog-create-role-perm-filter"
                      type="text"
                      value={permFilter}
                      onChange={(e) => setPermFilter(e.target.value)}
                      placeholder="Filter permissions (e.g. office.read, audit)..."
                      className="qrew-input pl-8 text-xs"
                    />
                  </div>

                  <div className="max-h-44 space-y-1 overflow-y-auto rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
                    {filteredPermissions.length === 0 ? (
                      <p className="p-2 text-xs text-[var(--text-muted)]">
                        No matching permissions.
                      </p>
                    ) : (
                      filteredPermissions.map((perm) => {
                        const checked = selectedPermissions.includes(perm.key);
                        return (
                          <label
                            key={perm.key}
                            className="flex cursor-pointer items-start gap-2 rounded px-2 py-1 text-xs transition-colors hover:bg-[var(--bg-subtle)]"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              data-testid={`dialog-perm-checkbox-${perm.key}`}
                              onChange={() => {
                                setSelectedPermissions((prev) =>
                                  prev.includes(perm.key)
                                    ? prev.filter((item) => item !== perm.key)
                                    : [...prev, perm.key],
                                );
                              }}
                              className="mt-0.5"
                            />
                            <div className="min-w-0">
                              <div className="font-mono font-medium text-[var(--text-primary)]">
                                {perm.key}
                              </div>
                              <div className="text-[11px] text-[var(--text-muted)]">
                                {perm.description}
                              </div>
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="submit"
                    disabled={busy}
                    data-testid="dialog-create-and-attach-btn"
                    className="qrew-btn-primary"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>{busy ? 'Saving...' : 'Create & add to member'}</span>
                  </button>
                </div>
              </form>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
