import type {
  FileDto,
  FileStageDto,
  FileStageHistoryEntryDto,
  FileStageRequiredFieldDto,
  FileStageTransitionDto,
} from '@qrew/contracts';
import type { AuthorizationDecision, OfficeId, TenantId } from '../../authz/index.js';
import type {
  FileRecord,
  FileStageHistoryRecord,
  FileStageRecord,
  FileStageRequiredFieldRecord,
  FileStageTransitionRecord,
} from '../domain/files.js';

export type FilesOfficeDecision = AuthorizationDecision<{
  readonly kind: 'office';
  readonly tenantId: TenantId;
  readonly officeId: OfficeId;
}>;

export type FileStagesActor =
  | FilesOfficeDecision
  | {
      readonly scopeType: 'platform';
      readonly actorUserId: string;
      readonly actorMembershipId: null;
      readonly scope: { readonly tenantId: TenantId; readonly officeId: OfficeId };
    };

export function actorScopeType(decision: FileStagesActor): 'office' | 'platform' {
  return 'scopeType' in decision ? decision.scopeType : 'office';
}

export function actorMembershipId(decision: FilesOfficeDecision): string | null {
  return decision.actorMembershipId;
}

export function actorAuditMetadata(decision: FileStagesActor): Record<string, unknown> {
  if ('scopeType' in decision) {
    return {};
  }
  return {
    actorKind: decision.actorKind,
    actorMembershipId: decision.actorMembershipId,
  };
}

export function toStageDto(stage: FileStageRecord): FileStageDto {
  return {
    id: stage.id,
    tenantId: stage.tenantId,
    officeId: stage.officeId,
    key: stage.key,
    name: stage.name,
    color: stage.color,
    position: stage.position,
    retiredAt: stage.retiredAt?.toISOString() ?? null,
    createdAt: stage.createdAt.toISOString(),
    updatedAt: stage.updatedAt.toISOString(),
  };
}

export function toTransitionDto(t: FileStageTransitionRecord): FileStageTransitionDto {
  return {
    id: t.id,
    fromStageId: t.fromStageId,
    toStageId: t.toStageId,
    createdAt: t.createdAt.toISOString(),
  };
}

export function toRequiredFieldDto(r: FileStageRequiredFieldRecord): FileStageRequiredFieldDto {
  return {
    id: r.id,
    stageId: r.stageId,
    fieldKey: r.fieldKey,
    createdAt: r.createdAt.toISOString(),
  };
}

export function toFileDto(file: FileRecord): FileDto {
  return {
    id: file.id,
    tenantId: file.tenantId,
    officeId: file.officeId,
    number: file.number,
    displayNumber: file.displayNumber,
    title: file.title,
    clientId: file.clientId,
    clientName: file.clientName,
    stageId: file.stageId,
    stageName: file.stageName,
    lifecycle: file.lifecycle,
    fields: file.fields,
    createdBy: file.createdBy,
    completedAt: file.completedAt?.toISOString() ?? null,
    cancelledAt: file.cancelledAt?.toISOString() ?? null,
    archivedAt: file.archivedAt?.toISOString() ?? null,
    createdAt: file.createdAt.toISOString(),
    updatedAt: file.updatedAt.toISOString(),
  };
}

export function toHistoryEntryDto(entry: FileStageHistoryRecord): FileStageHistoryEntryDto {
  return {
    id: entry.id,
    fileId: entry.fileId,
    fromStageId: entry.fromStageId,
    fromStageName: entry.fromStageName,
    toStageId: entry.toStageId,
    toStageName: entry.toStageName,
    movedBy: entry.movedBy,
    note: entry.note,
    fieldsSnapshot: entry.fieldsSnapshot,
    movedAt: entry.movedAt.toISOString(),
  };
}
