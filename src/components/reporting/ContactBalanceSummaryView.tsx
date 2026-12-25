import { isCollectionCapped } from '../../lib/ledgerCollections';
import React, { useMemo, useState } from 'react';
import { Contact } from 'lucide-react';
import { toast } from 'sonner';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useServerOperationalReport } from '../../hooks/useServerOperationalReport';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useCurrentReportReadiness } from '../../hooks/useCurrentReportReadiness';
import { usePartialReportInputs } from '../../hooks/usePartialReportInputs';
import { PartyBalanceBoundary } from './PartyBalanceBoundary';
import { PartyReportLayout, ColumnDef } from './PartyReportLayout';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import { csvMoneyForBook, downloadCsv } from '../../lib/csvExport';
import {
  computeContactBalanceSummary, computeCustomerBalanceSummary, computeVendorBalanceSummary, ContactBalanceSummaryRow,
} from '../../server/reports/partyReports';
import { useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { usePartySettlements } from '../../hooks/usePartySettlements';
import { useBookCurrency } from '../../hooks/useBookCurrency';

/**
 * Contact Balance Summary (J-03): every customer and vendor with what they owe you, what you owe
 * them and the net, on one row when a business is both (src/server/reports/partyReports.ts).
 */
const COLLECTIONS = ['bills', 'creditNotes', 'customers', 'invoices', 'payments', 'vendorCredits', 'vendors'] as const;

export const ContactBalanceSummaryView: React.FC<{ asOfDate?: string }> = ({ asOfDate: pageAsOfDate }) => {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const payments = useLedgerStore(s => s.payments);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const vendorCredits = useLedgerStore(s => s.vendorCredits);
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const readiness = useCurrentReportReadiness(COLLECTIONS);
  const { ready } = readiness;
  const partial = usePartialReportInputs(COLLECTIONS);
  const currency = useBookCurrency();
  // #910 family: both sides are computed in the book currency, so the file's decimals come from it
  const moneyCell = csvMoneyForBook(currency);
  useLedgerCollections('bills', 'creditNotes', 'customers', 'invoices', 'payments', 'vendorCredits', 'vendors');
  const [searchTerm, setSearchTerm] = useState('');
  const [asOfDate, setAsOfDate] = usePageSyncedState(pageAsOfDate || '', pageAsOfDate || undefined, getLocalDateISO);
  const capped = useMemo(
    () => (['bills', 'creditNotes', 'customers', 'invoices', 'payments', 'vendorCredits', 'vendors'] as const)
      .filter(key => isCollectionCapped(truncated, key)),
    [truncated],
  );
  // Every input field can affect the report (names, dates, FX, allocations, refunds), not just amounts/status.
  const revision = useMemo(() => JSON.stringify([customers, vendors, invoices, bills, payments, creditNotes, vendorCredits]), [customers, vendors, invoices, bills, payments, creditNotes, vendorCredits]);
  const isTruncated = partial;
  const serverRows = useServerOperationalReport<ContactBalanceSummaryRow[]>(
    isTruncated && ready && Boolean(workspaceId),
    workspaceId ? `/api/v1/reports/party-balances?${new URLSearchParams({ workspaceId, asOfDate })}` : '',
    JSON.stringify([workspaceId, currency, asOfDate, revision]),
    body => (Array.isArray(body.contactRows) ? (body.contactRows as ContactBalanceSummaryRow[]) : undefined),
  );

  const settled = usePartySettlements(currency, creditNotes, vendorCredits, payments);
  const localRows = useMemo(() => computeContactBalanceSummary(
    computeCustomerBalanceSummary(customers, invoices, payments, creditNotes, currency, asOfDate, undefined, undefined, settled),
    computeVendorBalanceSummary(vendors, bills, payments, vendorCredits, currency, asOfDate, undefined, undefined, settled),
  ), [customers, vendors, invoices, bills, payments, creditNotes, vendorCredits, asOfDate, currency, settled]);
  const rows = serverRows || localRows;

  const shown = useMemo(() => {
    const term = searchTerm.trim().toLocaleLowerCase();
    return term ? rows.filter(r => r.name.toLocaleLowerCase().includes(term) || (r.email || '').toLowerCase().includes(term)) : rows;
  }, [rows, searchTerm]);

  const netCents = rows.reduce((sum, r) => sum + r.netCents, 0);
  const role = (r: ContactBalanceSummaryRow) => [r.customerId && t('contactBalanceSummaryView.customer'), r.vendorId && t('contactBalanceSummaryView.vendor')].filter(Boolean).join(' & ');

  const exportCsv = () => {
    if (!ready || (partial && !serverRows)) return;
    downloadCsv(`contact_balance_summary_${asOfDate}.csv`,
      ['Contact', 'Email', 'Is', 'They owe you', 'You owe them', 'Net'],
      shown.map(r => [r.name, r.email || '', role(r), moneyCell(r.receivableCents), moneyCell(r.payableCents), moneyCell(r.netCents)]));
    toast.success(t('contactBalanceSummaryView.contactBalanceSummaryExportedCsv'));
  };

  const columns: ColumnDef<ContactBalanceSummaryRow>[] = [
    {
      key: 'name',
      header: reportText('r.contact', 'Contact'),
      render: (r) => (
        <div>
          <div className="font-semibold text-[var(--text)]">{r.name}</div>
          <div className="text-xs text-[var(--muted)]">{role(r)}{r.email ? ` · ${r.email}` : ''}</div>
        </div>
      ),
    },
    { key: 'receivableCents', header: reportText('r.they-owe-you', 'They owe you'), align: 'right', render: (r) => formatCurrency(r.receivableCents, currency) },
    { key: 'payableCents', header: reportText('r.you-owe-them', 'You owe them'), align: 'right', render: (r) => formatCurrency(r.payableCents, currency) },
    {
      key: 'netCents',
      header: reportText('r.net', 'Net'),
      align: 'right',
      render: (r) => (
        <span className={`font-bold ${r.netCents > 0 ? 'text-[var(--pos)]' : r.netCents < 0 ? 'text-[var(--neg)]' : 'text-[var(--muted)]'}`}>
          {formatCurrency(r.netCents, currency)}
        </span>
      ),
    },
  ];

  return (
    <PartyBalanceBoundary readiness={readiness} partial={partial} server={Boolean(serverRows)}>
    <PartyReportLayout
      title={reportText('r.contact-balance-summary', 'Contact Balance Summary')}
      description={reportText('r.what-each-customer-and-vendor-owes-you-and-what', 'What each customer and vendor owes you and what you owe them, with one row for a business that is both.')}
      icon={Contact}
      totalLabel={reportText('r.net-owed-to-you-minus-owed-by-you', 'Net (owed to you minus owed by you)')}
      totalAmountCents={netCents}
      currency={currency}
      exportFilename="contact_balance_summary.csv"
      onExportCSV={exportCsv}
      exportDisabled={partial && !serverRows}
      searchTerm={searchTerm}
      onSearchChange={setSearchTerm}
      searchPlaceholder={reportText('r.search-contact-by-name-or-email', 'Search contact by name or email...')}
      asOfDate={asOfDate}
      onAsOfDateChange={setAsOfDate}
      columns={columns}
      data={shown}
      emptyMessage={partial && !serverRows ? reportText('r.party-balances-incomplete-empty', 'No matching contacts are in the loaded preview. The list may be incomplete.') : reportText('r.no-customers-or-vendors-match-the-search', 'No customers or vendors match the search.')}
      sumKeys={['receivableCents', 'payableCents', 'netCents']}
      getRowId={(r) => r.key}
      cappedCollections={serverRows ? [] : capped}
      cappedWhat={reportText('r.this-contact-balance-summary', 'this contact balance summary')}
      cappedTestId="contact-balance-summary-capped"
    />
    </PartyBalanceBoundary>
  );
};

export default ContactBalanceSummaryView;
