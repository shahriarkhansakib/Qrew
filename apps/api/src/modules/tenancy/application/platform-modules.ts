import type {
  OfficeModuleKey,
  PlatformOfficeModulesDto,
  PlatformTenantModulesDto,
  UpdatePlatformOfficeModulesRequest,
  UpdatePlatformTenantModulesRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthorizationDecision, OfficeId, TenantId } from '../../authz/index.js';
import { validateModuleTransition } from '../domain/module-dependencies.js';
import type { OfficeModuleRepositoryPort } from '../domain/office-modules.js';

export type PlatformDecision = AuthorizationDecision<{ readonly kind: 'platform' }>;

export class GetPlatformTenantModulesUseCase {
  constructor(private readonly modules: OfficeModuleRepositoryPort) {}

  async execute(input: { readonly tenantId: TenantId }): Promise<PlatformTenantModulesDto> {
    const config = await this.modules.findTenantModuleConfig(input.tenantId);
    if (!config) {
      throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant was not found');
    }
    return {
      tenantId: input.tenantId,
      allowModuleToggle: config.allowModuleToggle,
      granted: [...config.granted],
    };
  }
}

export class UpdatePlatformTenantModulesUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: PlatformDecision;
    readonly tenantId: TenantId;
    readonly changes: UpdatePlatformTenantModulesRequest;
  }): Promise<PlatformTenantModulesDto> {
    const { decision, tenantId, changes } = input;

    return this.unitOfWork.execute(async (tx) => {
      if (!(await this.modules.lockTenant(tenantId, tx))) {
        throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant was not found');
      }
      const current = await this.modules.findTenantModuleConfig(tenantId, tx);
      if (!current) {
        throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant was not found');
      }

      let finalGranted = current.granted;
      if (changes.granted !== undefined) {
        const currentSet = new Set<OfficeModuleKey>(current.granted);
        const nextSet = new Set<OfficeModuleKey>(changes.granted);
        validateModuleTransition(currentSet, nextSet);

        const added = [...nextSet].filter((k) => !currentSet.has(k)).sort();
        const removed = [...currentSet].filter((k) => !nextSet.has(k)).sort();

        if (added.length > 0) {
          await this.modules.grantTenantModules(tenantId, added, decision.actorUserId, tx);
          for (const moduleKey of added) {
            await this.auditLog.record(
              {
                actorUserId: decision.actorUserId,
                tenantId,
                scopeType: 'platform',
                action: 'tenant.module.granted',
                targetType: 'tenant_module_grant',
                targetId: moduleKey,
              },
              tx,
            );
          }
        }

        if (removed.length > 0) {
          const cascadedOfficeGrants = await this.modules.listOfficeGrantsForModules(
            tenantId,
            removed,
            tx,
          );
          await this.modules.revokeTenantModules(tenantId, removed, tx);
          for (const moduleKey of removed) {
            await this.auditLog.record(
              {
                actorUserId: decision.actorUserId,
                tenantId,
                scopeType: 'platform',
                action: 'tenant.module.revoked',
                targetType: 'tenant_module_grant',
                targetId: moduleKey,
              },
              tx,
            );
          }
          for (const grant of cascadedOfficeGrants) {
            await this.auditLog.record(
              {
                actorUserId: decision.actorUserId,
                tenantId,
                officeId: grant.officeId,
                scopeType: 'platform',
                action: 'office.module.revoked',
                targetType: 'office_module_grant',
                targetId: grant.moduleKey,
                metadata: { cascade: true },
              },
              tx,
            );
          }
        }

        finalGranted = [...nextSet].sort();
      }

      let finalAllowModuleToggle = current.allowModuleToggle;
      if (
        changes.allowModuleToggle !== undefined &&
        changes.allowModuleToggle !== current.allowModuleToggle
      ) {
        await this.modules.updateTenantAllowModuleToggle(tenantId, changes.allowModuleToggle, tx);
        await this.auditLog.record(
          {
            actorUserId: decision.actorUserId,
            tenantId,
            scopeType: 'platform',
            action: 'tenant.module_toggle.updated',
            targetType: 'tenant',
            targetId: tenantId,
            metadata: { allowModuleToggle: changes.allowModuleToggle },
          },
          tx,
        );
        finalAllowModuleToggle = changes.allowModuleToggle;
      }

      return {
        tenantId,
        allowModuleToggle: finalAllowModuleToggle,
        granted: [...finalGranted],
      };
    });
  }
}

export class GetPlatformOfficeModulesUseCase {
  constructor(private readonly modules: OfficeModuleRepositoryPort) {}

  async execute(input: {
    readonly tenantId: TenantId;
    readonly officeId: OfficeId;
  }): Promise<PlatformOfficeModulesDto> {
    const config = await this.modules.findOfficeModuleConfig(input);
    if (!config) {
      throw new NotFoundError('OFFICE_NOT_FOUND', 'Office was not found');
    }
    return {
      tenantId: input.tenantId,
      officeId: input.officeId,
      tenantGranted: [...config.tenantGranted],
      granted: [...config.granted],
      enabled: [...config.enabled],
    };
  }
}

export class UpdatePlatformOfficeModulesUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: PlatformDecision;
    readonly tenantId: TenantId;
    readonly officeId: OfficeId;
    readonly changes: UpdatePlatformOfficeModulesRequest;
  }): Promise<PlatformOfficeModulesDto> {
    const { decision, tenantId, officeId, changes } = input;
    const office = { tenantId, officeId };

    return this.unitOfWork.execute(async (tx) => {
      if (!(await this.modules.lockTenant(tenantId, tx))) {
        throw new NotFoundError('OFFICE_NOT_FOUND', 'Office was not found');
      }
      const current = await this.modules.findOfficeModuleConfig(office, tx);
      if (!current) {
        throw new NotFoundError('OFFICE_NOT_FOUND', 'Office was not found');
      }

      const tenantGrantSet = new Set<OfficeModuleKey>(current.tenantGranted);
      const currentGrantedSet = new Set<OfficeModuleKey>(current.granted);
      const nextGrantedSet = new Set<OfficeModuleKey>(changes.granted);

      const ungrantedToTenant = [...nextGrantedSet].filter((k) => !tenantGrantSet.has(k)).sort();
      if (ungrantedToTenant.length > 0) {
        throw new ConflictError(
          'MODULE_NOT_GRANTED_TO_TENANT',
          `Modules must be granted to the tenant before granting to an office: ${ungrantedToTenant.join(', ')}`,
        );
      }

      const currentEnabledSet = new Set<OfficeModuleKey>(current.enabled);
      const nextEnabledSet =
        changes.enabled !== undefined
          ? new Set<OfficeModuleKey>(changes.enabled)
          : new Set<OfficeModuleKey>([
              ...[...currentEnabledSet].filter((k) => nextGrantedSet.has(k)),
              ...[...nextGrantedSet].filter((k) => !currentGrantedSet.has(k)),
            ]);

      const notGrantedToOffice = [...nextEnabledSet].filter((k) => !nextGrantedSet.has(k)).sort();
      if (notGrantedToOffice.length > 0) {
        throw new ConflictError(
          'MODULE_NOT_GRANTED_TO_OFFICE',
          `Modules must be granted to the office before enabling: ${notGrantedToOffice.join(', ')}`,
        );
      }

      validateModuleTransition(currentGrantedSet, nextGrantedSet);
      validateModuleTransition(currentEnabledSet, nextEnabledSet);

      const addedGrants = [...nextGrantedSet].filter((k) => !currentGrantedSet.has(k)).sort();
      const removedGrants = [...currentGrantedSet].filter((k) => !nextGrantedSet.has(k)).sort();
      const addedEnabled = [...nextEnabledSet].filter((k) => !currentEnabledSet.has(k)).sort();
      const removedEnabled = [...currentEnabledSet]
        .filter((k) => nextGrantedSet.has(k) && !nextEnabledSet.has(k))
        .sort();

      if (addedGrants.length > 0) {
        await this.modules.grantOfficeModules(office, addedGrants, decision.actorUserId, tx);
        for (const moduleKey of addedGrants) {
          await this.auditLog.record(
            {
              actorUserId: decision.actorUserId,
              tenantId,
              officeId,
              scopeType: 'platform',
              action: 'office.module.granted',
              targetType: 'office_module_grant',
              targetId: moduleKey,
            },
            tx,
          );
        }
      }

      if (removedGrants.length > 0) {
        await this.modules.revokeOfficeModules(office, removedGrants, tx);
        for (const moduleKey of removedGrants) {
          await this.auditLog.record(
            {
              actorUserId: decision.actorUserId,
              tenantId,
              officeId,
              scopeType: 'platform',
              action: 'office.module.revoked',
              targetType: 'office_module_grant',
              targetId: moduleKey,
            },
            tx,
          );
        }
      }

      if (addedEnabled.length > 0) {
        await this.modules.enableOfficeModules(office, addedEnabled, decision.actorUserId, tx);
        for (const moduleKey of addedEnabled) {
          await this.auditLog.record(
            {
              actorUserId: decision.actorUserId,
              tenantId,
              officeId,
              scopeType: 'platform',
              action: 'office.module.enabled',
              targetType: 'office_module',
              targetId: moduleKey,
            },
            tx,
          );
        }
      }

      if (removedEnabled.length > 0) {
        await this.modules.disableOfficeModules(office, removedEnabled, tx);
        for (const moduleKey of removedEnabled) {
          await this.auditLog.record(
            {
              actorUserId: decision.actorUserId,
              tenantId,
              officeId,
              scopeType: 'platform',
              action: 'office.module.disabled',
              targetType: 'office_module',
              targetId: moduleKey,
            },
            tx,
          );
        }
      }

      return {
        tenantId,
        officeId,
        tenantGranted: [...current.tenantGranted],
        granted: [...nextGrantedSet].sort(),
        enabled: [...nextEnabledSet].sort(),
      };
    });
  }
}
