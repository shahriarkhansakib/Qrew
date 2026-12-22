import { createHash } from 'node:crypto';
import { ForbiddenError, UnauthorizedError } from '../../../shared/errors.js';
import type { SessionResolverPort } from '../../authn/index.js';
import type {
  ActorPrincipal,
  ActorSessionResolverPort,
  AuthzRepositoryPort,
  TenantId,
} from '../../authz/index.js';
import type { TenancyRepositoryPort, TenantMemberSessionWithContext } from '../domain/tenancy.js';

export const MEMBER_SESSION_COOKIE_NAME = 'qrew_member_session';
export const MEMBER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function hashMemberToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

export function extractCookieValue(headers: Headers, cookieName: string): string | null {
  const cookieHeader = headers.get('cookie');
  if (!cookieHeader) {
    return null;
  }

  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const name = pair.slice(0, idx).trim();
    if (name !== cookieName) continue;
    const rawValue = pair.slice(idx + 1).trim();
    if (!rawValue) return null;
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return null;
}

export function buildMemberSessionCookie(input: {
  readonly rawToken: string;
  readonly expiresAt: Date;
  readonly secure: boolean;
}): string {
  const maxAgeSeconds = Math.max(0, Math.floor((input.expiresAt.getTime() - Date.now()) / 1000));
  const parts = [
    `${MEMBER_SESSION_COOKIE_NAME}=${encodeURIComponent(input.rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (input.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearMemberSessionCookie(secure: boolean): string {
  const parts = [
    `${MEMBER_SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export class CompositeActorSessionResolver implements ActorSessionResolverPort {
  constructor(
    private readonly universalSessionResolver: SessionResolverPort,
    private readonly tenancyRepo: TenancyRepositoryPort,
    private readonly authzRepo: AuthzRepositoryPort,
  ) {}

  /** The member actor for a session, refused while its linked account is a platform admin. */
  private async toMemberActor(session: TenantMemberSessionWithContext): Promise<ActorPrincipal> {
    if (session.userId && (await this.authzRepo.findActivePlatformAssignment(session.userId))) {
      throw new ForbiddenError(
        'PLATFORM_ADMIN_CUSTOMER_ACCESS_DENIED',
        'Platform administrators cannot access customer tenant workspaces',
      );
    }
    return {
      kind: 'tenant_member',
      member: {
        membershipId: session.membershipId,
        tenantId: session.tenantId,
        userId: session.userId,
        email: session.email,
        name: session.name,
      },
    };
  }

  async resolveActorForTenant(
    headers: Headers,
    tenantId: TenantId,
  ): Promise<ActorPrincipal | null> {
    const rawMemberToken = extractCookieValue(headers, MEMBER_SESSION_COOKIE_NAME);
    if (rawMemberToken) {
      const session = await this.tenancyRepo.findMemberSessionByTokenHash(
        hashMemberToken(rawMemberToken),
      );
      if (session && session.expiresAt.getTime() > Date.now()) {
        if (session.tenantId === tenantId) {
          return this.toMemberActor(session);
        }

        const universal = await this.universalSessionResolver.resolveIdentity(headers);
        if (universal) {
          return { kind: 'universal_user', identity: universal };
        }

        return this.toMemberActor(session);
      }
    }

    const identity = await this.universalSessionResolver.resolveIdentity(headers);
    return identity ? { kind: 'universal_user', identity } : null;
  }

  async requireActorForTenant(headers: Headers, tenantId: TenantId): Promise<ActorPrincipal> {
    const actor = await this.resolveActorForTenant(headers, tenantId);
    if (!actor) {
      throw new UnauthorizedError('UNAUTHORIZED', 'Authentication is required');
    }
    return actor;
  }

  async resolveAnyActor(headers: Headers): Promise<ActorPrincipal | null> {
    const rawMemberToken = extractCookieValue(headers, MEMBER_SESSION_COOKIE_NAME);
    if (rawMemberToken) {
      const session = await this.tenancyRepo.findMemberSessionByTokenHash(
        hashMemberToken(rawMemberToken),
      );
      if (
        session &&
        session.expiresAt.getTime() > Date.now() &&
        session.membershipStatus === 'active' &&
        session.tenantStatus === 'active'
      ) {
        return this.toMemberActor(session);
      }
    }

    const identity = await this.universalSessionResolver.resolveIdentity(headers);
    return identity ? { kind: 'universal_user', identity } : null;
  }

  async requireAnyActor(headers: Headers): Promise<ActorPrincipal> {
    const actor = await this.resolveAnyActor(headers);
    if (!actor) {
      throw new UnauthorizedError('UNAUTHORIZED', 'Authentication is required');
    }
    return actor;
  }
}
