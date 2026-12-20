import { ACTIVE_OFFICE_MODULE_KEYS, type OfficeModuleKey } from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthorizationDecision, OfficeId, TenantId } from '../../authz/index.js';
import {
  type OfficeModuleRecord,
  type OfficeModuleRepositoryPort,
  validateModuleTransition,
} from '../../tenancy/index.js';

export type OfficeDecision = AuthorizationDecision<{
  readonly kind: 'office';
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}>;

function recordModuleAudit(
  auditLog: AuditLogPort,
  decision: OfficeDecision,
  action: 'enabled' | 'disabled',
  moduleKey: OfficeModuleKey,
  tx: TransactionContext,
): Promise<void> {
  return auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId: decision.scope.tenantId,
      officeId: decision.scope.officeId,
      scopeType: 'office',
      action: `office.module.${action}`,
      targetType: 'office_module',
      targetId: moduleKey,
      metadata: { actorMembershipId: decision.actorMembershipId },
    },
    tx,
  );
}

export interface OfficeModuleState {
  readonly moduleKey: OfficeModuleKey;
  readonly granted: boolean;
  readonly enabled: boolean;
  readonly enabledAt: Date | null;
  readonly enabledBy: string | null;
}

export interface OfficeModulesView {
  readonly allowModuleToggle: boolean;
  readonly officeAdminRoleManagement: boolean;
  readonly modules: readonly OfficeModuleState[];
}

export class ListOfficeModulesUseCase {
  constructor(private readonly modules: OfficeModuleRepositoryPort) {}

  /** Every active module key with its grant and enabled state for the guarded office. */
  async execute(input: { readonly decision: OfficeDecision }): Promise<OfficeModulesView> {
    const scope = input.decision.scope;
    const [allowModuleToggle, officeAdminRoleManagement, config, enabledRecords] =
      await Promise.all([
        this.modules.isTenantModuleToggleAllowed(scope.tenantId),
        this.modules.findOfficeAdminRoleManagement(scope),
        this.modules.findOfficeModuleConfig(scope),
        this.modules.listModules(scope),
      ]);
    // The route guard already resolved the office; a missing one must not read as "nothing granted".
    if (!config || officeAdminRoleManagement === null) {
      throw new NotFoundError('OFFICE_NOT_FOUND', 'Office not found');
    }
    const granted = new Set(config.granted);
    const enabledByKey = new Map(enabledRecords.map((record) => [record.moduleKey, record]));

    return {
      allowModuleToggle,
      officeAdminRoleManagement,
      modules: ACTIVE_OFFICE_MODULE_KEYS.map((moduleKey) => {
        const record = enabledByKey.get(moduleKey);
        return {
          moduleKey,
          granted: granted.has(moduleKey),
          enabled: record !== undefined,
          enabledAt: record?.enabledAt ?? null,
          enabledBy: record?.enabledBy ?? null,
        };
      }),
    };
  }
}

export class EnableOfficeModuleUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  /** Idempotent: enabling an enabled module changes and audits nothing. */
  async execute(input: {
    readonly decision: OfficeDecision;
    readonly moduleKey: OfficeModuleKey;
  }): Promise<OfficeModuleRecord> {
    const { decision, moduleKey } = input;
    const { tenantId } = decision.scope;

    return this.unitOfWork.execute(async (tx) => {
      const currentRecords = await this.modules.listModules(decision.scope, tx);
      if (!currentRecords.some((row) => row.moduleKey === 'office_config')) {
        throw new ForbiddenError(
          'MODULE_DISABLED',
          'The office_config module is not enabled for this office',
        );
      }
      if (!(await this.modules.isTenantModuleToggleAllowed(tenantId, tx))) {
        throw new ForbiddenError(
          'MODULE_TOGGLE_DISABLED',
          'Module toggling is disabled for this tenant',
        );
      }
      if (!(await this.modules.hasOfficeModuleGrant(decision.scope, moduleKey, tx))) {
        throw new ForbiddenError('MODULE_NOT_GRANTED', 'This module is not granted to the office');
      }

      const existing = currentRecords.find((row) => row.moduleKey === moduleKey);
      if (existing) {
        return existing;
      }

      const currentSet = new Set(currentRecords.map((row) => row.moduleKey));
      const nextSet = new Set([...currentSet, moduleKey]);
      validateModuleTransition(currentSet, nextSet);

      const inserted = await this.modules.enableOfficeModules(
        decision.scope,
        [moduleKey],
        decision.actorMembershipId,
        tx,
      );
      if (inserted.includes(moduleKey)) {
        await recordModuleAudit(this.auditLog, decision, 'enabled', moduleKey, tx);
      }

      const updated = await this.modules.listModules(decision.scope, tx);
      const created = updated.find((row) => row.moduleKey === moduleKey);
      if (!created) {
        throw new Error(`Failed to enable office module: ${moduleKey}`);
      }
      return created;
    });
  }
}

export class DisableOfficeModuleUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  /** Idempotent. The module's data is kept, only access to it is switched off. */
  async execute(input: {
    readonly decision: OfficeDecision;
    readonly moduleKey: OfficeModuleKey;
  }): Promise<void> {
    const { decision, moduleKey } = input;

    await this.unitOfWork.execute(async (tx) => {
      const currentRecords = await this.modules.listModules(decision.scope, tx);
      if (!currentRecords.some((row) => row.moduleKey === 'office_config')) {
        throw new ForbiddenError(
          'MODULE_DISABLED',
          'The office_config module is not enabled for this office',
        );
      }
      if (!(await this.modules.isTenantModuleToggleAllowed(decision.scope.tenantId, tx))) {
        throw new ForbiddenError(
          'MODULE_TOGGLE_DISABLED',
          'Module toggling is disabled for this tenant',
        );
      }

      const currentSet = new Set(currentRecords.map((row) => row.moduleKey));
      if (!currentSet.has(moduleKey)) {
        return;
      }

      const nextSet = new Set(currentSet);
      nextSet.delete(moduleKey);
      validateModuleTransition(currentSet, nextSet);

      if (await this.modules.disableModule(decision.scope, moduleKey, tx)) {
        await recordModuleAudit(this.auditLog, decision, 'disabled', moduleKey, tx);
      }
    });
  }
}
