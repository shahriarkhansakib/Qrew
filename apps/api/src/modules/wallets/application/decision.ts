import type { AuthorizationDecision, OfficeId, TenantId } from '../../authz/index.js';

export type OfficeDecision = AuthorizationDecision<{
  readonly kind: 'office';
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}>;

export type ExpenseCategoryActor =
  | OfficeDecision
  | {
      readonly scopeType: 'platform';
      readonly actorUserId: string;
      readonly actorMembershipId: null;
      readonly scope: { readonly tenantId: TenantId; readonly officeId: OfficeId };
    };
