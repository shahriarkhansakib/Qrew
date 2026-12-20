import type { AuditLogPort } from '../../../shared/audit.js';
import { ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import {
  type AuthorizationDecision,
  OFFICE_CONFIG_MODULE_KEY,
  type OfficeId,
  type TenantId,
} from '../../authz/index.js';
import type { OfficeModuleRepositoryPort } from '../domain/office-modules.js';

export type OfficeConfigDecision = AuthorizationDecision<{
  readonly kind: 'office';
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}>;

export interface OfficeConfigSettingsView {
  readonly officeAdminRoleManagement: boolean;
}

export class GetOfficeConfigSettingsUseCase {
  constructor(private readonly modules: OfficeModuleRepositoryPort) {}

  async execute(input: {
    readonly decision: OfficeConfigDecision;
  }): Promise<OfficeConfigSettingsView> {
    const { scope } = input.decision;
    if (!(await this.modules.isModuleEnabled(scope, OFFICE_CONFIG_MODULE_KEY))) {
      throw new ForbiddenError(
        'MODULE_DISABLED',
        'The office_config module is not enabled for this office',
      );
    }
    const officeAdminRoleManagement = await this.modules.findOfficeAdminRoleManagement(scope);
    if (officeAdminRoleManagement === null) {
      throw new NotFoundError('OFFICE_NOT_FOUND', 'Office not found');
    }
    return { officeAdminRoleManagement };
  }
}

export class UpdateOfficeConfigSettingsUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: OfficeConfigDecision;
    readonly officeAdminRoleManagement: boolean;
  }): Promise<OfficeConfigSettingsView> {
    const { decision, officeAdminRoleManagement } = input;
    const { scope } = decision;

    return this.unitOfWork.execute(async (tx) => {
      const enabledModules = await this.modules.listModules(scope, tx);
      if (!enabledModules.some((row) => row.moduleKey === OFFICE_CONFIG_MODULE_KEY)) {
        throw new ForbiddenError(
          'MODULE_DISABLED',
          'The office_config module is not enabled for this office',
        );
      }

      const current = await this.modules.findOfficeAdminRoleManagement(scope, tx);
      if (current === null) {
        throw new NotFoundError('OFFICE_NOT_FOUND', 'Office not found');
      }

      if (current !== officeAdminRoleManagement) {
        await this.modules.updateOfficeAdminRoleManagement(scope, officeAdminRoleManagement, tx);
        await this.auditLog.record(
          {
            actorUserId: decision.actorUserId,
            tenantId: scope.tenantId,
            officeId: scope.officeId,
            scopeType: 'office',
            action: 'office.config.role_management.updated',
            targetType: 'office',
            targetId: scope.officeId,
            metadata: {
              officeAdminRoleManagement,
              actorMembershipId: decision.actorMembershipId,
            },
          },
          tx,
        );
      }

      return { officeAdminRoleManagement };
    });
  }
}
