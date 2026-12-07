import { isCollectionCapped } from '../../lib/ledgerCollections';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import React, { useState, useMemo } from 'react';
import { Users } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useServerOperationalReport, collectionStamp } from '../../hooks/useServerOperationalReport';
import { PartyReportLayout, ColumnDef } from './PartyReportLayout';
import { filterPartyBalanceRows, partyBalanceCell, partyNameCell, partyOpenCountCell, partyPaidCell } from './partyBalanceCells';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import { computeCustomerBalanceSummary, CustomerBalanceSummaryRow } from '../../server/reports/partyReports';
import { toast } from 'sonner';
import { csvMoneyForBook, downloadCsv } from '../../lib/csvExport';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useCurrentReportReadiness } from '../../hooks/useCurrentReportReadiness';
import { usePartialReportInputs } from '../../hooks/usePartialReportInputs';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { LoadingState } from '../ui/LoadingState';
import { useReportText } from './useReportText';

const COLLECTIONS = ['creditNotes', 'customers', 'invoices', 'payments'] as const;

export const CustomerBalanceSummaryView: React.FC<{ asOfDate?: string }> = ({ asOfDate: pageAsOfDate }) => {
  const reportText = useReportText();
  const customers = useLedgerStore(s => s.customers);
  const invoices = useLedgerStore(s => s.invoices);
  const payments = useLedgerStore(s => s.payments);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const { current, ready, health } = useCurrentReportReadiness(COLLECTIONS);
  const partial = usePartialReportInputs(COLLECTIONS);
  const currency = useAuthStore(s => s.getCurrentWorkspace()?.currency) || 'USD';
  // #910 family: the summary is computed in the book currency, so the file's decimals come from it
  const moneyCell = csvMoneyForBook(currency);
  useLedgerCollections('creditNotes', 'customers', 'invoices', 'payments');
  const [searchTerm, setSearchTerm] = useState('');
  const [asOfDate, setAsOfDate] = usePageSyncedState(pageAsOfDate || '', pageAsOfDate || undefined, getLocalDateISO);
  const capped = useMemo(
    () => (['creditNotes', 'customers', 'invoices', 'payments'] as const).filter(key => isCollectionCapped(truncated, key)),
    [truncated],
  );
  const isTruncated = partial;
  const serverRows = useServerOperationalReport<CustomerBalanceSummaryRow[]>(
    isTruncated && ready && Boolean(workspaceId),
    workspaceId ? `/api/v1/reports/party-balances?${new URLSearchParams({ workspaceId, asOfDate })}` : '',
    `${workspaceId}:${currency}:${asOfDate}:${collectionStamp(customers, invoices, payments, creditNotes)}`,
    body => (Array.isArray(body.customerRows) ? (body.customerRows as CustomerBalanceSummaryRow[]) : undefined),
  );

  const localCustomerRows = useMemo<CustomerBalanceSummaryRow[]>(() => {
    return computeCustomerBalanceSummary(
      customers,
      invoices,
      payments,
      creditNotes,
      asOfDate,
      undefined,
      undefined,
      currency
    );
  }, [customers, invoices, payments, creditNotes, asOfDate, currency]);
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
      ['Customer Name', 'Email', 'Phone', 'Open Invoices', 'Total Invoiced', 'Total Paid', 'Balance Due'],
      filteredRows.map(r => [r.name, r.email || '', r.phone || '', r.openInvoicesCount, moneyCell(r.totalInvoicedCents), moneyCell(r.totalPaidCents), moneyCell(r.balanceCents)]));
    toast.success('Customer Balance Summary exported to CSV');
  };

  const columns: ColumnDef<CustomerBalanceSummaryRow>[] = [
    { key: 'name', header: reportText('r.customer', 'Customer'), render: partyNameCell },
    { key: 'openInvoicesCount', header: reportText('r.open-invoices', 'Open Invoices'), align: 'center',
      render: (item) => partyOpenCountCell(item.openInvoicesCount) },
    { key: 'totalInvoicedCents', header: reportText('r.total-invoiced', 'Total Invoiced'), align: 'right',
      render: (item) => formatCurrency(item.totalInvoicedCents, currency) },
    { key: 'totalPaidCents', header: reportText('r.total-paid', 'Total Paid'), align: 'right',
      render: (item) => partyPaidCell(item.totalPaidCents, currency) },
    { key: 'balanceCents', header: reportText('r.balance-due', 'Balance Due'), align: 'right',
      render: (item) => partyBalanceCell(item.balanceCents, currency, 'rose') },
  ];

  if (current && health.failedKeys.length) return <ScreenDataNotice failedKeys={health.failedKeys} message={health.message} onRetry={health.retry} />;
  if (!ready) return <LoadingState label={reportText('r.loading-report-records', 'Loading report records…')} />;

  return (
    <>
    {serverRows && partial ? <p role="status">{reportText('r.party-balances-server', 'These balances were read from the server.')}</p> : partial && <p role="status">{reportText('r.party-report-partial', 'Loaded records may be incomplete. Figures are provisional; CSV export is disabled.')}</p>}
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
      sumKeys={['totalInvoicedCents', 'totalPaidCents', 'balanceCents']}
      getRowId={(item) => item.customerId}
      cappedCollections={serverRows ? [] : capped}
      cappedWhat={reportText('r.this-customer-balance-summary', 'this customer balance summary')}
      cappedTestId="customer-balance-summary-capped"
    />
    </>
  );
};

export default CustomerBalanceSummaryView;

