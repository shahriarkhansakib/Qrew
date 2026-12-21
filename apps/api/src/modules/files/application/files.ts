import {
  type CreateFileRequest,
  type FileDto,
  type FileListDto,
  type FileStageHistoryListDto,
  type ListFilesQuery,
  type MoveFileStageRequest,
  parseModuleConfig,
  type UpdateFileRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, NotFoundError } from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import {
  type CustomerRepositoryPort,
  type CustomFieldValues,
  type FieldDefinitionRepositoryPort,
  mergeCustomFields,
  type OfficeRef,
  validateCustomFields,
} from '../../commerce/index.js';
import type { NumberingService } from '../../numbering/index.js';
import type { OfficeModuleConfigReaderPort } from '../../tenancy/index.js';
import {
  assertFileArchivable,
  assertFileOpen,
  assertRequiredFieldsFilled,
  assertTransitionAllowed,
  type FileRecord,
  type FilesRepositoryPort,
} from '../domain/files.js';
import {
  actorAuditMetadata,
  actorMembershipId,
  type FilesOfficeDecision,
  toFileDto,
  toHistoryEntryDto,
} from './mappers.js';

export interface FilesUseCaseDeps {
  readonly files: FilesRepositoryPort;
  readonly customers: Pick<CustomerRepositoryPort, 'findCustomer' | 'findCustomerNamesByIds'>;
  readonly fieldDefinitions: Pick<FieldDefinitionRepositoryPort, 'listActive'>;
  readonly moduleConfig: OfficeModuleConfigReaderPort;
  readonly numbering: Pick<NumberingService, 'take'>;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
}

function fileNotFound(): NotFoundError {
  return new NotFoundError('FILE_NOT_FOUND', 'File was not found in this office');
}

function clientNotFound(): NotFoundError {
  return new NotFoundError('CLIENT_NOT_FOUND', 'Client was not found in this office');
}

function stageNotFound(): NotFoundError {
  return new NotFoundError('STAGE_NOT_FOUND', 'File stage was not found in this office');
}

async function lockFile(
  deps: FilesUseCaseDeps,
  decision: FilesOfficeDecision,
  fileId: string,
  tx: TransactionContext,
): Promise<FileRecord> {
  const file = await deps.files.findFile(decision.scope, fileId, tx);
  if (!file) {
    throw fileNotFound();
  }
  return file;
}

async function validateActiveClient(
  deps: FilesUseCaseDeps,
  decision: FilesOfficeDecision,
  clientId: string,
  tx: TransactionContext,
): Promise<void> {
  const client = await deps.customers.findCustomer(decision.scope as OfficeRef, clientId, tx);
  if (!client) {
    throw clientNotFound();
  }
  if (client.status === 'archived') {
    throw new ConflictError('RECORD_ARCHIVED', 'Cannot link a file to an archived client');
  }
}

async function hydrateClientNames(
  customers: Pick<CustomerRepositoryPort, 'findCustomerNamesByIds'>,
  scope: OfficeRef,
  records: readonly FileRecord[],
  tx?: TransactionContext,
): Promise<FileRecord[]> {
  const clientIds = [
    ...new Set(records.map((r) => r.clientId).filter((id): id is string => id !== null)),
  ];
  if (clientIds.length === 0) {
    return [...records];
  }
  const namesById = await customers.findCustomerNamesByIds(scope, clientIds, tx);
  return records.map((r) => ({
    ...r,
    clientName: r.clientId ? (namesById.get(r.clientId) ?? null) : null,
  }));
}

async function hydrateClientName(
  customers: Pick<CustomerRepositoryPort, 'findCustomerNamesByIds'>,
  scope: OfficeRef,
  record: FileRecord,
  tx?: TransactionContext,
): Promise<FileRecord> {
  const [hydrated] = await hydrateClientNames(customers, scope, [record], tx);
  return hydrated ?? record;
}

export class ListFilesUseCase {
  constructor(
    private readonly files: FilesRepositoryPort,
    private readonly customers: Pick<CustomerRepositoryPort, 'findCustomerNamesByIds'>,
  ) {}

  async execute(input: {
    readonly decision: FilesOfficeDecision;
    readonly query: ListFilesQuery;
  }): Promise<FileListDto> {
    const { decision, query } = input;
    const { items, totalItems } = await this.files.listFiles(decision.scope, query);
    const hydrated = await hydrateClientNames(this.customers, decision.scope, items);
    return {
      items: hydrated.map(toFileDto),
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / query.pageSize),
      },
    };
  }
}

export class GetFileUseCase {
  constructor(
    private readonly files: FilesRepositoryPort,
    private readonly customers: Pick<CustomerRepositoryPort, 'findCustomerNamesByIds'>,
  ) {}

  async execute(input: {
    readonly decision: FilesOfficeDecision;
    readonly fileId: string;
  }): Promise<FileDto> {
    const file = await this.files.findFile(input.decision.scope, input.fileId);
    if (!file) {
      throw fileNotFound();
    }
    return toFileDto(await hydrateClientName(this.customers, input.decision.scope, file));
  }
}

export class CreateFileUseCase {
  constructor(private readonly deps: FilesUseCaseDeps) {}

  async execute(input: {
    readonly decision: FilesOfficeDecision;
    readonly request: CreateFileRequest;
  }): Promise<FileDto> {
    const { decision, request } = input;
    const created = await this.deps.unitOfWork.execute(async (tx) => {
      const initialStage = request.stageId
        ? await this.deps.files.findStage(decision.scope, request.stageId, tx)
        : await this.deps.files.findFirstActiveStage(decision.scope, tx);

      if (request.stageId && (!initialStage || initialStage.retiredAt !== null)) {
        throw stageNotFound();
      }
      if (!initialStage) {
        throw new ConflictError(
          'NO_STAGES_CONFIGURED',
          'Configure at least one file stage before creating a file',
        );
      }

      if (request.clientId !== null) {
        await validateActiveClient(this.deps, decision, request.clientId, tx);
      }

      const definitions = await this.deps.fieldDefinitions.listActive(
        decision.scope as OfficeRef,
        'file',
      );
      const validFields = validateCustomFields('file', request.fields, definitions, {
        partial: false,
      });

      const requiredRules = await this.deps.files.listRequiredFields(
        decision.scope,
        initialStage.id,
        tx,
      );
      assertRequiredFieldsFilled(
        validFields,
        requiredRules.map((r) => r.fieldKey),
        definitions,
      );

      const configEntry = await this.deps.moduleConfig.findModuleConfig(
        decision.scope as OfficeRef,
        'ops_files',
        tx,
      );
      const opsFilesConfig = parseModuleConfig('ops_files', configEntry?.config ?? {});
      const numbering = opsFilesConfig.numbering;
      const format = numbering?.format ?? (numbering?.prefix ? '{PREFIX}-{SEQ:4}' : 'FILE-{SEQ:4}');
      const taken = await this.deps.numbering.take(
        decision.scope,
        {
          scope: 'ops_files',
          format,
          resetPeriod: numbering?.resetPeriod ?? 'never',
          prefix: numbering?.prefix,
          isUsed: (candidate) => this.deps.files.isDisplayNumberUsed(decision.scope, candidate, tx),
        },
        tx,
      );

      const membershipId = actorMembershipId(decision);
      const file = await this.deps.files.insertFile(
        {
          ...decision.scope,
          number: taken.seq,
          displayNumber: taken.number,
          title: request.title,
          clientId: request.clientId,
          stageId: initialStage.id,
          fields: validFields,
          createdBy: membershipId,
        },
        tx,
      );

      await this.deps.files.insertStageHistory(
        {
          ...decision.scope,
          fileId: file.id,
          fromStageId: null,
          fromStageName: null,
          toStageId: initialStage.id,
          toStageName: initialStage.name,
          movedBy: membershipId,
          note: null,
          fieldsSnapshot: validFields,
        },
        tx,
      );

      await this.deps.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          scopeType: 'office',
          action: 'office.ops.file.create',
          targetType: 'ops_file',
          targetId: file.id,
          metadata: {
            ...actorAuditMetadata(decision),
            number: file.number,
            displayNumber: file.displayNumber,
            stageId: initialStage.id,
          },
        },
        tx,
      );

      return hydrateClientName(this.deps.customers, decision.scope, file, tx);
    });

    return toFileDto(created);
  }
}

export class UpdateFileUseCase {
  constructor(private readonly deps: FilesUseCaseDeps) {}

  async execute(input: {
    readonly decision: FilesOfficeDecision;
    readonly fileId: string;
    readonly request: UpdateFileRequest;
  }): Promise<FileDto> {
    const { decision, fileId, request } = input;
    const updated = await this.deps.unitOfWork.execute(async (tx) => {
      const existing = await lockFile(this.deps, decision, fileId, tx);
      assertFileOpen(existing);

      if (request.clientId !== undefined && request.clientId !== null) {
        await validateActiveClient(this.deps, decision, request.clientId, tx);
      }

      let nextFields: CustomFieldValues | undefined;
      if (request.fields !== undefined) {
        const definitions = await this.deps.fieldDefinitions.listActive(
          decision.scope as OfficeRef,
          'file',
        );
        const partialValid = validateCustomFields('file', request.fields, definitions, {
          partial: true,
        });
        nextFields = mergeCustomFields(existing.fields as CustomFieldValues, partialValid);
      }

      const saved = await this.deps.files.updateFile(
        decision.scope,
        fileId,
        {
          ...(request.title !== undefined ? { title: request.title } : {}),
          ...(request.clientId !== undefined ? { clientId: request.clientId } : {}),
          ...(nextFields !== undefined ? { fields: nextFields } : {}),
        },
        tx,
      );
      if (!saved) {
        throw fileNotFound();
      }

      await this.deps.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          scopeType: 'office',
          action: 'office.ops.file.update',
          targetType: 'ops_file',
          targetId: saved.id,
          metadata: actorAuditMetadata(decision),
        },
        tx,
      );

      return hydrateClientName(this.deps.customers, decision.scope, saved, tx);
    });

    return toFileDto(updated);
  }
}

export class MoveFileStageUseCase {
  constructor(private readonly deps: FilesUseCaseDeps) {}

  async execute(input: {
    readonly decision: FilesOfficeDecision;
    readonly fileId: string;
    readonly request: MoveFileStageRequest;
  }): Promise<FileDto> {
    const { decision, fileId, request } = input;
    const moved = await this.deps.unitOfWork.execute(async (tx) => {
      const existing = await lockFile(this.deps, decision, fileId, tx);
      assertFileOpen(existing);

      const targetStage = await this.deps.files.findStage(decision.scope, request.toStageId, tx);
      if (!targetStage || targetStage.retiredAt !== null) {
        throw stageNotFound();
      }

      const transitions = await this.deps.files.listTransitions(decision.scope, tx);
      assertTransitionAllowed(existing.stageId, targetStage.id, transitions);

      const definitions = await this.deps.fieldDefinitions.listActive(
        decision.scope as OfficeRef,
        'file',
      );
      let nextFields: CustomFieldValues = existing.fields as CustomFieldValues;
      if (request.fields !== undefined) {
        const partialValid = validateCustomFields('file', request.fields, definitions, {
          partial: true,
        });
        nextFields = mergeCustomFields(nextFields, partialValid);
      }

      const requiredRules = await this.deps.files.listRequiredFields(
        decision.scope,
        targetStage.id,
        tx,
      );
      assertRequiredFieldsFilled(
        nextFields,
        requiredRules.map((r) => r.fieldKey),
        definitions,
      );

      const saved = await this.deps.files.updateFile(
        decision.scope,
        fileId,
        {
          stageId: targetStage.id,
          ...(request.fields !== undefined ? { fields: nextFields } : {}),
        },
        tx,
      );
      if (!saved) {
        throw fileNotFound();
      }

      await this.deps.files.insertStageHistory(
        {
          ...decision.scope,
          fileId: saved.id,
          fromStageId: existing.stageId,
          fromStageName: existing.stageName,
          toStageId: targetStage.id,
          toStageName: targetStage.name,
          movedBy: actorMembershipId(decision),
          note: request.note ?? null,
          fieldsSnapshot: nextFields,
        },
        tx,
      );

      await this.deps.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          scopeType: 'office',
          action: 'office.ops.file.advance_stage',
          targetType: 'ops_file',
          targetId: saved.id,
          metadata: {
            ...actorAuditMetadata(decision),
            fromStageId: existing.stageId,
            toStageId: targetStage.id,
          },
        },
        tx,
      );

      return hydrateClientName(this.deps.customers, decision.scope, saved, tx);
    });

    return toFileDto(moved);
  }
}

export class CompleteFileUseCase {
  constructor(private readonly deps: FilesUseCaseDeps) {}

  async execute(input: {
    readonly decision: FilesOfficeDecision;
    readonly fileId: string;
  }): Promise<FileDto> {
    const { decision, fileId } = input;
    const completed = await this.deps.unitOfWork.execute(async (tx) => {
      const existing = await lockFile(this.deps, decision, fileId, tx);
      assertFileOpen(existing);

      const saved = await this.deps.files.updateFile(
        decision.scope,
        fileId,
        { lifecycle: 'completed', completedAt: new Date() },
        tx,
      );
      if (!saved) {
        throw fileNotFound();
      }

      await this.deps.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          scopeType: 'office',
          action: 'office.ops.file.complete',
          targetType: 'ops_file',
          targetId: saved.id,
          metadata: actorAuditMetadata(decision),
        },
        tx,
      );
      return hydrateClientName(this.deps.customers, decision.scope, saved, tx);
    });
    return toFileDto(completed);
  }
}

export class CancelFileUseCase {
  constructor(private readonly deps: FilesUseCaseDeps) {}

  async execute(input: {
    readonly decision: FilesOfficeDecision;
    readonly fileId: string;
  }): Promise<FileDto> {
    const { decision, fileId } = input;
    const cancelled = await this.deps.unitOfWork.execute(async (tx) => {
      const existing = await lockFile(this.deps, decision, fileId, tx);
      assertFileOpen(existing);

      const saved = await this.deps.files.updateFile(
        decision.scope,
        fileId,
        { lifecycle: 'cancelled', cancelledAt: new Date() },
        tx,
      );
      if (!saved) {
        throw fileNotFound();
      }

      await this.deps.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          scopeType: 'office',
          action: 'office.ops.file.cancel',
          targetType: 'ops_file',
          targetId: saved.id,
          metadata: actorAuditMetadata(decision),
        },
        tx,
      );
      return hydrateClientName(this.deps.customers, decision.scope, saved, tx);
    });
    return toFileDto(cancelled);
  }
}

export class ArchiveFileUseCase {
  constructor(private readonly deps: FilesUseCaseDeps) {}

  async execute(input: {
    readonly decision: FilesOfficeDecision;
    readonly fileId: string;
  }): Promise<FileDto> {
    const { decision, fileId } = input;
    const archived = await this.deps.unitOfWork.execute(async (tx) => {
      const existing = await lockFile(this.deps, decision, fileId, tx);
      assertFileArchivable(existing);

      const saved = await this.deps.files.updateFile(
        decision.scope,
        fileId,
        { archivedAt: new Date() },
        tx,
      );
      if (!saved) {
        throw fileNotFound();
      }

      await this.deps.auditLog.record(
        {
          actorUserId: decision.actorUserId,
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          scopeType: 'office',
          action: 'office.ops.file.archive',
          targetType: 'ops_file',
          targetId: saved.id,
          metadata: actorAuditMetadata(decision),
        },
        tx,
      );
      return hydrateClientName(this.deps.customers, decision.scope, saved, tx);
    });
    return toFileDto(archived);
  }
}

export class ListFileHistoryUseCase {
  constructor(private readonly files: FilesRepositoryPort) {}

  async execute(input: {
    readonly decision: FilesOfficeDecision;
    readonly fileId: string;
  }): Promise<FileStageHistoryListDto> {
    const existing = await this.files.findFile(input.decision.scope, input.fileId);
    if (!existing) {
      throw fileNotFound();
    }
    const entries = await this.files.listStageHistory(input.decision.scope, input.fileId);
    return { items: entries.map(toHistoryEntryDto) };
  }
}
