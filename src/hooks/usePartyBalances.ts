import { useMemo } from 'react';
import { getLocalDateISO } from '../lib/calendarDate';
import { computeCustomerBalanceSummary, computeVendorBalanceSummary } from '../server/reports/partyReports';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useLedgerCollections } from './useLedgerCollections';
import { usePartialReportInputs } from './usePartialReportInputs';
import { usePartySettlements } from './usePartySettlements';
import { collectionStamp, useServerOperationalReport } from './useServerOperationalReport';
import { customerJournalAdjustments } from '../areas/accounting/server/customerJournalAdjustments';

/** What each customer owes, or each supplier is owed, by id, in the books' currency. */
export type PartyBalances = Readonly<Record<string, number>>;
type ServerRow = { customerId?: string; vendorId?: string; balanceCents: number };

const CUSTOMER_INPUTS = ['customers', 'invoices', 'payments', 'creditNotes', 'transactions', 'accounts'] as const;
const VENDOR_INPUTS = ['vendors', 'bills', 'payments', 'vendorCredits'] as const;

/** The server's own answer, asked for only when the browser holds a part of the records. */
function useServerBalances(rowsKey: 'customerRows' | 'vendorRows', partial: boolean, stamp: string): PartyBalances | null {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const asked = partial && Boolean(workspaceId), asOfDate = getLocalDateISO();
  return useServerOperationalReport<PartyBalances>(
    asked,
    asked ? `/api/v1/reports/party-balances?${new URLSearchParams({ workspaceId: workspaceId!, asOfDate })}` : '',
    asked ? JSON.stringify([workspaceId, rowsKey, asOfDate, stamp]) : '',
    body => {
      const rows = body[rowsKey];
      return Array.isArray(rows) ? Object.fromEntries((rows as ServerRow[]).map(row => [row.customerId ?? row.vendorId, row.balanceCents])) : undefined;
    },
  );
}

/** The balances of the customers list: the figures of the customer balances report, never the number stored on a customer. */
export function useCustomerBalances(currency: string): PartyBalances {
  useLedgerCollections('customers', 'invoices', 'payments', 'creditNotes', 'transactions', 'accounts');
  const customers = useLedgerStore(s => s.customers), invoices = useLedgerStore(s => s.invoices);
  const payments = useLedgerStore(s => s.payments), credits = useLedgerStore(s => s.creditNotes);
  const transactions = useLedgerStore(s => s.transactions), accounts = useLedgerStore(s => s.accounts);
  const settled = usePartySettlements(currency, credits || [], payments || []);
  const journals = useMemo(() => customerJournalAdjustments(
    (accounts || []) as unknown as Array<Record<string, unknown>>,
    (transactions || []).map(tx => ({ id: tx.id, data: tx as unknown as Record<string, unknown> })),
    currency,
  ), [accounts, transactions, currency]);
  const server = useServerBalances('customerRows', usePartialReportInputs(CUSTOMER_INPUTS), collectionStamp(customers, invoices, payments, credits, transactions, accounts));
  const loaded = useMemo(() => Object.fromEntries(
    computeCustomerBalanceSummary(customers || [], invoices || [], payments || [], credits || [], currency, undefined, undefined, undefined, settled, journals).map(row => [row.customerId, row.balanceCents]),
  ), [customers, invoices, payments, credits, currency, settled, journals]);
  return server ?? loaded;
}

/** The balances of the suppliers list: the figures of the supplier balances report, never the number stored on a supplier. */
export function useVendorBalances(currency: string): PartyBalances {
  useLedgerCollections('vendors', 'bills', 'payments', 'vendorCredits');
  const vendors = useLedgerStore(s => s.vendors), bills = useLedgerStore(s => s.bills);
  const payments = useLedgerStore(s => s.payments), credits = useLedgerStore(s => s.vendorCredits);
  const settled = usePartySettlements(currency, credits || [], payments || []);
  const server = useServerBalances('vendorRows', usePartialReportInputs(VENDOR_INPUTS), collectionStamp(vendors, bills, payments, credits));
  const loaded = useMemo(() => Object.fromEntries(
    computeVendorBalanceSummary(vendors || [], bills || [], payments || [], credits || [], currency, undefined, undefined, undefined, settled).map(row => [row.vendorId, row.balanceCents]),
  ), [vendors, bills, payments, credits, currency, settled]);
  return server ?? loaded;
}
