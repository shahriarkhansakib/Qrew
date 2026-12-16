import type {
  AccessContextDto,
  AuditLogDto,
  HealthResponse,
  InvitationPreviewDto,
  OfficeWithRoleDto,
  PaginatedPlatformTenantsResponse,
  PlatformAdminListItemDto,
  PlatformStatusDto,
  PlatformTenantListItemDto,
  SessionResponseDto,
  TenantPortalAccessContextDto,
  TenantPortalSummaryDto,
  TenantWithRoleDto,
} from '@qrew/contracts';
import { cookies } from 'next/headers';

function getApiInternalUrl(): string {
  return process.env.API_INTERNAL_URL ?? 'http://localhost:8787';
}

async function getCookieHeader(): Promise<string> {
  const cookieStore = await cookies();
  return cookieStore
    .getAll()
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join('; ');
}

async function fetchInternalGet(path: string, cookieHeader: string): Promise<Response | null> {
  try {
    return await fetch(`${getApiInternalUrl()}${path}`, {
      method: 'GET',
      headers: {
        cookie: cookieHeader,
        accept: 'application/json',
        'x-qrew-rsc-prefetch': '1',
      },
      cache: 'no-store',
    });
  } catch {
    return null;
  }
}

export async function getServerSession(): Promise<SessionResponseDto | null> {
  const cookieHeader = await getCookieHeader();
  if (!cookieHeader) {
    return null;
  }

  const res = await fetchInternalGet('/api/v1/me', cookieHeader);
  if (!res?.ok) {
    return null;
  }

  return (await res.json()) as SessionResponseDto;
}

export async function getServerAccessContext(): Promise<AccessContextDto | null> {
  const cookieHeader = await getCookieHeader();
  if (!cookieHeader) {
    return null;
  }

  const res = await fetchInternalGet('/api/v1/access-context', cookieHeader);
  if (!res?.ok) {
    return null;
  }

  return (await res.json()) as AccessContextDto;
}

export async function getServerTenants(): Promise<TenantWithRoleDto[]> {
  const cookieHeader = await getCookieHeader();
  if (!cookieHeader) {
    return [];
  }

  const res = await fetchInternalGet('/api/v1/tenants', cookieHeader);
  if (!res?.ok) {
    return [];
  }

  return (await res.json()) as TenantWithRoleDto[];
}

export async function getServerMyOffices(tenantId: string): Promise<OfficeWithRoleDto[]> {
  const cookieHeader = await getCookieHeader();
  if (!cookieHeader) {
    return [];
  }

  const res = await fetchInternalGet(
    `/api/v1/tenants/${encodeURIComponent(tenantId)}/my-offices`,
    cookieHeader,
  );
  if (!res?.ok) {
    return [];
  }

  return (await res.json()) as OfficeWithRoleDto[];
}

export async function getServerOfficeDetail(
  tenantId: string,
  officeId: string,
): Promise<OfficeWithRoleDto | null> {
  const cookieHeader = await getCookieHeader();
  if (!cookieHeader) {
    return null;
  }

  const res = await fetchInternalGet(
    `/api/v1/tenants/${encodeURIComponent(tenantId)}/offices/${encodeURIComponent(officeId)}`,
    cookieHeader,
  );
  if (!res?.ok) {
    return null;
  }

  return (await res.json()) as OfficeWithRoleDto;
}

export async function getServerPlatformStatus(): Promise<PlatformStatusDto | null> {
  const cookieHeader = await getCookieHeader();
  if (!cookieHeader) {
    return null;
  }

  const res = await fetchInternalGet('/api/v1/platform/status', cookieHeader);
  if (!res?.ok) {
    return null;
  }

  return (await res.json()) as PlatformStatusDto;
}

export async function getServerPlatformAdmins(): Promise<PlatformAdminListItemDto[]> {
  const cookieHeader = await getCookieHeader();
  if (!cookieHeader) {
    return [];
  }

  const res = await fetchInternalGet('/api/v1/platform/admins', cookieHeader);
  if (!res?.ok) {
    return [];
  }

  return (await res.json()) as PlatformAdminListItemDto[];
}

export async function getServerPlatformTenants(): Promise<PlatformTenantListItemDto[]> {
  const cookieHeader = await getCookieHeader();
  if (!cookieHeader) {
    return [];
  }

  const res = await fetchInternalGet('/api/v1/platform/tenants?page=1&pageSize=100', cookieHeader);
  if (!res?.ok) {
    return [];
  }

  const data = (await res.json()) as PaginatedPlatformTenantsResponse;
  return data.items;
}

export async function getServerHealth(): Promise<HealthResponse | null> {
  const res = await fetchInternalGet('/api/health', '');
  if (!res) {
    return null;
  }
  try {
    return (await res.json()) as HealthResponse;
  } catch {
    return null;
  }
}

export async function getServerPlatformAuditLogs(): Promise<AuditLogDto[]> {
  const cookieHeader = await getCookieHeader();
  if (!cookieHeader) {
    return [];
  }

  const res = await fetchInternalGet('/api/v1/platform/audit-logs?limit=100', cookieHeader);
  if (!res?.ok) {
    return [];
  }

  return (await res.json()) as AuditLogDto[];
}

export async function getServerTenantPortalSummary(
  tenantSlug: string,
): Promise<TenantPortalSummaryDto | null> {
  const cookieHeader = await getCookieHeader();
  const res = await fetchInternalGet(`/api/v1/t/${encodeURIComponent(tenantSlug)}`, cookieHeader);
  if (!res?.ok) {
    return null;
  }

  return (await res.json()) as TenantPortalSummaryDto;
}

export async function getServerTenantPortalAccessContext(
  tenantSlug: string,
): Promise<TenantPortalAccessContextDto | null> {
  const cookieHeader = await getCookieHeader();
  if (!cookieHeader) {
    return null;
  }

  const res = await fetchInternalGet(
    `/api/v1/t/${encodeURIComponent(tenantSlug)}/access-context`,
    cookieHeader,
  );
  if (!res?.ok) {
    return null;
  }

  return (await res.json()) as TenantPortalAccessContextDto;
}

export async function getServerInvitationPreview(
  tenantSlug: string,
  token: string,
): Promise<InvitationPreviewDto | null> {
  const cookieHeader = await getCookieHeader();
  const res = await fetchInternalGet(
    `/api/v1/t/${encodeURIComponent(tenantSlug)}/invitations/preview?token=${encodeURIComponent(token)}`,
    cookieHeader,
  );
  if (!res?.ok) {
    return null;
  }

  return (await res.json()) as InvitationPreviewDto;
}
