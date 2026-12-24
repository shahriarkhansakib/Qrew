import {
  type EffectiveOfficeLabelsDto,
  type OfficeModuleConfigDto,
  type OfficeModuleKey,
  parseModuleConfig,
  resolveEffectiveOfficeLabels,
  resolveStructureTerms,
  resolveTenantLabels,
  type TenantInterfaceLabelsDto,
  type TenantLabelsDto,
  type TenantLabelsMap,
  type TenantTerms,
  type WalletsControls,
  WalletsControlsSchema,
  type WalletsModuleConfig,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import {
  type ActorPrincipal,
  type AuthorizationDecision,
  type AuthorizationEnginePort,
  OFFICE_CONFIG_MODULE_KEY,
  type OfficeId,
  type TenantId,
  type TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import type {
  ModuleConfigRepositoryPort,
  OfficeModuleConfigEntry,
  TenantLabelsRecord,
} from '../domain/module-config.js';
import type { OfficeModuleRef, OfficeModuleRepositoryPort } from '../domain/office-modules.js';
import type { PlatformDecision } from './platform-modules.js';

export type OfficeConfigDecision = AuthorizationDecision<{
  readonly kind: 'office';
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}>;

function toOfficeModuleConfigDto(
  office: OfficeModuleRef,
  moduleKey: OfficeModuleKey,
  entry: OfficeModuleConfigEntry | null,
): OfficeModuleConfigDto {
  if (!entry) {
    return {
      tenantId: office.tenantId,
      officeId: office.officeId,
      moduleKey,
      config: {},
      version: 0,
      updatedAt: null,
      updatedBy: null,
    };
  }
  return {
    tenantId: entry.tenantId,
    officeId: entry.officeId,
    moduleKey: entry.moduleKey,
    config: entry.config,
    version: entry.version,
    updatedAt: entry.updatedAt.toISOString(),
    updatedBy: entry.updatedBy,
  };
}

function toTenantLabelsDto(tenantId: TenantId, record: TenantLabelsRecord | null): TenantLabelsDto {
  if (!record) {
    return {
      tenantId,
      labels: {},
      terms: {},
      version: 0,
      updatedAt: null,
      updatedBy: null,
    };
  }
  return {
    tenantId: record.tenantId,
    labels: record.labels as TenantLabelsMap,
    terms: record.terms as TenantTerms,
    version: record.version,
    updatedAt: record.updatedAt.toISOString(),
    updatedBy: record.updatedBy,
  };
}

async function assertCustomerModuleConfigAccess(
  modules: OfficeModuleRepositoryPort,
  scope: OfficeModuleRef,
  moduleKey: OfficeModuleKey,
  tx?: Parameters<OfficeModuleRepositoryPort['listModules']>[1],
): Promise<void> {
  const enabled = await modules.listModules(scope, tx);
  const enabledSet = new Set(enabled.map((row) => row.moduleKey));
  if (!enabledSet.has(OFFICE_CONFIG_MODULE_KEY)) {
    throw new ForbiddenError(
      'MODULE_DISABLED',
      'The office_config module is not enabled for this office',
    );
  }
  if (!enabledSet.has(moduleKey)) {
    throw new ForbiddenError(
      'MODULE_DISABLED',
      `The ${moduleKey} module is not enabled for this office`,
    );
  }
}

export class GetOfficeModuleConfigUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly configs: ModuleConfigRepositoryPort,
  ) {}

  async execute(input: {
    readonly decision: OfficeConfigDecision;
    readonly moduleKey: OfficeModuleKey;
  }): Promise<OfficeModuleConfigDto> {
    const { scope } = input.decision;
    await assertCustomerModuleConfigAccess(this.modules, scope, input.moduleKey);
    const entry = await this.configs.findModuleConfig(scope, input.moduleKey);
    return toOfficeModuleConfigDto(scope, input.moduleKey, entry);
  }
}

/**
 * The config to store, with the money switches handled. A save that leaves them out keeps them, so
 * changing a label can never reopen access. Only the platform may change them; a missing switch
 * counts as off. The version check ties the switches read here to the row the save replaces.
 */
async function resolveControls(
  configs: ModuleConfigRepositoryPort,
  save: {
    readonly office: OfficeModuleRef;
    readonly moduleKey: OfficeModuleKey;
    readonly expectedVersion: number;
    readonly config: Record<string, unknown>;
    readonly byPlatform: boolean;
  },
  tx: TransactionContext,
): Promise<Record<string, unknown>> {
  if (save.moduleKey !== 'wallets') {
    return save.config;
  }
  const stored = await configs.findModuleConfig(save.office, save.moduleKey, tx);
  const currentVersion = stored?.version ?? 0;
  if (currentVersion !== save.expectedVersion) {
    throw new ConflictError(
      'CONFIG_VERSION_CONFLICT',
      'Configuration was modified by another request; reload and try again',
      undefined,
      { currentVersion },
    );
  }
  const { controls: requested, ...rest } = save.config as WalletsModuleConfig;
  const current = (stored?.config as WalletsModuleConfig | undefined)?.controls;
  if (requested && save.byPlatform) {
    return { ...rest, controls: requested };
  }
  const switches = Object.keys(WalletsControlsSchema.shape) as (keyof WalletsControls)[];
  if (
    requested &&
    switches.some((key) => (requested[key] ?? false) !== (current?.[key] ?? false))
  ) {
    throw new ForbiddenError('SETTING_PLATFORM_ONLY', 'Only the Qrew team can change this setting');
  }
  return current ? { ...rest, controls: current } : rest;
}

export class UpdateOfficeModuleConfigUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly configs: ModuleConfigRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: OfficeConfigDecision;
    readonly moduleKey: OfficeModuleKey;
    readonly expectedVersion: number;
    readonly config: Record<string, unknown>;
  }): Promise<OfficeModuleConfigDto> {
    const { decision, moduleKey, expectedVersion } = input;
    const { scope } = decision;
    const validated = parseModuleConfig(moduleKey, input.config);

    return this.unitOfWork.execute(async (tx) => {
      await assertCustomerModuleConfigAccess(this.modules, scope, moduleKey, tx);
      const config = await resolveControls(
        this.configs,
        { office: scope, moduleKey, expectedVersion, config: validated, byPlatform: false },
        tx,
      );
      const saved = await this.configs.upsertOfficeModuleConfig(
        {
          tenantId: scope.tenantId,
          officeId: scope.officeId,
          moduleKey,
          expectedVersion,
          config,
          updatedBy: decision.actorMembershipId ?? decision.actorUserId,
        },
        tx,
      );
      await this.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId: scope.tenantId,
          officeId: scope.officeId,
          scopeType: 'office',
          action: 'office.module_config.updated',
          targetType: 'office_module_config',
          targetId: moduleKey,
          metadata: {
            version: saved.version,
            actorMembershipId: decision.actorMembershipId,
          },
        },
        tx,
      );
      return toOfficeModuleConfigDto(scope, moduleKey, saved);
    });
  }
}

export class GetPlatformOfficeModuleConfigUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly configs: ModuleConfigRepositoryPort,
  ) {}

  async execute(input: {
    readonly tenantId: TenantId;
    readonly officeId: OfficeId;
    readonly moduleKey: OfficeModuleKey;
  }): Promise<OfficeModuleConfigDto> {
    const office: OfficeModuleRef = { tenantId: input.tenantId, officeId: input.officeId };
    const moduleState = await this.modules.findOfficeModuleConfig(office);
    if (!moduleState) {
      throw new NotFoundError('OFFICE_NOT_FOUND', 'Office was not found');
    }
    if (!moduleState.granted.includes(input.moduleKey)) {
      throw new ForbiddenError(
        'MODULE_NOT_GRANTED',
        `The ${input.moduleKey} module is not granted to this office`,
      );
    }
    const entry = await this.configs.findModuleConfig(office, input.moduleKey);
    return toOfficeModuleConfigDto(office, input.moduleKey, entry);
  }
}

export class UpdatePlatformOfficeModuleConfigUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly configs: ModuleConfigRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: PlatformDecision;
    readonly tenantId: TenantId;
    readonly officeId: OfficeId;
    readonly moduleKey: OfficeModuleKey;
    readonly expectedVersion: number;
    readonly config: Record<string, unknown>;
  }): Promise<OfficeModuleConfigDto> {
    const { decision, tenantId, officeId, moduleKey, expectedVersion } = input;
    const office: OfficeModuleRef = { tenantId, officeId };
    const validated = parseModuleConfig(moduleKey, input.config);

    return this.unitOfWork.execute(async (tx) => {
      const moduleState = await this.modules.findOfficeModuleConfig(office, tx);
      if (!moduleState) {
        throw new NotFoundError('OFFICE_NOT_FOUND', 'Office was not found');
      }
      if (!moduleState.granted.includes(moduleKey)) {
        throw new ForbiddenError(
          'MODULE_NOT_GRANTED',
          `The ${moduleKey} module is not granted to this office`,
        );
      }

      const config = await resolveControls(
        this.configs,
        { office, moduleKey, expectedVersion, config: validated, byPlatform: true },
        tx,
      );
      const saved = await this.configs.upsertOfficeModuleConfig(
        {
          tenantId,
          officeId,
          moduleKey,
          expectedVersion,
          config,
          updatedBy: decision.actorUserId,
        },
        tx,
      );
      await this.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId,
          officeId,
          scopeType: 'platform',
          action: 'office.module_config.updated',
          targetType: 'office_module_config',
          targetId: moduleKey,
          metadata: { version: saved.version },
        },
        tx,
      );
      return toOfficeModuleConfigDto(office, moduleKey, saved);
    });
  }
}

export class GetTenantLabelsUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly configs: ModuleConfigRepositoryPort,
  ) {}

  async execute(input: { readonly tenantId: TenantId }): Promise<TenantLabelsDto> {
    const tenantConfig = await this.modules.findTenantModuleConfig(input.tenantId);
    if (!tenantConfig) {
      throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant was not found');
    }
    const record = await this.configs.findTenantLabels(input.tenantId);
    return toTenantLabelsDto(input.tenantId, record);
  }
}

export class UpdateTenantLabelsUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly configs: ModuleConfigRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async execute(input: {
    readonly decision: PlatformDecision;
    readonly tenantId: TenantId;
    readonly expectedVersion: number;
    readonly labels: TenantLabelsMap;
    readonly terms?: TenantTerms;
  }): Promise<TenantLabelsDto> {
    const { decision, tenantId, expectedVersion, labels, terms } = input;
    return this.unitOfWork.execute(async (tx) => {
      if (!(await this.modules.lockTenant(tenantId, tx))) {
        throw new NotFoundError('TENANT_NOT_FOUND', 'Tenant was not found');
      }
      const cleanLabels: Record<string, Record<string, string>> = {};
      for (const [moduleKey, moduleLabels] of Object.entries(labels)) {
        if (!moduleLabels) continue;
        const cleanModuleLabels: Record<string, string> = {};
        for (const [labelKey, value] of Object.entries(moduleLabels)) {
          if (value !== undefined) {
            cleanModuleLabels[labelKey] = value;
          }
        }
        if (Object.keys(cleanModuleLabels).length > 0) {
          cleanLabels[moduleKey] = cleanModuleLabels;
        }
      }

      const saved = await this.configs.upsertTenantLabels(
        {
          tenantId,
          expectedVersion,
          labels: cleanLabels,
          ...(terms !== undefined ? { terms: cleanTerms(terms) } : {}),
          updatedBy: decision.actorUserId,
        },
        tx,
      );
      await this.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId,
          scopeType: 'platform',
          action: 'tenant.labels.updated',
          targetType: 'tenant_labels',
          targetId: tenantId,
          metadata: { version: saved.version },
        },
        tx,
      );
      return toTenantLabelsDto(tenantId, saved);
    });
  }
}

export class GetEffectiveOfficeLabelsUseCase {
  constructor(
    private readonly configs: ModuleConfigRepositoryPort,
    private readonly authorizationEngine: Pick<AuthorizationEnginePort, 'assertCustomerPrincipal'>,
    private readonly membershipLookup: Pick<
      TenantScopeMembershipLookupPort,
      'findActiveOfficeAccess' | 'findActiveOfficeAccessByMembership'
    >,
  ) {}

  async execute(input: {
    readonly actor: ActorPrincipal;
    readonly tenantId: TenantId;
    readonly officeId: OfficeId;
  }): Promise<EffectiveOfficeLabelsDto> {
    await this.requireActiveOfficeAccess(input.actor, input.tenantId, input.officeId);
    const office: OfficeModuleRef = { tenantId: input.tenantId, officeId: input.officeId };
    const [tenantRecord, officeConfigs] = await Promise.all([
      this.configs.findTenantLabels(input.tenantId),
      this.configs.listOfficeModuleConfigs(office),
    ]);

    const officeLabelsByModule: Record<string, Record<string, string>> = {};
    for (const entry of officeConfigs) {
      const rawLabels = entry.config.labels;
      if (rawLabels && typeof rawLabels === 'object' && !Array.isArray(rawLabels)) {
        const clean: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawLabels as Record<string, unknown>)) {
          if (typeof v === 'string') {
            clean[k] = v;
          }
        }
        officeLabelsByModule[entry.moduleKey] = clean;
      }
    }

    return {
      tenantId: input.tenantId,
      officeId: input.officeId,
      labels: resolveEffectiveOfficeLabels({ officeLabelsByModule }),
      terms: resolveStructureTerms(tenantRecord?.terms as TenantTerms | undefined),
    };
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
  }
}

function cleanTerms(terms: TenantTerms): Record<string, { singular: string; plural: string }> {
  const clean: Record<string, { singular: string; plural: string }> = {};
  for (const [key, term] of Object.entries(terms)) {
    if (term) clean[key] = { singular: term.singular, plural: term.plural };
  }
  return clean;
}

/** Tenant interface labels and structure words: readable by any active member of the tenant. */
export class GetTenantInterfaceLabelsUseCase {
  constructor(
    private readonly configs: ModuleConfigRepositoryPort,
    private readonly authorizationEngine: Pick<AuthorizationEnginePort, 'assertCustomerPrincipal'>,
    private readonly membershipLookup: Pick<
      TenantScopeMembershipLookupPort,
      'findActiveTenantMembership' | 'findActiveTenantMembershipById'
    >,
  ) {}

  async execute(input: {
    readonly actor: ActorPrincipal;
    readonly tenantId: TenantId;
  }): Promise<TenantInterfaceLabelsDto> {
    await this.requireActiveTenantAccess(input.actor, input.tenantId);
    const record = await this.configs.findTenantLabels(input.tenantId);
    return {
      tenantId: input.tenantId,
      labels: resolveTenantLabels({ tenantLabels: record?.labels ?? {} }),
      terms: resolveStructureTerms(record?.terms as TenantTerms | undefined),
    };
  }

  private async requireActiveTenantAccess(
    actor: ActorPrincipal,
    tenantId: TenantId,
  ): Promise<void> {
    let membership = null;
    if (actor.kind === 'tenant_member') {
      if (actor.member.tenantId !== tenantId) {
        throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this tenant');
      }
      membership = await this.membershipLookup.findActiveTenantMembershipById(
        actor.member.membershipId,
        tenantId,
      );
    } else {
      if (!actor.identity.emailVerified) {
        throw new ForbiddenError(
          'EMAIL_NOT_VERIFIED',
          'Verified email address is required for protected operations',
        );
      }
      await this.authorizationEngine.assertCustomerPrincipal(actor.identity);
      membership = await this.membershipLookup.findActiveTenantMembership(
        actor.identity.userId,
        tenantId,
      );
    }
    if (!membership) {
      throw new ForbiddenError('FORBIDDEN', 'You do not have access to this tenant');
    }
  }
}
