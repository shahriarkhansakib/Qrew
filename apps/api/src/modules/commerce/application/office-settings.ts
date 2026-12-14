import { NotFoundError } from '../../../shared/errors.js';
import type { OfficeSettingsRepositoryPort } from '../domain/commerce.js';
import type { OfficeDecision } from './office-modules.js';

export class GetOfficeSettingsUseCase {
  constructor(private readonly officeSettings: OfficeSettingsRepositoryPort) {}

  /** No fallback currency: a client must not label money with a guess. */
  async execute(input: { readonly decision: OfficeDecision }): Promise<{ currency: string }> {
    const currency = await this.officeSettings.findCurrency(input.decision.scope);
    if (!currency) {
      throw new NotFoundError('OFFICE_SETTINGS_NOT_FOUND', 'This office has no commerce settings');
    }
    return { currency };
  }
}
