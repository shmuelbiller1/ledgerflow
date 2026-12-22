import { useMemo } from 'react';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { getLocalDateISO } from '../lib/utils';
import { runDataChecks, truncatedInputs, type CheckFinding } from '../lib/dataChecks';
import { useLedgerCollections } from './useLedgerCollections';

/**
 * The one way a screen runs the data checks: the same records in, so the overview cards and Data Health report the
 * same problems (beta report, 22 Dec: 16 on the overview, 565 in Data Health). `loading` stays true while any of the
 * records has not arrived, a failed read included, so no screen calls the books fine over records it never got.
 * `partial` says some collection was cut at its cap and the totals over it were not compared.
 */
export function useDataCheckFindings(): { findings: CheckFinding[]; loading: boolean; partial: boolean } {
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const recurring = useLedgerStore(s => s.recurring);
  const inventory = useLedgerStore(s => s.inventory);
  const bankLines = useLedgerStore(s => s.bankLines);
  const payments = useLedgerStore(s => s.payments);
  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const vendorCredits = useLedgerStore(s => s.vendorCredits);
  const truncatedCollections = useLedgerStore(s => s.truncatedCollections);
  const { loading } = useLedgerCollections('transactions', 'accounts', 'bankLines', 'bills', 'creditNotes', 'customers', 'inventory', 'invoices', 'payments', 'recurring', 'vendorCredits', 'vendors');
  const workspace = useAuthStore(s => s.getCurrentWorkspace());

  const truncated = useMemo(() => truncatedInputs(truncatedCollections), [truncatedCollections]);
  const findings = useMemo(() => (!workspace ? [] : runDataChecks({
    transactions: transactions || [], accounts: accounts || [], invoices: invoices || [], bills: bills || [],
    recurring: recurring || [], inventory: inventory || [], bankLines: bankLines || [], payments: payments || [],
    customers: customers || [], vendors: vendors || [], creditNotes: creditNotes || [], vendorCredits: vendorCredits || [],
    workspaceCountry: workspace.taxProfiles?.books?.place?.country,
    today: getLocalDateISO(), baseCurrency: workspace.currency || 'USD', dimensions: workspace.dimensions,
    // EG-10: the browser reads the newest records only; totals over a cut collection are not compared
    truncated,
  })), [workspace, truncated, transactions, accounts, invoices, bills, recurring, inventory, bankLines, payments, customers, vendors, creditNotes, vendorCredits]);
  return { findings, loading, partial: truncated.length > 0 };
}
