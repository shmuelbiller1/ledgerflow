import type { Transaction } from '../../../types';

/**
 * Entries that cancel out: every reversal and the entry it reverses. Lists of single items (top
 * expenses) leave both out; totals simply add every line with its sign, so a reversal cancels
 * what it reverses and a refund reduces the total (L-157).
 */
export function reversalPairIds(transactions: readonly Transaction[]): Set<string> {
  const ids = new Set<string>();
  for (const tx of transactions) {
    const reversed = tx.metadata?.reversesTxId || tx.metadata?.reversedTransactionId;
    if (tx.metadata?.isReversal && typeof reversed === 'string') {
      ids.add(tx.id);
      ids.add(reversed);
    }
  }
  return ids;
}
