import type { UserId } from '../../authn/index.js';
import type { AuthorizationDecision, OfficeId, TenantId } from '../domain/policy.js';

type OfficeScope = {
  readonly kind: 'office';
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
};

/**
 * A platform admin managing one office's roles (ADR-0011 section 5). The route authorizes at
 * platform scope; the admin holds no office role, so no delegation limit applies to them.
 */
export interface PlatformRoleActor {
  readonly scopeType: 'platform';
  readonly actorKind: 'universal_user';
  readonly actorUserId: UserId;
  readonly actorMembershipId: null;
  readonly actorEmail: string;
  readonly actorName: string;
  readonly scope: OfficeScope;
}

export type RoleActor =
  | AuthorizationDecision<{ readonly kind: 'tenant'; readonly tenantId: TenantId } | OfficeScope>
  | PlatformRoleActor;

export function isPlatformRoleActor(actor: RoleActor): actor is PlatformRoleActor {
  return 'scopeType' in actor;
}
