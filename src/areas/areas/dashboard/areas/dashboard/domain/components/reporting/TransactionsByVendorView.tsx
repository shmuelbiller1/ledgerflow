import { FileSpreadsheet } from 'lucide-react';
import { computeTransactionsByVendor } from '../../server/reports/partyReports';
import { TransactionsByPartyView } from './partyTransactionsShared';
import { useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

/**
 * Itemized chronological register of bills, vendor credits, and disbursement
 * payments per supplier. The shared behaviour lives in `TransactionsByPartyView`;
 * this file only supplies the vendor-specific config.
 */
export const TransactionsByVendorView: React.FC<{ startDate?: string; endDate?: string }> = (props) => {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  return (
  <TransactionsByPartyView
    config={{
      title: reportText('r.transactions-by-vendor', 'Transactions by Vendor'),
      description:
        reportText('r.itemized-chronological-register-of-bills-vendor', 'Itemized chronological register of bills, vendor credits, and disbursement payments per supplier.'),
      icon: FileSpreadsheet,
      partyHeader: 'Vendor',
      partyLabel: reportText('r.vendor', 'Vendor'),
      incomeType: 'Bill',
      incomeLabel: t('transactionsByVendorView.totalBilledVolume'),
      paymentType: 'Vendor Payment',
      paymentLabel: t('transactionsByVendorView.totalDisbursements'),
      exportFilename: 'transactions_by_vendor',
      toastMessage: t('transactionsByVendorView.transactionsVendorExportedCsv'),
      searchPlaceholder: reportText('r.filter-by-vendor-name-ref-or-type', 'Filter by vendor name, ref, or type...'),
      emptyMessage: reportText('r.no-vendor-transactions-found-matching-search-fil', 'No vendor transactions found matching search filter.'),
      partyStore: (s) => s.vendors,
      docStore1: (s) => s.bills,
      docStore2: (s) => s.vendorCredits,
      paymentStore: (s) => s.payments,
      collections: ['bills', 'payments', 'vendorCredits', 'vendors'],
      computeFn: computeTransactionsByVendor,
      cappedWhat: t('transactionsByVendorView.theseVendorTransactions'),
      typeColors: {
        Bill: 'bg-[var(--warn-soft)] text-[var(--warn)] dark:text-[var(--warn)]',
        'Vendor Credit': 'bg-[var(--brass-soft)] text-[var(--brass-text)] dark:text-[var(--brass-text)]',
        'Vendor Payment': 'bg-[var(--pos)]/10 text-[var(--pos)] dark:text-[var(--pos)]',
      },
    }}
    {...props}
  />
);
};

export default TransactionsByVendorView;
