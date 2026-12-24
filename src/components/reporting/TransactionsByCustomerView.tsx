import { FileText } from 'lucide-react';
import { computeTransactionsByCustomer } from '../../server/reports/partyReports';
import { TransactionsByPartyView } from './partyTransactionsShared';
import { useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

/**
 * Itemized chronological ledger of invoices, receipts, and credits attributed
 * to each customer. The shared behaviour lives in `TransactionsByPartyView`;
 * this file only supplies the customer-specific config.
 */
export const TransactionsByCustomerView: React.FC<{ startDate?: string; endDate?: string }> = (props) => {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  return (
  <TransactionsByPartyView
    config={{
      title: reportText('r.transactions-by-customer', 'Transactions by Customer'),
      description:
        reportText('r.itemized-chronological-ledger-of-invoices-receip', 'Itemized chronological ledger of invoices, receipts, and credits attributed to each customer.'),
      icon: FileText,
      partyHeader: 'Customer',
      partyLabel: reportText('r.customer', 'Customer'),
      incomeType: 'Invoice',
      incomeLabel: t('transactionsByCustomerView.totalInvoicedVolume'),
      paymentType: 'Payment',
      paymentLabel: t('transactionsByCustomerView.totalPaymentsVolume'),
      exportFilename: 'transactions_by_customer',
      toastMessage: t('transactionsByCustomerView.transactionsCustomerExportedCsv'),
      searchPlaceholder: reportText('r.filter-by-customer-name-ref-or-type', 'Filter by customer name, ref, or type...'),
      emptyMessage: reportText('r.no-customer-transactions-found-matching-search-f', 'No customer transactions found matching search filter.'),
      partyStore: (s) => s.customers,
      docStore1: (s) => s.invoices,
      docStore2: (s) => s.creditNotes,
      paymentStore: (s) => s.payments,
      collections: ['creditNotes', 'customers', 'invoices', 'payments'],
      computeFn: computeTransactionsByCustomer,
      cappedWhat: t('transactionsByCustomerView.theseCustomerTransactions'),
      typeColors: {
        Invoice: 'bg-[var(--brass-soft)] text-[var(--brass-text)] dark:text-[var(--brass-text)]',
        'Credit Note': 'bg-[var(--brass-soft)] text-[var(--brass-text)] dark:text-[var(--brass-text)]',
        Payment: 'bg-[var(--pos)]/10 text-[var(--pos)] dark:text-[var(--pos)]',
      },
    }}
    {...props}
  />
);
};

export default TransactionsByCustomerView;
