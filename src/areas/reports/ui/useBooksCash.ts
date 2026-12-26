import { useMemo } from 'react';
import { useBalanceEntries } from '../../../hooks/useBalanceEntries';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { LedgerEngine } from '../../../kernel/ledger/LedgerEngine';
import { holdsMoney } from '../../../lib/accountUtils';
import { isCollectionCapped } from '../../../lib/ledgerCollections';
import { transactionDate } from '../../../lib/txFilters';
import { useDataNeedsStore } from '../../../stores/useDataNeedsStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';

/**
 * What the books hold in bank and cash accounts at the end of `day`; entries dated later are not cash yet.
 * `cents` is null while that is not known: the entries are still on their way, or some are missing here
 * and the server's balance through the oldest loaded day is not there to stand for them, or some accounts are missing.
 */
export function useBooksCash(day: string, workspaceId: string | null, currency: string): { cents: number | null; loading: boolean } {
  const { loading } = useLedgerCollections('accounts', 'transactions');
  const accounts = useLedgerStore(state => state.accounts);
  const transactions = useLedgerStore(state => state.transactions);
  const older = useLedgerStore(state => isCollectionCapped(state.truncatedCollections, 'transactions') || Boolean(state.entriesClosedThrough));
  // a bank account that is not here is not in the sum, whatever balance the server has for it
  const accountsMissing = useLedgerStore(state => isCollectionCapped(state.truncatedCollections, 'accounts'));
  const failed = useDataNeedsStore(state => Boolean(state.failed.accounts || state.failed.transactions));
  const { entries, serverAsOf } = useBalanceEntries(transactions, day, workspaceId ?? undefined);
  const known = !loading && !failed && !accountsMissing && (Boolean(serverAsOf) || !older);
  const cents = useMemo(() => {
    if (!known) return null;
    const balances = LedgerEngine.computeDimensionalBalances(accounts, entries.filter(entry => transactionDate(entry) <= day), undefined, currency);
    return accounts.filter(account => holdsMoney(account)).reduce((sum, account) => sum + (balances.get(account.id)?.total ?? 0), 0);
  }, [known, accounts, entries, day, currency]);
  return { cents, loading };
}
