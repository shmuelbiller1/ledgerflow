import type { Transaction } from '../types';

export interface IntercompanyPairRow { txId: string; date: string; description: string; amountCents: number; reference: string }

/**
 * The entries posted together with their other half in another book ("Between companies"): only those carry the
 * shared reference both halves were given (journalIntercompany.ts). A payee, a project or the word "transfer" is not one.
 */
export function intercompanyPairRows(transactions: readonly Transaction[]): IntercompanyPairRow[] {
  return transactions.flatMap(tx => {
    const meta = (tx.metadata || {}) as Record<string, unknown>;
    if (!meta.isIntercompany || typeof meta.sharedIdentityHash !== 'string') return [];
    return [{ txId: tx.id, date: tx.date, description: tx.description || '', amountCents: tx.totalAmountCents, reference: meta.sharedIdentityHash.slice(0, 12) }];
  });
}
