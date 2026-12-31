import { useMemo } from 'react';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { getLocalDateISO } from '../lib/utils';
import { runDataChecks, truncatedInputs, type CheckFinding } from '../lib/dataChecks';
import { useLedgerCollections } from './useLedgerCollections';
import { openBooksCurrency } from '../lib/currencyMinorUnits';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';

/** Everything the checks read: nothing is reported before all of it arrived. */
const READS = ['transactions', 'accounts', 'bankLines', 'bills', 'creditNotes', 'customers', 'inventory', 'invoices', 'payments', 'recurring', 'vendorCredits', 'vendors'] as const;

/**
 * The one way a screen runs the data checks: the same records in, so the overview cards and Data Health report the
 * same problems (beta report, 22 Dec: 16 on the overview, 565 in Data Health). `loading` stays true while any of the
 * records has not arrived, a failed read included, so no screen calls the books fine over records it never got.
 * `failed` says one of them could not be read: a screen then says the books were not checked, and keeps showing
 * what it knows from elsewhere. `partial` says one was cut at its cap and the totals over it were not compared.
 */
export function useDataCheckFindings(): { findings: CheckFinding[]; loading: boolean; failed: boolean; partial: boolean } {
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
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
  // named here as well as in READS: ledger-collections-guard reads the names from this call
  const { loading } = useLedgerCollections('transactions', 'accounts', 'bankLines', 'bills', 'creditNotes', 'customers', 'inventory', 'invoices', 'payments', 'recurring', 'vendorCredits', 'vendors');
  const failed = useDataNeedsStore(s => READS.some(key => s.failed[key]));
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  // the books' currency: the workspace's own, else the open books' (the store already resolved an old workspace's)
  const storeCurrency = useLedgerStore(s => s.baseCurrency);

  const truncated = useMemo(() => truncatedInputs(truncatedCollections), [truncatedCollections]);
  const findings = useMemo(() => (!workspace ? [] : runDataChecks({
    transactions: transactions || [], accounts: accounts || [], invoices: invoices || [], bills: bills || [],
    recurring: recurring || [], inventory: inventory || [], bankLines: bankLines || [], payments: payments || [],
    customers: customers || [], vendors: vendors || [], creditNotes: creditNotes || [], vendorCredits: vendorCredits || [],
    books: workspace,
    workspaceCountry: workspace.taxProfiles?.books?.place?.country,
    today: getLocalDateISO(), baseCurrency: workspace.currency || storeCurrency || openBooksCurrency(), dimensions: workspace.dimensions, dimensionNodes,
    // EG-10: the browser reads the newest records only; totals over a cut collection are not compared
    truncated,
  })), [workspace, storeCurrency, truncated, dimensionNodes, transactions, accounts, invoices, bills, recurring, inventory, bankLines, payments, customers, vendors, creditNotes, vendorCredits]);
  return { findings, loading, failed, partial: truncated.some(key => (READS as readonly string[]).includes(key)) };
}
