import { AppError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { FinanceOfficeRef, OfficeCurrencyReaderPort } from '../domain/ledger.js';

/** With `lock`, the office currency cannot be relabelled until the transaction ends. */
export async function requireOfficeCurrency(
  currencies: OfficeCurrencyReaderPort,
  office: FinanceOfficeRef,
  tx?: TransactionContext,
  lock?: 'lock',
): Promise<string> {
  const currency =
    lock && tx
      ? await currencies.lockCurrencyForRead(office, tx)
      : await currencies.findCurrency(office, tx);
  if (!currency) {
    throw new AppError({
      code: 'OFFICE_SETTINGS_NOT_FOUND',
      message: 'Office settings were not found',
      statusCode: 404,
      exposeMessage: true,
    });
  }
  return currency;
}

/** An office-currency amount is stored without a code, so a relabel moves it. */
export function storedCurrency(
  requested: string | undefined,
  officeCurrency: string,
): string | null {
  return requested && requested !== officeCurrency ? requested : null;
}
