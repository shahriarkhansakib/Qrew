import type {
  CreateFileStageRequest,
  FileStageDto,
  FileStageRequiredFieldDto,
  FileStageTransitionDto,
  FileWorkflowDto,
  ReorderFileStagesRequest,
  ReplaceFileStageTransitionsRequest,
  SetStageRequiredFieldsRequest,
  UpdateFileStageRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { FieldDefinitionRepositoryPort, OfficeRef } from '../../commerce/index.js';
import type { FilesRepositoryPort } from '../domain/files.js';
import {
  actorAuditMetadata,
  actorScopeType,
  type FileStagesActor,
  toRequiredFieldDto,
  toStageDto,
  toTransitionDto,
} from './mappers.js';

export interface FileStagesUseCaseDeps {
  readonly files: FilesRepositoryPort;
  readonly fieldDefinitions: Pick<FieldDefinitionRepositoryPort, 'listActive'>;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
}

function stageNotFound(): NotFoundError {
  return new NotFoundError('STAGE_NOT_FOUND', 'File stage was not found in this office');
}

export class GetFileWorkflowUseCase {
  constructor(private readonly files: FilesRepositoryPort) {}

  async execute(input: { readonly decision: FileStagesActor }): Promise<FileWorkflowDto> {
    const scope = input.decision.scope;
    const [stages, transitions, requiredFields] = await Promise.all([
      this.files.listActiveStages(scope),
      this.files.listTransitions(scope),
      this.files.listRequiredFields(scope),
    ]);
    return {
      stages: stages.map(toStageDto),
      transitions: transitions.map(toTransitionDto),
      requiredFields: requiredFields.map(toRequiredFieldDto),
    };
  }
}

export class CreateFileStageUseCase {
  constructor(private readonly deps: FileStagesUseCaseDeps) {}

  async execute(input: {
    readonly decision: FileStagesActor;
    readonly request: CreateFileStageRequest;
  }): Promise<FileStageDto> {
    const { decision, request } = input;
    const stage = await this.deps.unitOfWork.execute(async (tx) => {
      const position =
        request.position ?? (await this.deps.files.nextStagePosition(decision.scope, tx));
      const created = await this.deps.files.insertStage(
        {
          ...decision.scope,
          key: request.key,
          name: request.name,
          color: request.color,
          position,
        },
        tx,
      );
      await this.deps.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          scopeType: actorScopeType(decision),
          action: 'office.ops.file.stage.create',
          targetType: 'file_stage',
          targetId: created.id,
          metadata: { ...actorAuditMetadata(decision), key: created.key, name: created.name },
        },
        tx,
      );
      return created;
    });
    return toStageDto(stage);
  }
}

export class UpdateFileStageUseCase {
  constructor(private readonly deps: FileStagesUseCaseDeps) {}

  async execute(input: {
    readonly decision: FileStagesActor;
    readonly stageId: string;
    readonly request: UpdateFileStageRequest;
  }): Promise<FileStageDto> {
    const { decision, stageId, request } = input;
    const stage = await this.deps.unitOfWork.execute(async (tx) => {
      const updated = await this.deps.files.updateStage(decision.scope, stageId, request, tx);
      if (!updated) {
        throw stageNotFound();
      }
      await this.deps.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          scopeType: actorScopeType(decision),
          action: 'office.ops.file.stage.update',
          targetType: 'file_stage',
          targetId: updated.id,
          metadata: { ...actorAuditMetadata(decision), name: updated.name },
        },
        tx,
      );
      return updated;
    });
    return toStageDto(stage);
  }
}

export class ReorderFileStagesUseCase {
  constructor(private readonly deps: FileStagesUseCaseDeps) {}

  async execute(input: {
    readonly decision: FileStagesActor;
    readonly request: ReorderFileStagesRequest;
  }): Promise<FileStageDto[]> {
    const { decision, request } = input;
    const stages = await this.deps.unitOfWork.execute(async (tx) => {
      const active = await this.deps.files.listActiveStages(decision.scope, tx);
      const activeIds = new Set(active.map((s) => s.id));
      if (
        request.stageIds.length !== activeIds.size ||
        request.stageIds.some((id) => !activeIds.has(id))
      ) {
        throw new ValidationError(
          'stageIds must contain every active stage in this office exactly once',
        );
      }
      await this.deps.files.reorderStages(decision.scope, request.stageIds, tx);
      await this.deps.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          scopeType: actorScopeType(decision),
          action: 'office.ops.file.stage.reorder',
          targetType: 'file_workflow',
          targetId: decision.scope.officeId,
          metadata: { ...actorAuditMetadata(decision), stageIds: request.stageIds },
        },
        tx,
      );
      return this.deps.files.listActiveStages(decision.scope, tx);
    });
    return stages.map(toStageDto);
  }
}

export class RetireFileStageUseCase {
  constructor(private readonly deps: FileStagesUseCaseDeps) {}

  async execute(input: {
    readonly decision: FileStagesActor;
    readonly stageId: string;
  }): Promise<FileStageDto> {
    const { decision, stageId } = input;
    const retired = await this.deps.unitOfWork.execute(async (tx) => {
      const existing = await this.deps.files.findStage(decision.scope, stageId, tx);
      if (!existing || existing.retiredAt !== null) {
        throw stageNotFound();
      }
      const openCount = await this.deps.files.countOpenFilesInStage(decision.scope, stageId, tx);
      if (openCount > 0) {
        throw new ConflictError(
          'STAGE_IN_USE',
          'Cannot retire a stage that currently has open files',
        );
      }
      const updated = await this.deps.files.retireStage(decision.scope, stageId, new Date(), tx);
      if (!updated) {
        throw stageNotFound();
      }
      await this.deps.files.deleteTransitionsForStage(decision.scope, stageId, tx);
      await this.deps.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          scopeType: actorScopeType(decision),
          action: 'office.ops.file.stage.retire',
          targetType: 'file_stage',
          targetId: updated.id,
          metadata: { ...actorAuditMetadata(decision), key: updated.key },
        },
        tx,
      );
      return updated;
    });
    return toStageDto(retired);
  }
}

export class ReplaceFileStageTransitionsUseCase {
  constructor(private readonly deps: FileStagesUseCaseDeps) {}

  async execute(input: {
    readonly decision: FileStagesActor;
    readonly request: ReplaceFileStageTransitionsRequest;
  }): Promise<FileStageTransitionDto[]> {
    const { decision, request } = input;
    const saved = await this.deps.unitOfWork.execute(async (tx) => {
      const active = await this.deps.files.listActiveStages(decision.scope, tx);
      const activeIds = new Set(active.map((s) => s.id));
      const seen = new Set<string>();
      const uniqueTransitions: { readonly fromStageId: string; readonly toStageId: string }[] = [];

      for (const t of request.transitions) {
        if (!activeIds.has(t.fromStageId) || !activeIds.has(t.toStageId)) {
          throw new ValidationError('Transitions must reference active stages in this office');
        }
        if (t.fromStageId === t.toStageId) {
          throw new ValidationError('A stage cannot transition to itself');
        }
        const pairKey = `${t.fromStageId}->${t.toStageId}`;
        if (!seen.has(pairKey)) {
          seen.add(pairKey);
          uniqueTransitions.push(t);
        }
      }

      const rows = await this.deps.files.replaceTransitions(decision.scope, uniqueTransitions, tx);
      await this.deps.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          scopeType: actorScopeType(decision),
          action: 'office.ops.file.transitions.replace',
          targetType: 'file_workflow',
          targetId: decision.scope.officeId,
          metadata: { ...actorAuditMetadata(decision), count: rows.length },
        },
        tx,
      );
      return rows;
    });
    return saved.map(toTransitionDto);
  }
}

export class SetStageRequiredFieldsUseCase {
  constructor(private readonly deps: FileStagesUseCaseDeps) {}

  async execute(input: {
    readonly decision: FileStagesActor;
    readonly stageId: string;
    readonly request: SetStageRequiredFieldsRequest;
  }): Promise<FileStageRequiredFieldDto[]> {
    const { decision, stageId, request } = input;
    const saved = await this.deps.unitOfWork.execute(async (tx) => {
      const stage = await this.deps.files.findStage(decision.scope, stageId, tx);
      if (!stage || stage.retiredAt !== null) {
        throw stageNotFound();
      }
      const definitions = await this.deps.fieldDefinitions.listActive(
        decision.scope as OfficeRef,
        'file',
      );
      const validKeys = new Set(definitions.map((d) => d.key));
      const unknownKeys = request.fieldKeys.filter((k) => !validKeys.has(k));
      if (unknownKeys.length > 0) {
        throw new ValidationError(
          `Unknown or retired file custom field keys: ${unknownKeys.join(', ')}`,
          unknownKeys.map((k) => ({
            field: k,
            message: `Custom field "${k}" is not an active file field definition`,
            code: 'UNKNOWN_FIELD',
          })),
        );
      }

      const rows = await this.deps.files.replaceStageRequiredFields(
        decision.scope,
        stageId,
        request.fieldKeys,
        tx,
      );
      await this.deps.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          scopeType: actorScopeType(decision),
          action: 'office.ops.file.stage.required_fields.set',
          targetType: 'file_stage',
          targetId: stageId,
          metadata: { ...actorAuditMetadata(decision), fieldKeys: request.fieldKeys },
        },
        tx,
      );
      return rows;
    });
    return saved.map(toRequiredFieldDto);
  }
}
