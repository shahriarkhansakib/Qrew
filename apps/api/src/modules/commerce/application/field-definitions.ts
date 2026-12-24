import type {
  CreateFieldDefinitionRequest,
  CustomFieldEntity,
  CustomFieldType,
  UpdateFieldDefinitionRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { AuthorizationEnginePort } from '../../authz/index.js';
import type { OfficeModuleRepositoryPort, OfficeSectionAccessPort } from '../../tenancy/index.js';
import type {
  FieldDefinitionRecord,
  FieldDefinitionRepositoryPort,
  OfficeRef,
} from '../domain/commerce.js';
import { CUSTOM_FIELD_ENTITY_MODULES, typeTakesOptions } from '../domain/custom-fields.js';
import type { OfficeDecision } from './office-modules.js';

export type FieldDefinitionActor =
  | OfficeDecision
  | {
      readonly scopeType: 'platform';
      readonly actorUserId: string;
      readonly actorMembershipId: null;
      readonly scope: OfficeRef;
    };

function assertOptionsMatchType(type: CustomFieldType, options: readonly string[]): void {
  if (typeTakesOptions(type) === options.length > 0) {
    return;
  }
  const message = typeTakesOptions(type)
    ? `A ${type} field needs at least one option`
    : `A ${type} field does not take options`;
  throw new ValidationError(message, [{ field: 'options', message, code: 'invalid_options' }]);
}

function fieldNotFound(): NotFoundError {
  return new NotFoundError('FIELD_NOT_FOUND', 'Field definition not found in this office');
}

function actorScopeType(actor: FieldDefinitionActor): 'office' | 'platform' {
  return 'scopeType' in actor ? actor.scopeType : 'office';
}

async function assertPlatformOfficeExists(
  actor: FieldDefinitionActor,
  modules: Pick<OfficeModuleRepositoryPort, 'findOfficeModuleConfig'> | undefined,
  tx?: TransactionContext,
): Promise<void> {
  if (actorScopeType(actor) !== 'platform' || !modules) {
    return;
  }
  const exists = await modules.findOfficeModuleConfig(actor.scope, tx);
  if (!exists) {
    throw new NotFoundError('OFFICE_NOT_FOUND', 'Office was not found');
  }
}

type ModuleAccess = Pick<AuthorizationEnginePort, 'assertModuleUsable'>;

/** One permission covers every entity, so the entity's module and section are checked here, for office actors. */
async function assertEntityModuleUsable(
  actor: FieldDefinitionActor,
  access: ModuleAccess,
  entity: CustomFieldEntity,
  sectionAccess?: OfficeSectionAccessPort,
): Promise<void> {
  if (actorScopeType(actor) === 'office') {
    const moduleKey = CUSTOM_FIELD_ENTITY_MODULES[entity];
    await access.assertModuleUsable(actor.scope, moduleKey);
    await sectionAccess?.assertSectionEditable(actor.scope, moduleKey, 'custom_fields');
  }
}

function recordFieldAudit(
  auditLog: AuditLogPort,
  decision: FieldDefinitionActor,
  action: 'created' | 'updated' | 'retired',
  definition: FieldDefinitionRecord,
  tx: TransactionContext,
): Promise<void> {
  const scopeType = actorScopeType(decision);
  return auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId: definition.tenantId,
      officeId: definition.officeId,
      scopeType,
      action: `office.custom_field.${action}`,
      targetType: 'field_definition',
      targetId: definition.id,
      metadata: {
        ...(decision.actorMembershipId ? { actorMembershipId: decision.actorMembershipId } : {}),
        entity: definition.entity,
        key: definition.key,
      },
    },
    tx,
  );
}

export class ListFieldDefinitionsUseCase {
  constructor(
    private readonly fields: FieldDefinitionRepositoryPort,
    private readonly modules?: Pick<OfficeModuleRepositoryPort, 'findOfficeModuleConfig'>,
  ) {}

  async execute(input: {
    readonly decision: FieldDefinitionActor;
    readonly entity?: CustomFieldEntity;
    /** Narrows the result to what the actor may read. Omit for every entity. */
    readonly readableEntities?: readonly CustomFieldEntity[];
  }): Promise<readonly FieldDefinitionRecord[]> {
    const { decision, entity, readableEntities } = input;
    await assertPlatformOfficeExists(decision, this.modules);
    const records = await this.fields.listActive(decision.scope, entity);
    return readableEntities
      ? records.filter((record) => readableEntities.includes(record.entity))
      : records;
  }
}

export class CreateFieldDefinitionUseCase {
  constructor(
    private readonly fields: FieldDefinitionRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
    private readonly access: ModuleAccess,
    private readonly modules?: Pick<OfficeModuleRepositoryPort, 'findOfficeModuleConfig'>,
    private readonly sectionAccess?: OfficeSectionAccessPort,
  ) {}

  async execute(input: {
    readonly decision: FieldDefinitionActor;
    readonly definition: CreateFieldDefinitionRequest;
  }): Promise<FieldDefinitionRecord> {
    const { decision, definition } = input;
    const options = definition.options ?? [];
    assertOptionsMatchType(definition.type, options);

    await assertEntityModuleUsable(decision, this.access, definition.entity, this.sectionAccess);

    return this.unitOfWork.execute(async (tx) => {
      await assertPlatformOfficeExists(decision, this.modules, tx);
      const created = await this.fields.insert(
        {
          ...definition,
          options,
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
        },
        tx,
      );
      await recordFieldAudit(this.auditLog, decision, 'created', created, tx);
      return created;
    });
  }
}

/** An unknown field is left to the caller, which answers 404. */
async function assertFieldModuleUsable(
  decision: FieldDefinitionActor,
  access: ModuleAccess,
  fields: FieldDefinitionRepositoryPort,
  fieldId: string,
  sectionAccess?: OfficeSectionAccessPort,
): Promise<void> {
  const field = await fields.findById(decision.scope, fieldId);
  if (field) {
    await assertEntityModuleUsable(decision, access, field.entity, sectionAccess);
  }
}

export class UpdateFieldDefinitionUseCase {
  constructor(
    private readonly fields: FieldDefinitionRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
    private readonly access: ModuleAccess,
    private readonly modules?: Pick<OfficeModuleRepositoryPort, 'findOfficeModuleConfig'>,
    private readonly sectionAccess?: OfficeSectionAccessPort,
  ) {}

  /** Never rewrites stored record values: new rules apply to new writes only. */
  async execute(input: {
    readonly decision: FieldDefinitionActor;
    readonly fieldId: string;
    readonly changes: UpdateFieldDefinitionRequest;
  }): Promise<FieldDefinitionRecord> {
    const { decision, fieldId, changes } = input;

    await assertFieldModuleUsable(decision, this.access, this.fields, fieldId, this.sectionAccess);

    return this.unitOfWork.execute(async (tx) => {
      await assertPlatformOfficeExists(decision, this.modules, tx);
      const existing = await this.fields.findById(decision.scope, fieldId, tx);
      if (!existing) {
        throw fieldNotFound();
      }
      if (existing.retiredAt) {
        throw new ConflictError('FIELD_RETIRED', 'A retired field cannot be changed');
      }
      if (changes.options) {
        assertOptionsMatchType(existing.type, changes.options);
      }

      const updated = await this.fields.update(decision.scope, fieldId, changes, tx);
      await recordFieldAudit(this.auditLog, decision, 'updated', updated, tx);
      return updated;
    });
  }
}

export class RetireFieldDefinitionUseCase {
  constructor(
    private readonly fields: FieldDefinitionRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
    private readonly access: ModuleAccess,
    private readonly modules?: Pick<OfficeModuleRepositoryPort, 'findOfficeModuleConfig'>,
    private readonly sectionAccess?: OfficeSectionAccessPort,
  ) {}

  /** Idempotent. The row and any stored record values are kept. */
  async execute(input: {
    readonly decision: FieldDefinitionActor;
    readonly fieldId: string;
  }): Promise<FieldDefinitionRecord> {
    const { decision, fieldId } = input;

    await assertFieldModuleUsable(decision, this.access, this.fields, fieldId, this.sectionAccess);

    return this.unitOfWork.execute(async (tx) => {
      await assertPlatformOfficeExists(decision, this.modules, tx);
      const existing = await this.fields.findById(decision.scope, fieldId, tx);
      if (!existing) {
        throw fieldNotFound();
      }
      if (existing.retiredAt) {
        return existing;
      }

      const retired = await this.fields.update(
        decision.scope,
        fieldId,
        { retiredAt: new Date() },
        tx,
      );
      await recordFieldAudit(this.auditLog, decision, 'retired', retired, tx);
      return retired;
    });
  }
}
