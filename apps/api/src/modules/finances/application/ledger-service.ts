import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type {
  FinanceOfficeRef,
  LedgerEntryView,
  LedgerRepositoryPort,
  NewLedgerEntry,
} from '../domain/ledger.js';

/**
 * The only writer of ledger entries. Callers hold the client's lock (`ClientDirectoryPort`) in
 * their transaction; the invoice engine posts `charge` and `charge_reversal` through it.
 */
export class LedgerService {
  constructor(private readonly ledger: LedgerRepositoryPort) {}

  async post(
    tx: TransactionContext,
    office: FinanceOfficeRef,
    entry: NewLedgerEntry,
  ): Promise<LedgerEntryView> {
    const record = await this.ledger.insertEntry(office, entry, tx);
    const balanceAfterMinor = await this.ledger.balanceThrough(office, record, tx);
    return { ...record, balanceAfterMinor };
  }
}
