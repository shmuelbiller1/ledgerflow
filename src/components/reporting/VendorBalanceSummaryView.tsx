import { isCollectionCapped } from '../../lib/ledgerCollections';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import React, { useState, useMemo } from 'react';
import { Building } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { usePartySettlements } from '../../hooks/usePartySettlements';
import { useServerOperationalReport } from '../../hooks/useServerOperationalReport';
import { PartyReportLayout, ColumnDef } from './PartyReportLayout';
import { filterPartyBalanceRows, partyBalanceCell, partyNameCell, partyOpenCountCell, partyPaidCell } from './partyBalanceCells';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import { computeVendorBalanceSummary, VendorBalanceSummaryRow } from '../../server/reports/partyReports';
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

const COLLECTIONS = ['bills', 'payments', 'vendorCredits', 'vendors'] as const;

export const VendorBalanceSummaryView: React.FC<{ asOfDate?: string }> = ({ asOfDate: pageAsOfDate }) => {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const vendors = useLedgerStore(s => s.vendors);
  const bills = useLedgerStore(s => s.bills);
  const payments = useLedgerStore(s => s.payments);
  const vendorCredits = useLedgerStore(s => s.vendorCredits);
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const readiness = useCurrentReportReadiness(COLLECTIONS);
  const { ready } = readiness;
  const partial = usePartialReportInputs(COLLECTIONS);
  const currency = useBookCurrency();
  // #910 family: the summary is computed in the book currency, so the file's decimals come from it
  const moneyCell = csvMoneyForBook(currency);
  useLedgerCollections('bills', 'payments', 'vendorCredits', 'vendors');
  const [searchTerm, setSearchTerm] = useState('');
  const [asOfDate, setAsOfDate] = usePageSyncedState(pageAsOfDate || '', pageAsOfDate || undefined, getLocalDateISO);
  const capped = useMemo(
    () => (['bills', 'payments', 'vendorCredits', 'vendors'] as const).filter(key => isCollectionCapped(truncated, key)),
    [truncated],
  );
  // Every input field can affect the report (names, dates, FX, allocations, refunds), not just amounts/status.
  const revision = useMemo(() => JSON.stringify([vendors, bills, payments, vendorCredits]), [vendors, bills, payments, vendorCredits]);
  const isTruncated = partial;
  const serverRows = useServerOperationalReport<VendorBalanceSummaryRow[]>(
    isTruncated && ready && Boolean(workspaceId),
    workspaceId ? `/api/v1/reports/party-balances?${new URLSearchParams({ workspaceId, asOfDate })}` : '',
    JSON.stringify([workspaceId, currency, asOfDate, revision]),
    body => (Array.isArray(body.vendorRows) ? (body.vendorRows as VendorBalanceSummaryRow[]) : undefined),
  );

  const settled = usePartySettlements(currency, vendorCredits, payments);
  const localVendorRows = useMemo<VendorBalanceSummaryRow[]>(() => {
    return computeVendorBalanceSummary(
      vendors,
      bills,
      payments,
      vendorCredits,
      currency,
      asOfDate, undefined, undefined, settled,
    );
  }, [vendors, bills, payments, vendorCredits, asOfDate, currency, settled]);
  const vendorRows = serverRows || localVendorRows;

  const filteredRows = useMemo(() => filterPartyBalanceRows(vendorRows, searchTerm), [vendorRows, searchTerm]);

  const totalOutstandingCents = useMemo(() => {
    return vendorRows.reduce((sum, r) => sum + r.balanceCents, 0);
  }, [vendorRows]);

  const totalBilledAllCents = useMemo(() => {
    return vendorRows.reduce((sum, r) => sum + r.totalBilledCents, 0);
  }, [vendorRows]);

  const handleExportCSV = () => {
    if (!ready || (partial && !serverRows)) return;
    downloadCsv(`vendor_balance_summary_${getLocalDateISO()}.csv`,
      ['Vendor Name', 'Email', 'Phone', 'Open Bills', 'Total Billed', 'Total Paid', 'Balance Due'],
      filteredRows.map(r => [r.name, r.email || '', r.phone || '', r.openBillsCount, moneyCell(r.totalBilledCents), moneyCell(r.totalPaidCents), moneyCell(r.balanceCents)]));
    toast.success(t('vendorBalanceSummaryView.vendorBalanceSummaryExportedCsv'));
  };

  const columns: ColumnDef<VendorBalanceSummaryRow>[] = [
    { key: 'name', header: reportText('r.vendor', 'Vendor'), render: partyNameCell },
    { key: 'openBillsCount', header: reportText('r.open-bills', 'Open Bills'), align: 'center',
      render: (item) => partyOpenCountCell(item.openBillsCount) },
    { key: 'totalBilledCents', header: reportText('r.total-billed', 'Total Billed'), align: 'right',
      render: (item) => formatCurrency(item.totalBilledCents, currency) },
    { key: 'totalPaidCents', header: reportText('r.total-paid', 'Total Paid'), align: 'right',
      render: (item) => partyPaidCell(item.totalPaidCents, currency) },
    { key: 'balanceCents', header: reportText('r.balance-due', 'Balance Due'), align: 'right',
      render: (item) => partyBalanceCell(item.balanceCents, currency, 'amber') },
  ];

  return (
    <PartyBalanceBoundary readiness={readiness} partial={partial} server={Boolean(serverRows)}>
    <PartyReportLayout
      title={reportText('r.vendor-balance-summary', 'Vendor Balance Summary')}
      description={reportText('r.consolidated-statement-of-accounts-payable-cumul', 'Consolidated statement of accounts payable, cumulative billing, and payments across all active suppliers.')}
      icon={Building}
      totalLabel={reportText('r.total-payables-due', 'Total Payables Due')}
      totalAmountCents={totalOutstandingCents}
      currency={currency}
      secondaryTotalLabel={reportText('r.cumulative-billed', 'Cumulative Billed')}
      secondaryTotalCents={totalBilledAllCents}
      exportFilename="vendor_balance_summary.csv"
      onExportCSV={handleExportCSV}
      exportDisabled={partial && !serverRows}
      searchTerm={searchTerm}
      onSearchChange={setSearchTerm}
      searchPlaceholder={reportText('r.search-vendor-by-name-email-or-phone', 'Search vendor by name, email, or phone...')}
      asOfDate={asOfDate}
      onAsOfDateChange={setAsOfDate}
      columns={columns}
      data={filteredRows}
      emptyMessage={partial && !serverRows ? reportText('r.party-balances-incomplete-empty', 'No matching contacts are in the loaded preview. The list may be incomplete.') : reportText('r.no-vendor-records-found-matching-search-filter', 'No vendor records found matching search filter.')}
      sumKeys={['totalBilledCents', 'totalPaidCents', 'balanceCents']}
      getRowId={(item) => item.vendorId}
      cappedCollections={serverRows ? [] : capped}
      cappedWhat={reportText('r.this-vendor-balance-summary', 'this vendor balance summary')}
      cappedTestId="vendor-balance-summary-capped"
    />
    </PartyBalanceBoundary>
  );
};

export default VendorBalanceSummaryView;

