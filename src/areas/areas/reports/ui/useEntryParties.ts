import { useCallback, useMemo } from 'react';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import type { Transaction } from '../../../types';
import { namedParty } from '../domain/partyOfEntry';

export interface EntryParties { customer: (tx: Transaction) => string; vendor: (tx: Transaction) => string }

/** The customer and the supplier each entry is with, by the ids it carries. The lists that say so load only once `asked` (a search is typed). */
export function useEntryParties(entries: readonly Transaction[], asked: boolean): EntryParties | undefined {
  useLedgerCollections(...(asked ? ['bills', 'creditNotes', 'customers', 'invoices', 'payments', 'vendorCredits', 'vendors'] as const : []));
  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const payments = useLedgerStore(s => s.payments);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const vendorCredits = useLedgerStore(s => s.vendorCredits);
  return useMemo(() => {
    if (!asked) return undefined;
    const papers = { customers, vendors, invoices, bills, payments, creditNotes, vendorCredits };
    return { customer: namedParty('customer', papers, entries), vendor: namedParty('vendor', papers, entries) };
  }, [asked, entries, customers, vendors, invoices, bills, payments, creditNotes, vendorCredits]);
}

/** Who an entry is with, for a list to show: the customer or supplier by their name today, else the payee written on it, else nothing. */
export function useEntryWho(entries: readonly Transaction[], asked = true): (tx: Transaction) => string {
  const parties = useEntryParties(entries, asked);
  return useCallback(tx => parties?.customer(tx) || parties?.vendor(tx) || tx.payee || '', [parties]);
}
