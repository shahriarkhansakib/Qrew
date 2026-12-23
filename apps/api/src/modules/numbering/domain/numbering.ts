import type { NumberResetPeriod } from '@qrew/contracts';
import type { TransactionContext } from '../../../shared/unit-of-work.js';

/** The office whose counters are used. Structural so callers pass their own branded ids. */
export interface NumberingOfficeRef {
  readonly tenantId: string;
  readonly officeId: string;
}

/** Counter keys such as `orders` or `invoice_template:<id>:draft`. */
export const NUMBERING_SCOPE_PATTERN = /^[a-z0-9_:-]{1,128}$/i;

/** What to number and how. */
export interface NumberingRequest {
  /** Which counter, e.g. `orders` or `invoice_template:<id>:draft`. */
  readonly scope: string;
  readonly format: string;
  readonly resetPeriod?: NumberResetPeriod | undefined;
  /** Value for `{PREFIX}`. */
  readonly prefix?: string | undefined;
  /** Value for `{FILE_NO}`, resolved by the caller. */
  readonly fileNo?: string | undefined;
  /** The office date the number is for, at midnight UTC; defaults to today. */
  readonly now?: Date | undefined;
  /**
   * Whether a record of this office already has the number. A new reset period starts its own
   * counter, which can print an old number again; `take` then skips past it.
   */
  readonly isUsed?: ((number: string, tx?: TransactionContext) => Promise<boolean>) | undefined;
  /**
   * How many used numbers in a row are stepped over one at a time before jumping past the
   * scope's highest counter. `0` (the default) jumps after the first.
   */
  readonly stepLimit?: number | undefined;
}

export interface TakenNumber {
  readonly seq: number;
  readonly number: string;
  readonly periodKey: string;
}

export interface NumberingCounterRepositoryPort {
  /**
   * Add one to the counter and return it, creating the counter at 1 when new.
   * Runs in the caller's transaction: the row lock lasts until it commits, and a
   * rollback gives the number back. With `seedFromScope`, a new counter starts after
   * the highest counter of the same scope, so leaving a reset period never reuses numbers.
   */
  takeNext(
    office: NumberingOfficeRef,
    scope: string,
    periodKey: string,
    seedFromScope: boolean,
    tx: TransactionContext,
  ): Promise<number>;
  /** Makes `lastNumber` the period's count; with `clearOthers`, drops the scope's other periods. */
  setLast(
    office: NumberingOfficeRef,
    scope: string,
    periodKey: string,
    lastNumber: number,
    clearOthers: boolean,
    tx: TransactionContext,
  ): Promise<void>;
  /** The last number used, without locking. 0 when none. */
  peekLast(
    office: NumberingOfficeRef,
    scope: string,
    periodKey: string,
    seedFromScope: boolean,
    tx?: TransactionContext,
  ): Promise<number>;
}
