import type { OfficeModuleKey } from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthorizationDecision, OfficeId, TenantId } from '../../authz/index.js';
import type { OfficeModuleRecord, OfficeModuleRepositoryPort } from '../../tenancy/index.js';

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
    const { tenantId, officeId } = decision.scope;

    return this.unitOfWork.execute(async (tx) => {
      const { record, created } = await this.modules.enableModule(
        { tenantId, officeId, moduleKey, enabledBy: decision.actorMembershipId },
        tx,
      );
      if (created) {
        await recordModuleAudit(this.auditLog, decision, 'enabled', moduleKey, tx);
      }
      return record;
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
      if (await this.modules.disableModule(decision.scope, moduleKey, tx)) {
        await recordModuleAudit(this.auditLog, decision, 'disabled', moduleKey, tx);
      }
    });
  }
}
