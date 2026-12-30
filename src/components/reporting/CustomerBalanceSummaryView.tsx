import { isCollectionCapped } from '../../lib/ledgerCollections';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import React, { useState, useMemo } from 'react';
import { Users } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { usePartySettlements } from '../../hooks/usePartySettlements';
import { useServerOperationalReport } from '../../hooks/useServerOperationalReport';
import { PartyReportLayout, ColumnDef } from './PartyReportLayout';
import { filterPartyBalanceRows, partyBalanceCell, partyNameCell, partyOpenCountCell, partyPaidCell } from './partyBalanceCells';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import { computeCustomerBalanceSummary, CustomerBalanceSummaryRow } from '../../server/reports/partyReports';
import { toast } from 'sonner';
import { csvMoneyForBook, downloadCsv } from '../../lib/csvExport';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useCurrentReportReadiness } from '../../hooks/useCurrentReportReadiness';
import { usePartialReportInputs } from '../../hooks/usePartialReportInputs';
import { PartyBalanceBoundary } from './PartyBalanceBoundary';
import { useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';

const COLLECTIONS = ['creditNotes', 'customers', 'invoices', 'payments'] as const;

export const CustomerBalanceSummaryView: React.FC<{ asOfDate?: string }> = ({ asOfDate: pageAsOfDate }) => {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const customers = useLedgerStore(s => s.customers);
  const invoices = useLedgerStore(s => s.invoices);
  const payments = useLedgerStore(s => s.payments);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const readiness = useCurrentReportReadiness(COLLECTIONS);
  const { ready } = readiness;
  const partial = usePartialReportInputs(COLLECTIONS);
  const currency = useBookCurrency();
  // #910 family: the summary is computed in the book currency, so the file's decimals come from it
  const moneyCell = csvMoneyForBook(currency);
  useLedgerCollections('creditNotes', 'customers', 'invoices', 'payments');
  const [searchTerm, setSearchTerm] = useState('');
  const [asOfDate, setAsOfDate] = usePageSyncedState(pageAsOfDate || '', pageAsOfDate || undefined, getLocalDateISO);
  const capped = useMemo(
    () => (['creditNotes', 'customers', 'invoices', 'payments'] as const).filter(key => isCollectionCapped(truncated, key)),
    [truncated],
  );
  // Every input field can affect the report (names, dates, FX, allocations, refunds), not just amounts/status.
  const revision = useMemo(() => JSON.stringify([customers, invoices, payments, creditNotes]), [customers, invoices, payments, creditNotes]);
  const isTruncated = partial;
  const serverRows = useServerOperationalReport<CustomerBalanceSummaryRow[]>(
    isTruncated && ready && Boolean(workspaceId),
    workspaceId ? `/api/v1/reports/party-balances?${new URLSearchParams({ workspaceId, asOfDate })}` : '',
    JSON.stringify([workspaceId, currency, asOfDate, revision]),
    body => (Array.isArray(body.customerRows) ? (body.customerRows as CustomerBalanceSummaryRow[]) : undefined),
  );

  const settled = usePartySettlements(currency, creditNotes, payments);
  const localCustomerRows = useMemo<CustomerBalanceSummaryRow[]>(() => {
    return computeCustomerBalanceSummary(
      customers,
      invoices,
      payments,
      creditNotes,
      currency,
      asOfDate, undefined, undefined, settled,
    );
  }, [customers, invoices, payments, creditNotes, asOfDate, currency, settled]);
  const customerRows = serverRows || localCustomerRows;

  const filteredRows = useMemo(() => filterPartyBalanceRows(customerRows, searchTerm), [customerRows, searchTerm]);

  const totalOutstandingCents = useMemo(() => {
    return customerRows.reduce((sum, r) => sum + r.balanceCents, 0);
  }, [customerRows]);

  const totalInvoicedAllCents = useMemo(() => {
    return customerRows.reduce((sum, r) => sum + r.totalInvoicedCents, 0);
  }, [customerRows]);

  const handleExportCSV = () => {
    if (!ready || (partial && !serverRows)) return;
    downloadCsv(`customer_balance_summary_${getLocalDateISO()}.csv`,
      ['Customer Name', 'Email', 'Phone', 'Open Invoices', 'Total Invoiced', 'Total Paid', 'Written Off', 'Balance Due'],
      filteredRows.map(r => [r.name, r.email || '', r.phone || '', r.openInvoicesCount, moneyCell(r.totalInvoicedCents), moneyCell(r.totalPaidCents), moneyCell(r.totalWrittenOffCents || 0), moneyCell(r.balanceCents)]));
    toast.success(t('customerBalanceSummaryView.customerBalanceSummaryExportedCsv'));
  };

  const columns: ColumnDef<CustomerBalanceSummaryRow>[] = [
    { key: 'name', header: reportText('r.customer', 'Customer'), render: partyNameCell },
    { key: 'openInvoicesCount', header: reportText('r.open-invoices', 'Open Invoices'), align: 'center',
      render: (item) => partyOpenCountCell(item.openInvoicesCount) },
    { key: 'totalInvoicedCents', header: reportText('r.total-invoiced', 'Total Invoiced'), align: 'right',
      render: (item) => formatCurrency(item.totalInvoicedCents, currency) },
    { key: 'totalPaidCents', header: reportText('r.total-paid', 'Total Paid'), align: 'right',
      render: (item) => partyPaidCell(item.totalPaidCents, currency) },
    { key: 'totalWrittenOffCents', header: reportText('r.written-off', 'Written off'), align: 'right',
      render: (item) => formatCurrency(item.totalWrittenOffCents || 0, currency) },
    { key: 'balanceCents', header: reportText('r.balance-due', 'Balance Due'), align: 'right',
      render: (item) => partyBalanceCell(item.balanceCents, currency, 'rose') },
  ];

  return (
    <PartyBalanceBoundary readiness={readiness} partial={partial} server={Boolean(serverRows)}>
    <PartyReportLayout
      title={reportText('r.customer-balance-summary', 'Customer Balance Summary')}
      description={reportText('r.consolidated-statement-of-account-balances-cumul', 'Consolidated statement of account balances, cumulative invoicing, and payments across all active customers.')}
      icon={Users}
      totalLabel={reportText('r.total-receivables-due', 'Total Receivables Due')}
      totalAmountCents={totalOutstandingCents}
      currency={currency}
      secondaryTotalLabel={reportText('r.cumulative-invoiced', 'Cumulative Invoiced')}
      secondaryTotalCents={totalInvoicedAllCents}
      exportFilename="customer_balance_summary.csv"
      onExportCSV={handleExportCSV}
      exportDisabled={partial && !serverRows}
      searchTerm={searchTerm}
      onSearchChange={setSearchTerm}
      searchPlaceholder={reportText('r.search-customer-by-name-email-phone', 'Search customer by name, email, or phone...')}
      asOfDate={asOfDate}
      onAsOfDateChange={setAsOfDate}
      columns={columns}
      data={filteredRows}
      emptyMessage={partial && !serverRows ? reportText('r.party-balances-incomplete-empty', 'No matching contacts are in the loaded preview. The list may be incomplete.') : reportText('r.no-customer-records-match', 'No customer records found matching search filter.')}
      sumKeys={['totalInvoicedCents', 'totalPaidCents', 'totalWrittenOffCents', 'balanceCents']}
      getRowId={(item) => item.customerId}
      cappedCollections={serverRows ? [] : capped}
      cappedWhat={reportText('r.this-customer-balance-summary', 'this customer balance summary')}
      cappedTestId="customer-balance-summary-capped"
    />
    </PartyBalanceBoundary>
  );
};

export default CustomerBalanceSummaryView;

