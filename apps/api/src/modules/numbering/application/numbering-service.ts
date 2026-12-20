import {
  numberFormatNeedsFileNo,
  numberPeriodKey,
  numberResetProblem,
  parseNumberFormat,
  renderNumber,
} from '@qrew/contracts';
import { BadRequestError } from '../../../shared/errors.js';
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

/**
 * Shared numbering for every module that numbers records.
 * Counters are keyed by office, scope and reset period, never by format.
 */
export class NumberingService {
  constructor(private readonly counters: NumberingCounterRepositoryPort) {}

  /** Take the next number inside the caller's transaction. A rollback does not consume it. */
  async take(
    office: NumberingOfficeRef,
    request: NumberingRequest,
    tx: TransactionContext,
  ): Promise<TakenNumber> {
    const { parts, now, periodKey, seedFromScope } = prepare(request);
    const seq = await this.counters.takeNext(office, request.scope, periodKey, seedFromScope, tx);
    return {
      seq,
      periodKey,
      number: renderNumber(parts, { seq, now, prefix: request.prefix, fileNo: request.fileNo }),
    };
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
