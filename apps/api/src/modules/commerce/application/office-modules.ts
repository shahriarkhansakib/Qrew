import { ACTIVE_OFFICE_MODULE_KEYS, type OfficeModuleKey } from '@qrew/contracts';
import { NotFoundError } from '../../../shared/errors.js';
import type { AuthorizationDecision, OfficeId, TenantId } from '../../authz/index.js';
import type { OfficeModuleRepositoryPort } from '../../tenancy/index.js';

export type OfficeDecision = AuthorizationDecision<{
  readonly kind: 'office';
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}>;

export interface OfficeModuleState {
  readonly moduleKey: OfficeModuleKey;
  readonly granted: boolean;
  readonly enabled: boolean;
  readonly enabledAt: Date | null;
  readonly enabledBy: string | null;
}

export interface OfficeModulesView {
  readonly modules: readonly OfficeModuleState[];
}

export class ListOfficeModulesUseCase {
  constructor(private readonly modules: OfficeModuleRepositoryPort) {}

  /** Every active module key with its grant and enabled state for the guarded office. */
  async execute(input: { readonly decision: OfficeDecision }): Promise<OfficeModulesView> {
    const scope = input.decision.scope;
    const [config, enabledRecords] = await Promise.all([
      this.modules.findOfficeModuleConfig(scope),
      this.modules.listModules(scope),
    ]);
    // The route guard already resolved the office; a missing one must not read as "nothing granted".
    if (!config) {
      throw new NotFoundError('OFFICE_NOT_FOUND', 'Office not found');
    }
    const granted = new Set(config.granted);
    const enabledByKey = new Map(enabledRecords.map((record) => [record.moduleKey, record]));

    return {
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
