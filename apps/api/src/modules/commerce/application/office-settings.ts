import {
  type CommerceOfficeSettingsDto,
  CURRENCY_MINOR_UNITS,
  isCurrencyCode,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { UserId } from '../../authn/index.js';
import {
  type ActorPrincipal,
  type AuthorizationEnginePort,
  type AuthzRepositoryPort,
  type OfficeId,
  PERMISSIONS,
  type TenantId,
  type TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import type { OfficeModuleRepositoryPort } from '../../tenancy/index.js';
import type {
  OfficeCurrencyRelabelPort,
  OfficeRef,
  OfficeSettingsRepositoryPort,
} from '../domain/commerce.js';

export interface CurrencyChangeActor {
  readonly scopeType: 'platform' | 'office';
  readonly actorUserId: UserId | null;
  readonly actorMembershipId: string | null;
  readonly scope: OfficeRef;
}

function toOfficeCurrencyDto(currency: string): CommerceOfficeSettingsDto {
  const minorUnits = CURRENCY_MINOR_UNITS[currency];
  if (minorUnits === undefined) {
    throw new Error(`Unknown stored office currency: ${currency}`);
  }
  return { currency, minorUnits };
}

export function officeSettingsNotFound(): NotFoundError {
  return new NotFoundError('OFFICE_SETTINGS_NOT_FOUND', 'This office has no currency setting');
}

export class GetOfficeSettingsUseCase {
  constructor(
    private readonly officeSettings: Pick<OfficeSettingsRepositoryPort, 'findCurrency'>,
    private readonly authzRepo: Pick<AuthzRepositoryPort, 'findRolesWithPermissionsByIds'>,
    private readonly authorizationEngine: Pick<AuthorizationEnginePort, 'assertCustomerPrincipal'>,
    private readonly membershipLookup: Pick<
      TenantScopeMembershipLookupPort,
      'findActiveOfficeAccess' | 'findActiveOfficeAccessByMembership'
    >,
  ) {}

  /** Any active office member may read the office currency and its decimal count; no module check. */
  async execute(input: {
    readonly actor: ActorPrincipal;
    readonly tenantId: TenantId;
    readonly officeId: OfficeId;
  }): Promise<CommerceOfficeSettingsDto> {
    await this.requireActiveOfficeAccess(input.actor, input.tenantId, input.officeId);
    const currency = await this.officeSettings.findCurrency({
      tenantId: input.tenantId,
      officeId: input.officeId,
    });
    if (!currency) {
      throw officeSettingsNotFound();
    }
    return toOfficeCurrencyDto(currency);
  }

  private async requireActiveOfficeAccess(
    actor: ActorPrincipal,
    tenantId: TenantId,
    officeId: OfficeId,
  ): Promise<void> {
    let access = null;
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

    if (access.officeRoleId !== null) {
      return;
    }

    const tenantRoleIds = [
      ...new Set([access.tenantRoleId, ...(access.tenantAdditionalRoleIds ?? [])]),
    ];
    const rolesMap = await this.authzRepo.findRolesWithPermissionsByIds(tenantRoleIds);
    const hasInheritedOfficeAccess = tenantRoleIds.some((id) =>
      rolesMap.get(id)?.permissions.includes(PERMISSIONS.OFFICE_PROFILE_READ),
    );
    if (!hasInheritedOfficeAccess) {
      throw new ForbiddenError('FORBIDDEN', 'You do not have access to this office');
    }
  }
}

export class GetPlatformOfficeCurrencyUseCase {
  constructor(
    private readonly modules: Pick<OfficeModuleRepositoryPort, 'findOfficeModuleConfig'>,
    private readonly officeSettings: Pick<OfficeSettingsRepositoryPort, 'findCurrency'>,
  ) {}

  async execute(input: OfficeRef): Promise<CommerceOfficeSettingsDto> {
    const moduleState = await this.modules.findOfficeModuleConfig(input);
    if (!moduleState) {
      throw new NotFoundError('OFFICE_NOT_FOUND', 'Office was not found');
    }
    if (!moduleState.granted.includes('settings')) {
      throw new ForbiddenError(
        'MODULE_NOT_GRANTED',
        'The settings module is not granted to this office',
      );
    }
    const currency = await this.officeSettings.findCurrency(input);
    if (!currency) {
      throw officeSettingsNotFound();
    }
    return toOfficeCurrencyDto(currency);
  }
}

export class UpdateOfficeCurrencyUseCase {
  constructor(
    private readonly modules: Pick<OfficeModuleRepositoryPort, 'findOfficeModuleConfig'>,
    private readonly officeSettings: Pick<
      OfficeSettingsRepositoryPort,
      'lockCurrencyForUpdate' | 'updateCurrency'
    >,
    private readonly relabel: OfficeCurrencyRelabelPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  /**
   * Relabels the office's currency without converting amounts. Shared by the platform route now
   * and the client settings route in #144.
   */
  async execute(input: {
    readonly actor: CurrencyChangeActor;
    readonly currency: string;
  }): Promise<CommerceOfficeSettingsDto> {
    const { actor, currency } = input;
    if (!isCurrencyCode(currency)) {
      throw new ValidationError('Request validation failed', [
        { field: 'currency', message: 'Unknown ISO 4217 currency code' },
      ]);
    }

    return this.unitOfWork.execute(async (tx) => {
      if (actor.scopeType === 'platform') {
        const moduleState = await this.modules.findOfficeModuleConfig(actor.scope, tx);
        if (!moduleState) {
          throw new NotFoundError('OFFICE_NOT_FOUND', 'Office was not found');
        }
        if (!moduleState.granted.includes('settings')) {
          throw new ForbiddenError(
            'MODULE_NOT_GRANTED',
            'The settings module is not granted to this office',
          );
        }
      }

      const oldCurrency = await this.officeSettings.lockCurrencyForUpdate(actor.scope, tx);
      if (!oldCurrency) {
        throw officeSettingsNotFound();
      }
      if (oldCurrency === currency) {
        return toOfficeCurrencyDto(oldCurrency);
      }

      const oldDecimals = CURRENCY_MINOR_UNITS[oldCurrency];
      const newDecimals = CURRENCY_MINOR_UNITS[currency];
      if (oldDecimals !== newDecimals && (await this.relabel.hasAnyAmount(actor.scope, tx))) {
        throw new ConflictError(
          'CURRENCY_DECIMALS_LOCKED',
          `Cannot change currency from ${oldCurrency} (${oldDecimals} decimals) to ${currency} (${newDecimals} decimals) because this office already has recorded amounts; changing decimal places would alter existing values`,
        );
      }

      await this.officeSettings.updateCurrency(actor.scope, currency, tx);
      await this.relabel.relabelStoredCurrencies(actor.scope, currency, tx);

      await this.auditLog.record(
        {
          actorUserId: actor.actorUserId,
          tenantId: actor.scope.tenantId,
          officeId: actor.scope.officeId,
          scopeType: actor.scopeType,
          action: 'office.currency.updated',
          targetType: 'office_settings',
          targetId: actor.scope.officeId,
          metadata: {
            oldCurrency,
            newCurrency: currency,
            ...(actor.actorMembershipId ? { actorMembershipId: actor.actorMembershipId } : {}),
          },
        },
        tx,
      );

      return toOfficeCurrencyDto(currency);
    });
  }
}
