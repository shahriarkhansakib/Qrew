interface StatusBadgeProps {
  readonly value: string | null;
  readonly testId?: string;
  readonly className?: string;
}

type BadgeStyle =
  | { kind: 'status'; container: string; dot: string }
  | { kind: 'role'; container: string };

const STATUS_BADGES: Record<string, BadgeStyle> = {
  active: {
    kind: 'status',
    container:
      'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]',
    dot: 'bg-[var(--status-success)]',
  },
  ok: {
    kind: 'status',
    container:
      'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]',
    dot: 'bg-[var(--status-success)]',
  },
  connected: {
    kind: 'status',
    container:
      'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]',
    dot: 'bg-[var(--status-success)]',
  },
  enabled: {
    kind: 'status',
    container:
      'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]',
    dot: 'bg-[var(--status-success)]',
  },
  accepted: {
    kind: 'status',
    container:
      'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]',
    dot: 'bg-[var(--status-success)]',
  },
  pending: {
    kind: 'status',
    container:
      'border-[rgba(249,115,22,0.28)] bg-[rgba(249,115,22,0.1)] text-[#ea580c] dark:border-[rgba(249,115,22,0.4)] dark:bg-[rgba(249,115,22,0.2)] dark:text-[#fb923c]',
    dot: 'bg-[#f97316] dark:bg-[#fb923c]',
  },
  degraded: {
    kind: 'status',
    container:
      'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
    dot: 'bg-[var(--status-warning)]',
  },
  suspended: {
    kind: 'status',
    container:
      'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
    dot: 'bg-[var(--status-danger)]',
  },
  revoked: {
    kind: 'status',
    container:
      'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
    dot: 'bg-[var(--status-danger)]',
  },
  disconnected: {
    kind: 'status',
    container:
      'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
    dot: 'bg-[var(--status-danger)]',
  },
  disabled: {
    kind: 'status',
    container: 'border-[var(--border-default)] bg-[var(--bg-subtle)] text-[var(--text-muted)]',
    dot: 'bg-[var(--text-muted)]',
  },
  super_admin: {
    kind: 'role',
    container:
      'border-[#bfdbfe] bg-[#eff6ff] text-[#1d4ed8] dark:border-[rgba(37,99,235,0.4)] dark:bg-[rgba(37,99,235,0.2)] dark:text-[#93c5fd]',
  },
  platform_admin: {
    kind: 'role',
    container:
      'border-[#bfdbfe] bg-[#eff6ff] text-[#1d4ed8] dark:border-[rgba(37,99,235,0.4)] dark:bg-[rgba(37,99,235,0.2)] dark:text-[#93c5fd]',
  },
  platform: {
    kind: 'role',
    container:
      'border-[#bfdbfe] bg-[#eff6ff] text-[#1d4ed8] dark:border-[rgba(37,99,235,0.4)] dark:bg-[rgba(37,99,235,0.2)] dark:text-[#93c5fd]',
  },
  tenant_owner: {
    kind: 'role',
    container:
      'border-[#ddd6fe] bg-[#f5f3ff] text-[#6d28d9] dark:border-[rgba(124,58,237,0.4)] dark:bg-[rgba(124,58,237,0.2)] dark:text-[#c4b5fd]',
  },
  tenant_admin: {
    kind: 'role',
    container:
      'border-[#ddd6fe] bg-[#f5f3ff] text-[#6d28d9] dark:border-[rgba(124,58,237,0.4)] dark:bg-[rgba(124,58,237,0.2)] dark:text-[#c4b5fd]',
  },
  tenant: {
    kind: 'role',
    container:
      'border-[#ddd6fe] bg-[#f5f3ff] text-[#6d28d9] dark:border-[rgba(124,58,237,0.4)] dark:bg-[rgba(124,58,237,0.2)] dark:text-[#c4b5fd]',
  },
  office_owner: {
    kind: 'role',
    container:
      'border-[#99f6e4] bg-[#f0fdfa] text-[#0f766e] dark:border-[rgba(13,148,136,0.4)] dark:bg-[rgba(13,148,136,0.2)] dark:text-[#5eead4]',
  },
  office_manager: {
    kind: 'role',
    container:
      'border-[#99f6e4] bg-[#f0fdfa] text-[#0f766e] dark:border-[rgba(13,148,136,0.4)] dark:bg-[rgba(13,148,136,0.2)] dark:text-[#5eead4]',
  },
  office_member: {
    kind: 'role',
    container:
      'border-[#99f6e4] bg-[#f0fdfa] text-[#0f766e] dark:border-[rgba(13,148,136,0.4)] dark:bg-[rgba(13,148,136,0.2)] dark:text-[#5eead4]',
  },
  office: {
    kind: 'role',
    container:
      'border-[#99f6e4] bg-[#f0fdfa] text-[#0f766e] dark:border-[rgba(13,148,136,0.4)] dark:bg-[rgba(13,148,136,0.2)] dark:text-[#5eead4]',
  },
  shared: {
    kind: 'role',
    container:
      'border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--status-info)]',
  },
  authn: {
    kind: 'role',
    container: 'border-[var(--border-default)] bg-[var(--bg-subtle)] text-[var(--text-primary)]',
  },
};

export function StatusBadge({ value, testId, className }: StatusBadgeProps) {
  const displayValue = value ?? 'No role';
  const style = STATUS_BADGES[displayValue.toLowerCase()];

  if (style?.kind === 'status') {
    return (
      <span
        data-testid={testId}
        className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11.5px] leading-none font-medium ${style.container}${className ? ` ${className}` : ''}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
        <span>{displayValue}</span>
      </span>
    );
  }

  const roleContainer =
    style?.container ??
    'border-[var(--border-default)] bg-[var(--bg-subtle)] text-[var(--text-primary)]';

  return (
    <span
      data-testid={testId}
      className={`inline-flex items-center rounded-[4px] border px-2 py-0.5 text-[11px] font-semibold tracking-tight ${roleContainer}${className ? ` ${className}` : ''}`}
    >
      {displayValue}
    </span>
  );
}
