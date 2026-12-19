import type { OfficeModuleKey } from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ForbiddenError } from '../../../shared/errors.js';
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

export class ListOfficeModulesUseCase {
  constructor(private readonly modules: OfficeModuleRepositoryPort) {}

  async execute(input: {
    readonly decision: OfficeDecision;
  }): Promise<readonly OfficeModuleRecord[]> {
    return this.modules.listModules(input.decision.scope);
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
      if (!(await this.modules.isTenantModuleToggleAllowed(tenantId, tx))) {
        throw new ForbiddenError(
          'MODULE_TOGGLE_DISABLED',
          'Module toggling is disabled for this tenant',
        );
      }
      if (!(await this.modules.hasOfficeModuleGrant(decision.scope, moduleKey, tx))) {
        throw new ForbiddenError('MODULE_NOT_GRANTED', 'This module is not granted to the office');
      }

      const currentRecords = await this.modules.listModules(decision.scope, tx);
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
      if (!(await this.modules.isTenantModuleToggleAllowed(decision.scope.tenantId, tx))) {
        throw new ForbiddenError(
          'MODULE_TOGGLE_DISABLED',
          'Module toggling is disabled for this tenant',
        );
      }

      const currentRecords = await this.modules.listModules(decision.scope, tx);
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
