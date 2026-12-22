import type { OfficeSummaryDto } from '@qrew/contracts';
import { ForbiddenError } from '../../../shared/errors.js';
import { getDayBoundsUtc } from '../../../shared/timezone.js';
import {
  type ActiveOfficeAccessRecord,
  type ActorPrincipal,
  type AuthorizationEnginePort,
  type AuthzRepositoryPort,
  type OfficeId,
  PERMISSIONS,
  type TenantId,
  type TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import type { CommerceSummaryRepositoryPort } from '../domain/commerce.js';

export class GetOfficeSummaryUseCase {
  constructor(
    private readonly summaryRepo: Pick<
      CommerceSummaryRepositoryPort,
      'getOfficeOrderSummary' | 'countLowStockVariants'
    >,
    private readonly authzRepo: Pick<AuthzRepositoryPort, 'findRolesWithPermissionsByIds'>,
    private readonly authorizationEngine: Pick<
      AuthorizationEnginePort,
      'assertCustomerPrincipal' | 'isModuleUsable'
    >,
    private readonly membershipLookup: Pick<
      TenantScopeMembershipLookupPort,
      'findActiveOfficeAccess' | 'findActiveOfficeAccessByMembership'
    >,
  ) {}

  async execute(input: {
    readonly actor: ActorPrincipal;
    readonly tenantId: TenantId;
    readonly officeId: OfficeId;
    readonly now?: Date;
  }): Promise<OfficeSummaryDto> {
    const access = await this.requireActiveOfficeAccess(
      input.actor,
      input.tenantId,
      input.officeId,
    );

    const roleIds = [
      ...(access.officeRoleId ? [access.officeRoleId] : []),
      ...(access.officeAdditionalRoleIds ?? []),
    ];
    const uniqueRoleIds = [...new Set(roleIds)];
    const rolesMap = await this.authzRepo.findRolesWithPermissionsByIds(uniqueRoleIds);
    const permissions = new Set(uniqueRoleIds.flatMap((id) => rolesMap.get(id)?.permissions ?? []));

    const canReadOffice = permissions.has(PERMISSIONS.OFFICE_PROFILE_READ);
    const officeRef = { tenantId: input.tenantId, officeId: input.officeId };
    // A count shows only with the permission and its module.
    const canReadOrders =
      permissions.has(PERMISSIONS.OFFICE_COMMERCE_ORDER_READ) &&
      (await this.authorizationEngine.isModuleUsable(officeRef, 'orders'));
    const canReadStock =
      permissions.has(PERMISSIONS.OFFICE_COMMERCE_STOCK_READ) &&
      (await this.authorizationEngine.isModuleUsable(officeRef, 'inventory'));

    if (!canReadOffice && !canReadOrders && !canReadStock) {
      throw new ForbiddenError('FORBIDDEN', 'Insufficient office permissions');
    }

    const { timeZone, start, end } = getDayBoundsUtc(input.now ?? new Date());

    const [orderSummary, lowStockVariantCount] = await Promise.all([
      canReadOrders
        ? this.summaryRepo.getOfficeOrderSummary(officeRef, { start, end })
        : Promise.resolve(undefined),
      canReadStock ? this.summaryRepo.countLowStockVariants(officeRef) : Promise.resolve(undefined),
    ]);

    return {
      timeZone,
      ...(orderSummary
        ? {
            todayOrdersByStatus: orderSummary.todayOrdersByStatus,
            pendingOrders: orderSummary.pendingOrders,
            todayOrdersBySource: orderSummary.todayOrdersBySource,
          }
        : {}),
      ...(lowStockVariantCount !== undefined ? { lowStockVariantCount } : {}),
    };
  }

  private async requireActiveOfficeAccess(
    actor: ActorPrincipal,
    tenantId: TenantId,
    officeId: OfficeId,
  ): Promise<ActiveOfficeAccessRecord> {
    let access: ActiveOfficeAccessRecord | null = null;
    if (actor.kind === 'tenant_member') {
      if (actor.member.tenantId !== tenantId) {
        throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this tenant');
      }
      access = await this.membershipLookup.findActiveOfficeAccessByMembership(
        actor.member.membershipId,
        tenantId,
        officeId,
      );
    } else {
      if (!actor.identity.emailVerified) {
        throw new ForbiddenError(
          'EMAIL_NOT_VERIFIED',
          'Verified email address is required for protected operations',
        );
      }
      await this.authorizationEngine.assertCustomerPrincipal(actor.identity);
      access = await this.membershipLookup.findActiveOfficeAccess(
        actor.identity.userId,
        tenantId,
        officeId,
      );
    }

    if (!access) {
      throw new ForbiddenError('FORBIDDEN', 'You do not have access to this office');
    }
    return access;
  }
}
