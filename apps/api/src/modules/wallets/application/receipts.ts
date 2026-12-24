import {
  type ConfirmReceiptRequest,
  type CreateReceiptUploadRequest,
  MAX_EXPENSE_RECEIPTS,
  MAX_RECEIPT_BYTES,
  type ReceiptContentType,
  ReceiptContentTypeSchema,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, PayloadTooLargeError } from '../../../shared/errors.js';
import { generateId } from '../../../shared/id.js';
import type { PrivateObjectStoragePort } from '../../../shared/object-storage-port.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import { type ExpenseRepositoryPort, expenseNotFound } from '../domain/expenses.js';
import {
  detectContentType,
  parseUploadKey,
  RECEIPT_URL_TTL_SECONDS,
  type ReceiptRecord,
  type ReceiptRepositoryPort,
  receiptAlreadyAdded,
  receiptKey,
  receiptNotFound,
  receiptRejected,
  receiptsNotConfigured,
  SIGNATURE_BYTES,
  uploadKey,
} from '../domain/receipts.js';
import type { OfficeDecision } from './decision.js';
import { findVisibleExpense, type VisibilityDeps } from './visibility.js';

export interface ReceiptUseCaseDeps extends VisibilityDeps {
  readonly expenses: ExpenseRepositoryPort;
  readonly receipts: ReceiptRepositoryPort;
  readonly storage: PrivateObjectStoragePort | null;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
  readonly logger: { warn(details: object, message: string): void };
}

interface ExpenseInput {
  readonly decision: OfficeDecision;
  readonly expenseId: string;
}

const tooLarge = () => new PayloadTooLargeError('A receipt can be at most 10 MB');

function requireStorage({ storage }: ReceiptUseCaseDeps): PrivateObjectStoragePort {
  if (!storage) {
    throw receiptsNotConfigured();
  }
  return storage;
}

/**
 * A voided expense keeps its receipts as they were. Without `tx` this also checks that the actor
 * may see the expense; with it, it only locks the row, so check once before the transaction.
 */
async function assertOpenExpense(
  deps: ReceiptUseCaseDeps,
  { decision, expenseId }: ExpenseInput,
  tx?: TransactionContext,
): Promise<void> {
  const expense = tx
    ? await deps.expenses.findExpense(decision.scope, expenseId, tx)
    : await findVisibleExpense(deps, decision, expenseId);
  if (!expense) {
    throw expenseNotFound();
  }
  if (expense.status === 'voided') {
    throw new ConflictError('EXPENSE_VOIDED', 'The receipts of a voided expense cannot be changed');
  }
}

function assertBelowLimit(receipts: readonly ReceiptRecord[]): void {
  if (receipts.length >= MAX_EXPENSE_RECEIPTS) {
    throw new ConflictError(
      'RECEIPT_LIMIT_REACHED',
      `An expense can have at most ${MAX_EXPENSE_RECEIPTS} receipts`,
    );
  }
}

/** An object left behind is unreferenced and private, so a failed removal is only logged. */
async function discard(
  deps: ReceiptUseCaseDeps,
  storage: PrivateObjectStoragePort,
  storageKey: string,
): Promise<void> {
  try {
    await storage.delete(storageKey);
  } catch (error) {
    deps.logger.warn({ storageKey, err: error }, 'expense_receipt_object_delete_failed');
  }
}

function recordAudit(
  deps: ReceiptUseCaseDeps,
  decision: OfficeDecision,
  action: 'added' | 'deleted',
  receipt: ReceiptRecord,
  tx: TransactionContext,
): Promise<void> {
  const { id, expenseId, contentType, bytes, storageKey } = receipt;
  return deps.auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId: decision.scope.tenantId,
      officeId: decision.scope.officeId,
      scopeType: 'office',
      action: `office.expense.receipt.${action}`,
      targetType: 'expense_receipt',
      targetId: id,
      metadata: {
        actorMembershipId: decision.actorMembershipId,
        expenseId,
        contentType,
        bytes,
        storageKey,
      },
    },
    tx,
  );
}

export class RequestReceiptUploadUseCase {
  constructor(private readonly deps: ReceiptUseCaseDeps) {}

  /** Stores nothing: the receipt exists once the upload is confirmed. */
  async execute(input: ExpenseInput & { readonly upload: CreateReceiptUploadRequest }) {
    const storage = requireStorage(this.deps);
    const { decision, expenseId, upload } = input;
    await assertOpenExpense(this.deps, input);
    const parsed = ReceiptContentTypeSchema.safeParse(upload.contentType);
    if (!parsed.success) {
      throw receiptRejected(
        'RECEIPT_TYPE_UNSUPPORTED',
        'A receipt is a JPEG, PNG or WebP image, or a PDF',
        415,
      );
    }
    if (upload.bytes > MAX_RECEIPT_BYTES) {
      throw tooLarge();
    }
    assertBelowLimit(await this.deps.receipts.listByExpense(decision.scope, expenseId));

    const storageKey = uploadKey(decision.scope, expenseId, generateId(), parsed.data);
    const expiresAt = new Date(Date.now() + RECEIPT_URL_TTL_SECONDS * 1000);
    const uploadUrl = await storage.presignPut({
      key: storageKey,
      contentType: parsed.data,
      bytes: upload.bytes,
      expiresInSeconds: RECEIPT_URL_TTL_SECONDS,
    });
    return { uploadUrl, storageKey, expiresAt };
  }
}

export class ConfirmReceiptUseCase {
  constructor(private readonly deps: ReceiptUseCaseDeps) {}

  /**
   * The upload URL can still overwrite the uploaded object, so the file is copied first and
   * the copy is what gets checked and kept.
   */
  async execute(
    input: ExpenseInput & { readonly receipt: ConfirmReceiptRequest },
  ): Promise<ReceiptRecord> {
    const storage = requireStorage(this.deps);
    const { decision, expenseId } = input;
    const { storageKey } = input.receipt;
    await assertOpenExpense(this.deps, input);
    const upload = parseUploadKey(storageKey, decision.scope, expenseId);
    if (!upload) {
      throw receiptRejected(
        'RECEIPT_KEY_INVALID',
        'The storage key was not issued for this expense',
      );
    }
    // The receipt takes the upload's id, so a repeated confirm is recognised.
    if (await this.deps.receipts.find(decision.scope, expenseId, upload.id)) {
      throw receiptAlreadyAdded();
    }
    if (!(await storage.head(storageKey))) {
      throw receiptRejected('RECEIPT_NOT_UPLOADED', 'Upload the file before confirming it');
    }

    // A fresh key per attempt: two confirms at once never write over each other's copy.
    const keptKey = receiptKey(decision.scope, expenseId, generateId(), upload.contentType);
    await this.keep(storage, input, upload, keptKey);
    let created: ReceiptRecord;
    try {
      const bytes = await this.checkFile(storage, keptKey, upload.contentType);
      created = await this.deps.unitOfWork.execute(async (tx) => {
        await assertOpenExpense(this.deps, input, tx);
        const existing = await this.deps.receipts.listByExpense(decision.scope, expenseId, tx);
        if (existing.some((other) => other.id === upload.id)) {
          throw receiptAlreadyAdded();
        }
        assertBelowLimit(existing);
        const receipt = await this.deps.receipts.insert(
          decision.scope,
          {
            id: upload.id,
            expenseId,
            storageKey: keptKey,
            contentType: upload.contentType,
            bytes,
            uploadedBy: decision.actorMembershipId,
          },
          tx,
        );
        await recordAudit(this.deps, decision, 'added', receipt, tx);
        return receipt;
      });
    } catch (error) {
      await this.discardUnlessStored(storage, input, upload.id, keptKey);
      throw error;
    }
    await discard(this.deps, storage, storageKey);
    return created;
  }

  /** Copies the upload to its kept key. */
  private async keep(
    storage: PrivateObjectStoragePort,
    { decision, expenseId, receipt }: ExpenseInput & { readonly receipt: ConfirmReceiptRequest },
    upload: { readonly id: string; readonly contentType: ReceiptContentType },
    keptKey: string,
  ): Promise<void> {
    try {
      await storage.copy(receipt.storageKey, keptKey, upload.contentType);
    } catch (error) {
      // Another confirm of this upload may have finished and removed the source meanwhile.
      if (await this.deps.receipts.find(decision.scope, expenseId, upload.id)) {
        throw receiptAlreadyAdded();
      }
      throw error;
    }
  }

  /**
   * A failed commit can still have reached the database, so the copy is removed only when no
   * row points at it.
   */
  private async discardUnlessStored(
    storage: PrivateObjectStoragePort,
    { decision, expenseId }: ExpenseInput,
    receiptId: string,
    keptKey: string,
  ): Promise<void> {
    try {
      const stored = await this.deps.receipts.find(decision.scope, expenseId, receiptId);
      if (stored?.storageKey !== keptKey) {
        await discard(this.deps, storage, keptKey);
      }
    } catch (error) {
      this.deps.logger.warn({ storageKey: keptKey, err: error }, 'expense_receipt_copy_kept');
    }
  }

  /** The size of a stored file that is what it claims to be. */
  private async checkFile(
    storage: PrivateObjectStoragePort,
    key: string,
    contentType: ReceiptContentType,
  ): Promise<number> {
    const object = await storage.head(key);
    if (!object || !(object.bytes > 0)) {
      throw receiptRejected('RECEIPT_CONTENT_MISMATCH', 'The uploaded file is empty');
    }
    if (object.bytes > MAX_RECEIPT_BYTES) {
      throw tooLarge();
    }
    const start = await storage.readStart(key, SIGNATURE_BYTES);
    if (object.contentType !== contentType || !start || detectContentType(start) !== contentType) {
      throw receiptRejected(
        'RECEIPT_CONTENT_MISMATCH',
        'The file is not of the type it was uploaded as',
      );
    }
    return object.bytes;
  }
}

export class ListReceiptsUseCase {
  constructor(private readonly deps: ReceiptUseCaseDeps) {}

  async execute(input: ExpenseInput): Promise<readonly ReceiptRecord[]> {
    requireStorage(this.deps);
    await findVisibleExpense(this.deps, input.decision, input.expenseId);
    return this.deps.receipts.listByExpense(input.decision.scope, input.expenseId);
  }
}

export class GetReceiptLinkUseCase {
  constructor(private readonly deps: ReceiptUseCaseDeps) {}

  async execute({ decision, expenseId, receiptId }: ExpenseInput & { readonly receiptId: string }) {
    const storage = requireStorage(this.deps);
    await findVisibleExpense(this.deps, decision, expenseId);
    const receipt = await this.deps.receipts.find(decision.scope, expenseId, receiptId);
    if (!receipt) {
      throw receiptNotFound();
    }
    const expiresAt = new Date(Date.now() + RECEIPT_URL_TTL_SECONDS * 1000);
    const url = await storage.presignGet({
      key: receipt.storageKey,
      expiresInSeconds: RECEIPT_URL_TTL_SECONDS,
    });
    return { url, expiresAt };
  }
}

export class DeleteReceiptUseCase {
  constructor(private readonly deps: ReceiptUseCaseDeps) {}

  /** Removes the row, then the object. */
  async execute(input: ExpenseInput & { readonly receiptId: string }): Promise<void> {
    const storage = requireStorage(this.deps);
    const { decision, expenseId, receiptId } = input;
    await findVisibleExpense(this.deps, decision, expenseId);
    const storageKey = await this.deps.unitOfWork.execute(async (tx) => {
      await assertOpenExpense(this.deps, input, tx);
      const receipt = await this.deps.receipts.find(decision.scope, expenseId, receiptId, tx);
      if (!receipt) {
        throw receiptNotFound();
      }
      await this.deps.receipts.delete(decision.scope, receiptId, tx);
      await recordAudit(this.deps, decision, 'deleted', receipt, tx);
      return receipt.storageKey;
    });
    await discard(this.deps, storage, storageKey);
  }
}
