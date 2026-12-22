# `modules/files` — Agent Guide

Operational files/jobs (`ops_files` module) with office-configured stages, allowed transitions, per-stage required custom fields, and stage transition history.

## What

- [domain/files.ts](domain/files.ts): pure domain records, `FilesRepositoryPort`, `FileLookupPort`, `assertFileLinkValid` (cross-module file + client-match check), and validation helpers (`isFieldValueFilled`, `findMissingRequiredFields`, `assertRequiredFieldsFilled`, `assertFileOpen`, `assertTransitionAllowed`, `assertFileArchivable`).
- [infrastructure/schema.ts](infrastructure/schema.ts): `file_stages`, `file_stage_transitions`, `file_stage_required_fields`, `ops_files`, and `file_stage_history` tables with composite `(tenant_id, office_id)` foreign keys.
- [infrastructure/files-repository.ts](infrastructure/files-repository.ts): `DrizzleFilesRepository` scoping every query and mutation to `(tenantId, officeId)`.
- [application/stages.ts](application/stages.ts): workflow configuration use cases (`GetFileWorkflowUseCase`, `CreateFileStageUseCase`, `UpdateFileStageUseCase`, `ReorderFileStagesUseCase`, `RetireFileStageUseCase`, `ReplaceFileStageTransitionsUseCase`, `SetStageRequiredFieldsUseCase`).
- [application/files.ts](application/files.ts): file CRUD, `NumberingService` integration, stage moves, `complete`, `cancel`, `archive`, and `ListFileHistoryUseCase`.
- [http/routes.ts](http/routes.ts): OpenAPI routes under `/api/v1/tenants/{tenantId}/offices/{officeId}/files` and `/modules/ops_files/*`, gated by `office.ops.file.*` permissions, which need the `ops_files` module.
- [http/platform-stage-routes.ts](http/platform-stage-routes.ts): platform setup mirror of `/modules/ops_files/*` under `/api/v1/platform/tenants/{tenantId}/offices/{officeId}/modules/ops_files/*`, gated by `PLATFORM_OFFICE_MODULE_READ`/`UPDATE` and `requireGrantedModule('ops_files')`.

## How

- All mutations run inside `UnitOfWorkPort.execute` and write `audit_logs` in the same transaction.
- File numbers are taken via `NumberingService.take` (`scope: 'ops_files'`), reading `ops_files.numbering` from office module config and defaulting to `FILE-{SEQ:4}` with `resetPeriod: 'never'`.
- `MoveFileStageUseCase` locks the file (`FOR UPDATE`), verifies `lifecycle === 'open'` and `archivedAt === null`, checks that `(fromStageId, toStageId)` is in `file_stage_transitions`, merges optional `fields` (`partial: true`), verifies all `file_stage_required_fields` for `toStageId` are filled, and records `file_stage_history` with snapshotted stage names and `fieldsSnapshot`.
- `listFiles` hides archived files (`archivedAt IS NOT NULL`) by default unless `lifecycle=archived` or `includeArchived=true`.

## Why

- Snapshotting `fromStageName`, `toStageName`, and `fieldsSnapshot` on `file_stage_history` keeps history readable even if stages are later renamed, reordered, or retired, or if required fields are added later.
- Reordering stages updates `position` only and never mutates `ops_files` or `file_stage_history`.
- Soft-retiring a stage (`retired_at`) is blocked (`409 STAGE_IN_USE`) while open files remain in that stage, and cleans up transitions referencing the retired stage.
