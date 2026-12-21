import {
  numberFormatNeedsFileNo,
  numberPeriodKey,
  numberResetProblem,
  parseNumberFormat,
  renderNumber,
} from '@qrew/contracts';
import { BadRequestError, ConflictError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import {
  NUMBERING_SCOPE_PATTERN,
  type NumberingCounterRepositoryPort,
  type NumberingOfficeRef,
  type NumberingRequest,
  type TakenNumber,
} from '../domain/numbering.js';

/** `scope` must come from trusted code (e.g. `invoice_template:<uuid>:draft`), never raw input. */
function prepare(request: NumberingRequest) {
  if (!NUMBERING_SCOPE_PATTERN.test(request.scope)) {
    throw new Error(`Invalid numbering scope: ${request.scope}`);
  }
  const parsed = parseNumberFormat(request.format);
  if (!parsed.ok) {
    throw new BadRequestError('INVALID_NUMBER_FORMAT', parsed.error);
  }
  if (numberFormatNeedsFileNo(parsed.parts) && !request.fileNo) {
    throw new BadRequestError('NUMBER_FILE_NO_REQUIRED', 'This format needs a file number');
  }
  const resetPeriod = request.resetPeriod ?? 'never';
  const resetProblem = numberResetProblem(parsed.parts, resetPeriod);
  if (resetProblem) {
    throw new BadRequestError('INVALID_NUMBER_FORMAT', resetProblem);
  }
  const now = request.now ?? new Date();
  return {
    parts: parsed.parts,
    now,
    periodKey: numberPeriodKey(resetPeriod, now),
    seedFromScope: resetPeriod === 'never',
  };
}

/** Two queries per skipped number, so the search has to stop somewhere. */
const MAX_ATTEMPTS = 1000;

/**
 * Shared numbering for every module that numbers records.
 * Counters are keyed by office, scope and reset period, never by format.
 */
export class NumberingService {
  constructor(private readonly counters: NumberingCounterRepositoryPort) {}

  /**
   * Take the next number inside the caller's transaction. A rollback does not consume it, so a
   * number that cannot be saved would come back forever: pass `isUsed` to skip used ones. After the
   * first used number the counter jumps past the scope's highest one.
   */
  async take(
    office: NumberingOfficeRef,
    request: NumberingRequest,
    tx: TransactionContext,
  ): Promise<TakenNumber> {
    const { parts, now, periodKey, seedFromScope } = prepare(request);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const seq = await this.counters.takeNext(
        office,
        request.scope,
        periodKey,
        seedFromScope || attempt > 0,
        tx,
      );
      const number = renderNumber(parts, {
        seq,
        now,
        prefix: request.prefix,
        fileNo: request.fileNo,
      });
      if (!(await request.isUsed?.(number, tx))) return { seq, periodKey, number };
    }
    throw new ConflictError(
      'NUMBERS_TAKEN',
      'The next numbers are already used; change the prefix or number format',
    );
  }

  /** What the next number would be. It is not reserved: another take may get it first. */
  async previewNext(
    office: NumberingOfficeRef,
    request: NumberingRequest,
    tx?: TransactionContext,
  ): Promise<TakenNumber> {
    const { parts, now, periodKey, seedFromScope } = prepare(request);
    const last = await this.counters.peekLast(office, request.scope, periodKey, seedFromScope, tx);
    const seq = last + 1;
    return {
      seq,
      periodKey,
      number: renderNumber(parts, { seq, now, prefix: request.prefix, fileNo: request.fileNo }),
    };
  }
}
