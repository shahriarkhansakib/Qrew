import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type {
  FinanceOfficeRef,
  LedgerEntryView,
  LedgerRepositoryPort,
  NewLedgerEntry,
  OfficeCurrencyReaderPort,
} from '../domain/ledger.js';
import { requireOfficeCurrency } from './currency.js';

/**
 * The only writer of ledger entries. Callers hold the client's lock (`ClientDirectoryPort`) in
 * their transaction; the invoice engine posts `charge` and `charge_reversal` through it.
 */
export class LedgerService {
  constructor(
    private readonly ledger: LedgerRepositoryPort,
    private readonly currencies: OfficeCurrencyReaderPort,
  ) {}

  async post(
    tx: TransactionContext,
    office: FinanceOfficeRef,
    entry: NewLedgerEntry,
  ): Promise<LedgerEntryView> {
    const officeCurrency = await requireOfficeCurrency(this.currencies, office, tx);
    const record = await this.ledger.insertEntry(office, entry, tx);
    const balanceAfterMinor = await this.ledger.balanceThrough(office, record, officeCurrency, tx);
    return { ...record, currency: record.currency ?? officeCurrency, balanceAfterMinor };
  }
}
