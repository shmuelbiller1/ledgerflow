import { FileText } from 'lucide-react';
import { computeTransactionsByCustomer } from '../../server/reports/partyReports';
import { TransactionsByPartyView } from './partyTransactionsShared';
import { useReportText } from './useReportText';

/**
 * Itemized chronological ledger of invoices, receipts, and credits attributed
 * to each customer. The shared behaviour lives in `TransactionsByPartyView`;
 * this file only supplies the customer-specific config.
 */
export const TransactionsByCustomerView: React.FC<{ startDate?: string; endDate?: string }> = (props) => {
  const reportText = useReportText();
  return (
  <TransactionsByPartyView
    config={{
      title: reportText('r.transactions-by-customer', 'Transactions by Customer'),
      description:
        reportText('r.itemized-chronological-ledger-of-invoices-receip', 'Itemized chronological ledger of invoices, receipts, and credits attributed to each customer.'),
      icon: FileText,
      partyHeader: 'Customer',
      incomeType: 'Invoice',
      incomeLabel: 'Total Invoiced Volume',
      paymentType: 'Payment',
      paymentLabel: 'Total Payments Volume',
      exportFilename: 'transactions_by_customer',
      toastMessage: 'Transactions by Customer exported to CSV',
      searchPlaceholder: reportText('r.filter-by-customer-name-ref-or-type', 'Filter by customer name, ref, or type...'),
      emptyMessage: reportText('r.no-customer-transactions-found-matching-search-f', 'No customer transactions found matching search filter.'),
      partyStore: (s) => s.customers,
      docStore1: (s) => s.invoices,
      docStore2: (s) => s.creditNotes,
      paymentStore: (s) => s.payments,
      collections: ['creditNotes', 'customers', 'invoices', 'payments'],
      computeFn: computeTransactionsByCustomer,
      cappedWhat: 'these customer transactions',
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
