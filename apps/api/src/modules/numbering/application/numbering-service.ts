import {
  type NumberResetPeriod,
  numberFormatNeedsFileNo,
  numberPeriodKey,
  numberResetProblem,
  parseNumberFormat,
  renderNumber,
} from '@qrew/contracts';
import { BadRequestError, ConflictError } from '../../../shared/errors.js';
import { getTodayDateString } from '../../../shared/timezone.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import {
  NUMBERING_SCOPE_PATTERN,
  type NumberingCounterRepositoryPort,
  type NumberingOfficeRef,
  type NumberingRequest,
  type TakenNumber,
} from '../domain/numbering.js';

/** Today in office time, as the date parts and the period key are read from it. */
const officeDate = () => new Date(`${getTodayDateString()}T00:00:00Z`);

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
  const now = request.now ?? officeDate();
  return {
    parts: parsed.parts,
    now,
    periodKey: numberPeriodKey(resetPeriod, now),
    seedFromScope: resetPeriod === 'never',
  };
}

const numbersTaken = () =>
  new ConflictError(
    'NUMBERS_TAKEN',
    'The next numbers are already used; change the prefix or number format',
  );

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
        seedFromScope || attempt > (request.stepLimit ?? 0),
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
    throw numbersTaken();
  }

  /**
   * What `take` would give now, used numbers skipped. It is not reserved: another take may get
   * it first.
   */
  async previewNext(
    office: NumberingOfficeRef,
    request: NumberingRequest,
    tx?: TransactionContext,
  ): Promise<TakenNumber> {
    const { parts, now, periodKey, seedFromScope } = prepare(request);
    let last = await this.counters.peekLast(office, request.scope, periodKey, seedFromScope, tx);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      /* Past the step limit, jump where `take` would. */
      if (!seedFromScope && attempt === (request.stepLimit ?? 0) + 1) {
        const highest = await this.counters.peekLast(office, request.scope, periodKey, true, tx);
        last = Math.max(last, highest);
      }
      const seq = last + 1;
      const number = renderNumber(parts, {
        seq,
        now,
        prefix: request.prefix,
        fileNo: request.fileNo,
      });
      if (!(await request.isUsed?.(number, tx))) return { seq, periodKey, number };
      last = seq;
    }
    throw numbersTaken();
  }

  /** The `{SEQ}` the next take of today's period would try first. */
  async nextSequence(
    office: NumberingOfficeRef,
    scope: string,
    resetPeriod: NumberResetPeriod,
    tx?: TransactionContext,
  ): Promise<number> {
    const periodKey = numberPeriodKey(resetPeriod, officeDate());
    const seed = resetPeriod === 'never';
    return (await this.counters.peekLast(office, scope, periodKey, seed, tx)) + 1;
  }

  /** Makes `next` the `{SEQ}` of the next take in today's period. */
  async setNextSequence(
    office: NumberingOfficeRef,
    scope: string,
    resetPeriod: NumberResetPeriod,
    next: number,
    tx: TransactionContext,
  ): Promise<void> {
    const periodKey = numberPeriodKey(resetPeriod, officeDate());
    /* A `never` counter continues from the highest of the scope, so the others have to go. */
    const clearOthers = resetPeriod === 'never';
    await this.counters.setLast(office, scope, periodKey, next - 1, clearOthers, tx);
  }
}
