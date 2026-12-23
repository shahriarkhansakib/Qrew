import { isDeepStrictEqual } from 'node:util';
import {
  type ClientOfficeConfigSectionsDto,
  type EffectiveOfficeLabelsDto,
  type ExpensesModuleConfig,
  type FinancesModuleConfig,
  type InventoryModuleConfig,
  MODULE_SECTIONS,
  type ModuleSectionKey,
  type OfficeModuleConfigDto,
  type OfficeModuleKey,
  type OfficeModuleSectionSwitchesDto,
  type OpsFilesModuleConfig,
  type OrdersModuleConfig,
  parseModuleConfig,
  resolveEffectiveOfficeLabels,
  resolveStructureTerms,
  resolveTenantLabels,
  type TenantInterfaceLabelsDto,
  type TenantLabelsDto,
  type TenantLabelsMap,
  type TenantTerms,
  type WalletsModuleConfig,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import {
  type ActorPrincipal,
  type AuthorizationDecision,
  type AuthorizationEnginePort,
  asOfficeId,
  asTenantId,
  OFFICE_CONFIG_MODULE_KEY,
  type OfficeId,
  type TenantId,
  type TenantScopeMembershipLookupPort,
} from '../../authz/index.js';
import type {
  ModuleConfigRepositoryPort,
  OfficeModuleConfigEntry,
  OfficeModuleSectionSwitchEntry,
  OfficeSectionAccessPort,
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

function resolveSectionMap(
  moduleKey: OfficeModuleKey,
  stored: Partial<Record<ModuleSectionKey, boolean>> | undefined,
): Partial<Record<ModuleSectionKey, boolean>> {
  const result: Partial<Record<ModuleSectionKey, boolean>> = {};
  for (const section of MODULE_SECTIONS[moduleKey]) {
    result[section] = stored?.[section] === true;
  }
  return result;
}

function toSectionSwitchesDto(
  office: OfficeModuleRef,
  moduleKey: OfficeModuleKey,
  entry: OfficeModuleSectionSwitchEntry | null,
): OfficeModuleSectionSwitchesDto {
  return {
    tenantId: office.tenantId,
    officeId: office.officeId,
    moduleKey,
    sections: resolveSectionMap(moduleKey, entry?.sections),
    version: entry?.version ?? 0,
    updatedAt: entry ? entry.updatedAt.toISOString() : null,
    updatedBy: entry?.updatedBy ?? null,
  };
}

type ConfigFieldKey = keyof (OrdersModuleConfig &
  InventoryModuleConfig &
  FinancesModuleConfig &
  OpsFilesModuleConfig &
  WalletsModuleConfig &
  ExpensesModuleConfig);

const CONFIG_FIELD_SECTION: Readonly<Record<ConfigFieldKey, ModuleSectionKey>> = {
  labels: 'labels',
  numbering: 'numbering',
  defaultDeliveryFeeMinor: 'defaults',
  defaultLowStockThreshold: 'defaults',
};

const EFFECTIVE_CONFIG_DEFAULTS: Partial<Record<OfficeModuleKey, Record<string, unknown>>> = {
  orders: { defaultDeliveryFeeMinor: 0, numbering: { resetPeriod: 'never' } },
  inventory: { defaultLowStockThreshold: 0 },
  finances: { numbering: { format: 'MR-{SEQ:4}', resetPeriod: 'never' } },
  ops_files: { numbering: { format: 'FILE-{SEQ:4}', resetPeriod: 'never' } },
  wallets: { numbering: { format: 'REQ-{SEQ:4}', resetPeriod: 'never' } },
  expenses: { numbering: { format: 'EXP-{SEQ:4}', resetPeriod: 'never' } },
};

function effectiveSectionValue(
  moduleKey: OfficeModuleKey,
  config: Record<string, unknown>,
  key: string,
): unknown {
  if (config[key] !== undefined) {
    return config[key];
  }
  if (key === 'labels') {
    return {};
  }
  return EFFECTIVE_CONFIG_DEFAULTS[moduleKey]?.[key];
}

function changedConfigSections(
  moduleKey: OfficeModuleKey,
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
): ModuleSectionKey[] {
  const sections = new Set<ModuleSectionKey>();
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  for (const key of keys) {
    const prevVal = effectiveSectionValue(moduleKey, previous, key);
    const nextVal = effectiveSectionValue(moduleKey, next, key);
    if (!isDeepStrictEqual(prevVal, nextVal)) {
      const section = (CONFIG_FIELD_SECTION as Readonly<Record<string, ModuleSectionKey>>)[key];
      if (!section) {
        throw new ForbiddenError(
          `SECTION_LOCKED_${key.toUpperCase()}`,
          `The ${key} setting for ${moduleKey} is locked by platform`,
        );
      }
      sections.add(section);
    }
  }
  return [...sections];
}

export class OfficeSectionAccessService implements OfficeSectionAccessPort {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly configs: ModuleConfigRepositoryPort,
    private readonly enforceSectionSwitches = true,
  ) {}

  async assertSectionEditable(
    office: { readonly tenantId: string; readonly officeId: string },
    moduleKey: OfficeModuleKey,
    section: ModuleSectionKey,
    tx?: TransactionContext,
  ): Promise<void> {
    if (!MODULE_SECTIONS[moduleKey].includes(section)) {
      throw new ValidationError('Request validation failed', [
        {
          field: 'section',
          message: `Unknown section "${section}" for module "${moduleKey}"`,
          code: 'custom',
        },
      ]);
    }
    if (!this.enforceSectionSwitches) {
      return;
    }
    const scope: OfficeModuleRef = {
      tenantId: asTenantId(office.tenantId),
      officeId: asOfficeId(office.officeId),
    };
    await assertCustomerModuleConfigAccess(this.modules, scope, moduleKey, tx);
    const entry = await this.configs.findSectionSwitches(scope, moduleKey, tx);
    if (entry?.sections[section] !== true) {
      throw new ForbiddenError(
        `SECTION_LOCKED_${section.toUpperCase()}`,
        `The ${section} section for ${moduleKey} is locked by platform`,
      );
    }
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

export class UpdateOfficeModuleConfigUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly configs: ModuleConfigRepositoryPort,
    private readonly sectionAccess: OfficeSectionAccessPort,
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
      const existing = await this.configs.findModuleConfig(scope, moduleKey, tx);
      const changed = changedConfigSections(moduleKey, existing?.config ?? {}, validated);
      for (const section of changed) {
        await this.sectionAccess.assertSectionEditable(scope, moduleKey, section, tx);
      }
      const saved = await this.configs.upsertOfficeModuleConfig(
        {
          tenantId: scope.tenantId,
          officeId: scope.officeId,
          moduleKey,
          expectedVersion,
          config: validated,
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

export class GetPlatformOfficeModuleSectionSwitchesUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly configs: ModuleConfigRepositoryPort,
  ) {}

  async execute(input: {
    readonly tenantId: TenantId;
    readonly officeId: OfficeId;
    readonly moduleKey: OfficeModuleKey;
  }): Promise<OfficeModuleSectionSwitchesDto> {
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
    const entry = await this.configs.findSectionSwitches(office, input.moduleKey);
    return toSectionSwitchesDto(office, input.moduleKey, entry);
  }
}

export class UpdatePlatformOfficeModuleSectionSwitchesUseCase {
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
    readonly sections: Partial<Record<ModuleSectionKey, boolean>>;
  }): Promise<OfficeModuleSectionSwitchesDto> {
    const { decision, tenantId, officeId, moduleKey, expectedVersion } = input;
    const allowed = new Set<ModuleSectionKey>(MODULE_SECTIONS[moduleKey]);
    for (const key of Object.keys(input.sections) as ModuleSectionKey[]) {
      if (!allowed.has(key)) {
        throw new ValidationError('Request validation failed', [
          {
            field: `sections.${key}`,
            message: `Unknown section "${key}" for module "${moduleKey}"`,
            code: 'custom',
          },
        ]);
      }
    }
    const office: OfficeModuleRef = { tenantId, officeId };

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
      const normalized = resolveSectionMap(moduleKey, input.sections);
      const saved = await this.configs.upsertSectionSwitches(
        {
          tenantId,
          officeId,
          moduleKey,
          expectedVersion,
          sections: normalized,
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
          action: 'platform.office.module_sections.updated',
          targetType: 'office_module_section_switches',
          targetId: moduleKey,
          metadata: { version: saved.version, sections: normalized },
        },
        tx,
      );
      return toSectionSwitchesDto(office, moduleKey, saved);
    });
  }
}

export class GetClientOfficeConfigSectionsUseCase {
  constructor(
    private readonly modules: OfficeModuleRepositoryPort,
    private readonly configs: ModuleConfigRepositoryPort,
    private readonly membershipLookup: TenantScopeMembershipLookupPort,
    private readonly authorizationEngine: AuthorizationEnginePort,
  ) {}

  async execute(input: {
    readonly actor: ActorPrincipal;
    readonly tenantId: TenantId;
    readonly officeId: OfficeId;
  }): Promise<ClientOfficeConfigSectionsDto> {
    await requireActiveOfficeAccess(
      this.membershipLookup,
      this.authorizationEngine,
      input.actor,
      input.tenantId,
      input.officeId,
    );
    const scope: OfficeModuleRef = { tenantId: input.tenantId, officeId: input.officeId };
    const [enabledRows, switchRows] = await Promise.all([
      this.modules.listModules(scope),
      this.configs.listSectionSwitches(scope),
    ]);
    const enabledKeys = enabledRows.map((row) => row.moduleKey);
    const officeConfigEnabled = enabledKeys.includes(OFFICE_CONFIG_MODULE_KEY);
    const switchMap = new Map(switchRows.map((row) => [row.moduleKey, row.sections]));
    return {
      tenantId: scope.tenantId,
      officeId: scope.officeId,
      officeConfigEnabled,
      modules: enabledKeys.map((moduleKey) => ({
        moduleKey,
        sections: resolveSectionMap(moduleKey, switchMap.get(moduleKey)),
      })),
    };
  }
}

async function requireActiveOfficeAccess(
  membershipLookup: TenantScopeMembershipLookupPort,
  authorizationEngine: AuthorizationEnginePort,
  actor: ActorPrincipal,
  tenantId: TenantId,
  officeId: OfficeId,
): Promise<void> {
  let access = null;
  if (actor.kind === 'tenant_member') {
    if (actor.member.tenantId !== tenantId) {
      throw new ForbiddenError('FORBIDDEN', 'You do not have active access to this tenant');
    }
    access = await membershipLookup.findActiveOfficeAccessByMembership(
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
    await authorizationEngine.assertCustomerPrincipal(actor.identity);
    access = await membershipLookup.findActiveOfficeAccess(
      actor.identity.userId,
      tenantId,
      officeId,
    );
  }

  if (!access) {
    throw new ForbiddenError('FORBIDDEN', 'You do not have access to this office');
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

      const saved = await this.configs.upsertOfficeModuleConfig(
        {
          tenantId,
          officeId,
          moduleKey,
          expectedVersion,
          config: validated,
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
