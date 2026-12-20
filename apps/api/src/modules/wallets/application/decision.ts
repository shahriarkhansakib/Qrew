import type { AuthorizationDecision, OfficeId, TenantId } from '../../authz/index.js';

export type OfficeDecision = AuthorizationDecision<{
  readonly kind: 'office';
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}>;
