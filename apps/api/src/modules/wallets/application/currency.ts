import { AppError } from '../../../shared/errors.js';
import type { OfficeCurrencyPort, OfficeRef } from '../domain/wallets.js';

/** The currency of every wallet, expense and requisition of the office. */
export async function requireOfficeCurrency(
  currencies: OfficeCurrencyPort,
  office: OfficeRef,
): Promise<string> {
  const currency = await currencies.findCurrency(office);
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
