import type { TransactionContext } from '../../../shared/unit-of-work.js';
import {
  type NewWalletTransaction,
  type OfficeRef,
  type WalletRepositoryPort,
  type WalletTransactionRecord,
  walletNotFound,
} from '../domain/wallets.js';

/** The only writer of `wallet_transactions`. A wallet may go negative, so nothing is refused. */
export class WalletLedger {
  constructor(private readonly wallets: WalletRepositoryPort) {}

  /**
   * Locks the wallet row, so parallel entries line up one after another, then appends the entry
   * with the balance it leads to. Call inside the caller's transaction.
   */
  async post(
    tx: TransactionContext,
    office: OfficeRef,
    entry: NewWalletTransaction,
  ): Promise<WalletTransactionRecord> {
    const wallet = await this.wallets.findWallet(office, entry.walletId, tx);
    if (!wallet) {
      throw walletNotFound();
    }
    const balance = await this.wallets.getBalance(office, entry.walletId, tx);
    return this.wallets.insertTransaction(
      office,
      { ...entry, balanceAfterMinor: balance + entry.amountMinor },
      tx,
    );
  }
}
