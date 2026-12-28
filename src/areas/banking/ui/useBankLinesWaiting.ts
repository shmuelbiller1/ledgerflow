import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';

/** How many bank lines wait to be matched, for the screens a person looks on after bringing in a statement. */
export function useBankLinesWaiting(): number {
  useLedgerCollections('bankLines');
  return useLedgerStore(s => s.bankLines).filter(line => line.status === 'pending').length;
}
