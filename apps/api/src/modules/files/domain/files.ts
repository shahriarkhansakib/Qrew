import type { FileLifecycle, FileLifecycleFilter } from '@qrew/contracts';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';

export interface FilesOfficeRef {
  readonly tenantId: string;
  readonly officeId: string;
}

export interface FileStageRecord extends FilesOfficeRef {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly color: string | null;
  readonly position: number;
  readonly retiredAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface FileStageTransitionRecord extends FilesOfficeRef {
  readonly id: string;
  readonly fromStageId: string;
  readonly toStageId: string;
  readonly createdAt: Date;
}

export interface FileStageRequiredFieldRecord extends FilesOfficeRef {
  readonly id: string;
  readonly stageId: string;
  readonly fieldKey: string;
  readonly createdAt: Date;
}

export interface FileRecord extends FilesOfficeRef {
  readonly id: string;
  readonly number: number;
  readonly displayNumber: string;
  readonly title: string;
  readonly clientId: string | null;
  readonly clientName: string | null;
  readonly stageId: string;
  readonly stageName: string;
  readonly lifecycle: FileLifecycle;
  readonly fields: Record<string, unknown>;
  readonly createdBy: string | null;
  readonly completedAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly archivedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface FileStageHistoryRecord extends FilesOfficeRef {
  readonly id: string;
  readonly fileId: string;
  readonly fromStageId: string | null;
  readonly fromStageName: string | null;
  readonly toStageId: string;
  readonly toStageName: string;
  readonly movedBy: string | null;
  readonly note: string | null;
  readonly fieldsSnapshot: Record<string, unknown>;
  readonly movedAt: Date;
}

export interface ListFilesQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly stageId?: string;
  readonly lifecycle?: FileLifecycleFilter;
  readonly includeArchived: boolean;
  readonly clientId?: string;
  readonly search?: string;
}

export interface RequiredFieldDefinitionLike {
  readonly key: string;
  readonly label: string;
}

export interface MissingRequiredField {
  readonly key: string;
  readonly label: string;
}

export interface FilesRepositoryPort {
  listActiveStages(
    office: FilesOfficeRef,
    tx?: TransactionContext,
  ): Promise<readonly FileStageRecord[]>;
  findStage(
    office: FilesOfficeRef,
    stageId: string,
    tx?: TransactionContext,
  ): Promise<FileStageRecord | null>;
  findFirstActiveStage(
    office: FilesOfficeRef,
    tx?: TransactionContext,
  ): Promise<FileStageRecord | null>;
  nextStagePosition(office: FilesOfficeRef, tx: TransactionContext): Promise<number>;
  insertStage(
    input: FilesOfficeRef & {
      readonly key: string;
      readonly name: string;
      readonly color: string | null;
      readonly position: number;
    },
    tx: TransactionContext,
  ): Promise<FileStageRecord>;
  updateStage(
    office: FilesOfficeRef,
    stageId: string,
    changes: { readonly name?: string; readonly color?: string | null },
    tx: TransactionContext,
  ): Promise<FileStageRecord | null>;
  reorderStages(
    office: FilesOfficeRef,
    stageIds: readonly string[],
    tx: TransactionContext,
  ): Promise<void>;
  countOpenFilesInStage(
    office: FilesOfficeRef,
    stageId: string,
    tx: TransactionContext,
  ): Promise<number>;
  retireStage(
    office: FilesOfficeRef,
    stageId: string,
    retiredAt: Date,
    tx: TransactionContext,
  ): Promise<FileStageRecord | null>;

  listTransitions(
    office: FilesOfficeRef,
    tx?: TransactionContext,
  ): Promise<readonly FileStageTransitionRecord[]>;
  hasTransition(
    office: FilesOfficeRef,
    fromStageId: string,
    toStageId: string,
    tx: TransactionContext,
  ): Promise<boolean>;
  replaceTransitions(
    office: FilesOfficeRef,
    transitions: readonly { readonly fromStageId: string; readonly toStageId: string }[],
    tx: TransactionContext,
  ): Promise<readonly FileStageTransitionRecord[]>;
  deleteTransitionsForStage(
    office: FilesOfficeRef,
    stageId: string,
    tx: TransactionContext,
  ): Promise<void>;

  listRequiredFields(
    office: FilesOfficeRef,
    stageId?: string,
    tx?: TransactionContext,
  ): Promise<readonly FileStageRequiredFieldRecord[]>;
  replaceStageRequiredFields(
    office: FilesOfficeRef,
    stageId: string,
    fieldKeys: readonly string[],
    tx: TransactionContext,
  ): Promise<readonly FileStageRequiredFieldRecord[]>;

  listFiles(
    office: FilesOfficeRef,
    query: ListFilesQuery,
  ): Promise<{ readonly items: readonly FileRecord[]; readonly totalItems: number }>;
  /** Those of the ids that are files of this office, without row locks. */
  findFilesByIds(office: FilesOfficeRef, ids: readonly string[]): Promise<readonly FileRecord[]>;
  findFile(
    office: FilesOfficeRef,
    fileId: string,
    tx?: TransactionContext,
  ): Promise<FileRecord | null>;
  /** Whether a file of this office already has the number. */
  isDisplayNumberUsed(
    office: FilesOfficeRef,
    number: string,
    tx: TransactionContext,
  ): Promise<boolean>;
  insertFile(
    input: FilesOfficeRef & {
      readonly number: number;
      readonly displayNumber: string;
      readonly title: string;
      readonly clientId: string | null;
      readonly stageId: string;
      readonly fields: Record<string, unknown>;
      readonly createdBy: string | null;
    },
    tx: TransactionContext,
  ): Promise<FileRecord>;
  updateFile(
    office: FilesOfficeRef,
    fileId: string,
    changes: {
      readonly title?: string;
      readonly clientId?: string | null;
      readonly stageId?: string;
      readonly lifecycle?: FileLifecycle;
      readonly fields?: Record<string, unknown>;
      readonly completedAt?: Date | null;
      readonly cancelledAt?: Date | null;
      readonly archivedAt?: Date | null;
    },
    tx: TransactionContext,
  ): Promise<FileRecord | null>;

  insertStageHistory(
    input: FilesOfficeRef & {
      readonly fileId: string;
      readonly fromStageId: string | null;
      readonly fromStageName: string | null;
      readonly toStageId: string;
      readonly toStageName: string;
      readonly movedBy: string | null;
      readonly note: string | null;
      readonly fieldsSnapshot: Record<string, unknown>;
    },
    tx: TransactionContext,
  ): Promise<FileStageHistoryRecord>;
  listStageHistory(
    office: FilesOfficeRef,
    fileId: string,
  ): Promise<readonly FileStageHistoryRecord[]>;
}

export type FileLookupPort = Pick<FilesRepositoryPort, 'findFile'>;

/**
 * Verifies that `fileId` belongs to `office` (404 `FILE_NOT_FOUND` otherwise) and,
 * when `expectedClientId` is given, that the file is linked to that exact client
 * (422 `FILE_CLIENT_MISMATCH` otherwise, including when the file has no client).
 */
export async function assertFileLinkValid(
  files: FileLookupPort,
  office: FilesOfficeRef,
  input: { readonly fileId: string; readonly expectedClientId?: string | null },
  tx?: TransactionContext,
): Promise<FileRecord> {
  const file = await files.findFile(office, input.fileId, tx);
  if (!file) {
    throw new NotFoundError('FILE_NOT_FOUND', 'File was not found in this office');
  }
  if (
    input.expectedClientId !== undefined &&
    input.expectedClientId !== null &&
    file.clientId !== input.expectedClientId
  ) {
    throw new AppError({
      code: 'FILE_CLIENT_MISMATCH',
      message: 'The linked file does not belong to this client',
      statusCode: 422,
      details: [
        {
          field: 'fileId',
          message: 'The linked file does not belong to this client',
          code: 'FILE_CLIENT_MISMATCH',
        },
      ],
      exposeMessage: true,
    });
  }
  return file;
}

/** False for missing, null, blank string, or empty array. `false` and `0` count as filled. */
export function isFieldValueFilled(value: unknown): boolean {
  if (value === undefined || value === null) {
    return false;
  }
  if (typeof value === 'string') {
    return value.trim().length > 0;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  return true;
}

export function findMissingRequiredFields(
  fields: Readonly<Record<string, unknown>>,
  requiredFieldKeys: readonly string[],
  definitions: readonly RequiredFieldDefinitionLike[],
): MissingRequiredField[] {
  const labelByKey = new Map(definitions.map((d) => [d.key, d.label]));
  const missing: MissingRequiredField[] = [];
  for (const key of requiredFieldKeys) {
    if (!isFieldValueFilled(fields[key])) {
      missing.push({ key, label: labelByKey.get(key) ?? key });
    }
  }
  return missing;
}

export function assertRequiredFieldsFilled(
  fields: Readonly<Record<string, unknown>>,
  requiredFieldKeys: readonly string[],
  definitions: readonly RequiredFieldDefinitionLike[],
): void {
  const missing = findMissingRequiredFields(fields, requiredFieldKeys, definitions);
  if (missing.length === 0) {
    return;
  }
  const names = missing.map((m) => m.key).join(', ');
  throw new ValidationError(
    `Missing required fields for stage: ${names}`,
    missing.map((m) => ({
      field: m.key,
      message: `${m.label} (${m.key}) is required for this stage`,
      code: 'REQUIRED_FOR_STAGE',
    })),
  );
}

export function assertFileOpen(file: Pick<FileRecord, 'lifecycle' | 'archivedAt'>): void {
  if (file.archivedAt !== null) {
    throw new ConflictError('RECORD_ARCHIVED', 'Archived files cannot be modified');
  }
  if (file.lifecycle !== 'open') {
    throw new ConflictError(
      'FILE_NOT_OPEN',
      `Cannot perform this action on a ${file.lifecycle} file`,
    );
  }
}

export function assertTransitionAllowed(
  fromStageId: string,
  toStageId: string,
  allowedTransitions: readonly Pick<FileStageTransitionRecord, 'fromStageId' | 'toStageId'>[],
): void {
  if (fromStageId === toStageId) {
    throw new ConflictError('INVALID_STAGE_TRANSITION', 'File is already in the target stage');
  }
  const allowed = allowedTransitions.some(
    (t) => t.fromStageId === fromStageId && t.toStageId === toStageId,
  );
  if (!allowed) {
    throw new ConflictError(
      'INVALID_STAGE_TRANSITION',
      'Transition between the current stage and target stage is not allowed',
    );
  }
}

export function assertFileArchivable(file: Pick<FileRecord, 'lifecycle' | 'archivedAt'>): void {
  if (file.archivedAt !== null) {
    throw new ConflictError('RECORD_ARCHIVED', 'File is already archived');
  }
  if (file.lifecycle === 'open') {
    throw new ConflictError(
      'INVALID_LIFECYCLE_TRANSITION',
      'Only completed or cancelled files can be archived',
    );
  }
}
