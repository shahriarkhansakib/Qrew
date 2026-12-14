import type {
  CreateFieldDefinitionRequest,
  CustomFieldEntity,
  CustomFieldType,
  UpdateFieldDefinitionRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { FieldDefinitionRecord, FieldDefinitionRepositoryPort } from '../domain/commerce.js';
import { typeTakesOptions } from '../domain/custom-fields.js';
import type { OfficeDecision } from './office-modules.js';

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

function recordFieldAudit(
  auditLog: AuditLogPort,
  decision: OfficeDecision,
  action: 'created' | 'updated' | 'retired',
  definition: FieldDefinitionRecord,
  tx: TransactionContext,
): Promise<void> {
  return auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId: definition.tenantId,
      officeId: definition.officeId,
      scopeType: 'office',
      action: `office.custom_field.${action}`,
      targetType: 'field_definition',
      targetId: definition.id,
      metadata: {
        actorMembershipId: decision.actorMembershipId,
        entity: definition.entity,
        key: definition.key,
      },
    },
    tx,
  );
}

export class ListFieldDefinitionsUseCase {
  constructor(private readonly fields: FieldDefinitionRepositoryPort) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly entity?: CustomFieldEntity;
    /** Narrows the result to what the actor may read. Omit for every entity. */
    readonly readableEntities?: readonly CustomFieldEntity[];
  }): Promise<readonly FieldDefinitionRecord[]> {
    const { decision, entity, readableEntities } = input;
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
  ) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly definition: CreateFieldDefinitionRequest;
  }): Promise<FieldDefinitionRecord> {
    const { decision, definition } = input;
    const options = definition.options ?? [];
    assertOptionsMatchType(definition.type, options);

    return this.unitOfWork.execute(async (tx) => {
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

export class UpdateFieldDefinitionUseCase {
  constructor(
    private readonly fields: FieldDefinitionRepositoryPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly auditLog: AuditLogPort,
  ) {}

  /** Never rewrites stored record values: new rules apply to new writes only. */
  async execute(input: {
    readonly decision: OfficeDecision;
    readonly fieldId: string;
    readonly changes: UpdateFieldDefinitionRequest;
  }): Promise<FieldDefinitionRecord> {
    const { decision, fieldId, changes } = input;

    return this.unitOfWork.execute(async (tx) => {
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
  ) {}

  /** Idempotent. The row and any stored record values are kept. */
  async execute(input: {
    readonly decision: OfficeDecision;
    readonly fieldId: string;
  }): Promise<FieldDefinitionRecord> {
    const { decision, fieldId } = input;

    return this.unitOfWork.execute(async (tx) => {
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
