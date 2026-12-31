import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import React, { useState, useMemo } from 'react';
import { LucideIcon } from 'lucide-react';
import type { LedgerState } from '../../stores/useLedgerStore';
import { isCollectionCapped, type LedgerKey } from '../../lib/ledgerCollections';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { PartyReportLayout, ColumnDef } from './PartyReportLayout';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import { getFiscalYearBounds } from '../../lib/fiscalCalendar';
import { PartyTransactionRow } from '../../server/reports/partyReports';
import { toast } from 'sonner';
import { csvMoneyForBook, downloadCsv } from '../../lib/csvExport';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useCurrentReportReadiness } from '../../hooks/useCurrentReportReadiness';
import { usePartialReportInputs } from '../../hooks/usePartialReportInputs';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { LoadingState } from '../ui/LoadingState';
import { useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { stateWord } from '../../lib/stateWord';

/**
 * Configuration for a party-transaction report (customer or vendor).
 *
 * TransactionsByCustomerView and TransactionsByVendorView were near-duplicates
 * (58% duplicated lines each). They share every behaviour — date syncing,
 * search/filter, CSV export, paged layout — and differ only in domain specifics
 * (which store collections, which compute function, which type strings and
 * colours, which labels). This component takes those specifics as a config so the
 * shared logic lives in one place.
 */
export interface TransactionsByPartyConfig<P, D1, D2> {
  title: string;
  description: string;
  icon: LucideIcon;
  /** The party's name in the exported file (e.g. 'Customer' / 'Vendor'). */
  partyHeader: string;
  /** Column header for the party name on the screen. */
  partyLabel: string;
  /** Document type treated as income on this view ('Invoice' / 'Bill'). */
  incomeType: string;
  /** Footer label for the income total. */
  incomeLabel: string;
  /** Document type treated as a payment on this view ('Payment' / 'Vendor Payment'). */
  paymentType: string;
  /** Footer label for the payment total. */
  paymentLabel: string;
  exportFilename: string;
  toastMessage: string;
  searchPlaceholder: string;
  emptyMessage: string;
  partyStore: (state: LedgerState) => P[];
  docStore1: (state: LedgerState) => D1[];
  docStore2: (state: LedgerState) => D2[];
  paymentStore: (state: LedgerState) => LedgerState['payments'];
  collections: LedgerKey[];
  computeFn: (
    parties: P[],
    docs1: D1[],
    payments: LedgerState['payments'],
    docs2: D2[],
    baseCurrency: string,
    startDate?: string,
    endDate?: string,
  ) => PartyTransactionRow[];
  /** Tailwind colour classes per transaction type string. */
  typeColors: Record<string, string>;
  /** R-11: what the rows make, for the capped-lists sentence, e.g. "these customer transactions". */
  cappedWhat?: string;
}

export function TransactionsByPartyView<P, D1, D2>({
  config,
  startDate: pageStartDate,
  endDate: pageEndDate,
}: {
  config: TransactionsByPartyConfig<P, D1, D2>;
  startDate?: string;
  endDate?: string;
}) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const {
    title,
    description,
    icon,
    partyHeader,
    partyLabel,
    incomeType,
    incomeLabel,
    paymentType,
    paymentLabel,
    exportFilename,
    toastMessage,
    searchPlaceholder,
    emptyMessage,
    partyStore,
    docStore1,
    docStore2,
    paymentStore,
    collections,
    computeFn,
    typeColors,
    cappedWhat = t('partyTransactionsShared.listTransactions'),
  } = config;

  // the row's type is compared and totalled as it is saved; only the name on screen is translated
  const typeLabels: Record<string, string> = {
    Invoice: t('partyTransactionsShared.type.Invoice'),
    'Credit Note': t('partyTransactionsShared.type.CreditNote'),
    Payment: t('partyTransactionsShared.type.Payment'),
    Bill: t('partyTransactionsShared.type.Bill'),
    'Vendor Credit': t('partyTransactionsShared.type.VendorCredit'),
    'Vendor Payment': t('partyTransactionsShared.type.VendorPayment'),
  };

  const parties = useLedgerStore(partyStore);
  const docs1 = useLedgerStore(docStore1);
  const payments = useLedgerStore(paymentStore);
  const docs2 = useLedgerStore(docStore2);
  const currency = useBookCurrency();
  // #910 family: the rows are summed in the book currency, so the file's decimals come from it
  const moneyCell = csvMoneyForBook(currency);
  const truncatedCollections = useLedgerStore(s => s.truncatedCollections);
  useLedgerCollections(...collections);
  const { current, ready, health } = useCurrentReportReadiness(collections);
  const partial = usePartialReportInputs(collections);
  // R-11 / #926: the lists this list is built from, named when one of them was capped in this browser
  const capped = useMemo(
    () => collections.filter(key => isCollectionCapped(truncatedCollections, key)),
    [collections, truncatedCollections],
  );
  const [searchTerm, setSearchTerm] = useState('');

  const [startDate, setStartDate] = usePageSyncedState(
    JSON.stringify([pageStartDate, pageEndDate]),
    pageStartDate || undefined,
    () => {
      const params = new URLSearchParams(window.location.search);
      return params.get('startDate') || getFiscalYearBounds().startDate;
    },
  );
  const [endDate, setEndDate] = usePageSyncedState(
    JSON.stringify([pageStartDate, pageEndDate]),
    pageEndDate || undefined,
    () => {
      const params = new URLSearchParams(window.location.search);
      return params.get('endDate') || getFiscalYearBounds().endDate;
    },
  );

  const handleStartDateChange = (val: string) => {
    setStartDate(val);
    const url = new URL(window.location.href);
    if (val) url.searchParams.set('startDate', val);
    else url.searchParams.delete('startDate');
    window.history.replaceState({}, '', url.toString());
  };

  const handleEndDateChange = (val: string) => {
    setEndDate(val);
    const url = new URL(window.location.href);
    if (val) url.searchParams.set('endDate', val);
    else url.searchParams.delete('endDate');
    window.history.replaceState({}, '', url.toString());
  };

  const rows = useMemo<PartyTransactionRow[]>(() => {
    return computeFn(parties, docs1, payments, docs2, currency, startDate || undefined, endDate || undefined);
  }, [parties, docs1, payments, docs2, startDate, endDate, computeFn, currency]);

  const filteredRows = useMemo(() => {
    if (!searchTerm.trim()) return rows;
    const term = searchTerm.trim().toLowerCase();
    return rows.filter((r) =>
      r.partyName.toLowerCase().includes(term) ||
      r.reference.toLowerCase().includes(term) ||
      r.type.toLowerCase().includes(term),
    );
  }, [rows, searchTerm]);

  const totalAmountCents = useMemo(() => {
    return filteredRows.filter((r) => r.type === incomeType).reduce((sum, r) => sum + r.amountCents, 0);
  }, [filteredRows, incomeType]);

  const totalPaidCents = useMemo(() => {
    return filteredRows.filter((r) => r.type === paymentType).reduce((sum, r) => sum + Math.abs(r.amountCents), 0);
  }, [filteredRows, paymentType]);

  const handleExportCSV = () => {
    if (!ready || partial) return;
    downloadCsv(`${exportFilename}_${getLocalDateISO()}.csv`, [
      'Date',
      `${partyHeader} Name`,
      'Type',
      'Reference / Number',
      'Status',
      'Amount',
    ], filteredRows.map((r) => [r.date, r.partyName, r.type, r.reference, r.status, moneyCell(r.amountCents)]));
    toast.success(toastMessage);
  };

  const columns: ColumnDef<PartyTransactionRow>[] = [
    {
      key: 'date',
      header: reportText('r.date-2', 'Date'),
      className: 'whitespace-nowrap font-mono',
    },
    {
      key: 'partyName',
      header: partyLabel,
      render: (item) => (
        <span className="font-medium text-[var(--text)]">
          {item.partyName}
        </span>
      ),
    },
    {
      key: 'type',
      header: reportText('r.type', 'Type'),
      render: (item) => (
        <span
          className={`px-2 py-0.5 rounded text-xs font-semibold ${
            typeColors[item.type] ??
            'bg-[var(--surface)] text-[var(--text)] dark:bg-[var(--surface)]/30 dark:text-[var(--faint)]'
          }`}
        >
          {typeLabels[item.type] ?? item.type}
        </span>
      ),
    },
    {
      key: 'reference',
      header: reportText('r.number-ref', 'Number / Ref'),
      className: 'font-mono text-[var(--muted)]',
    },
    {
      key: 'status',
      header: reportText('r.status', 'Status'),
      render: (item) => (
        <span className="capitalize text-xs text-[var(--muted)] dark:text-[var(--faint)]">
          {stateWord(item.status)}
        </span>
      ),
    },
    {
      key: 'amountCents',
      header: reportText('r.amount', 'Amount'),
      align: 'right',
      render: (item) => (
        <span className={`font-bold ${
          item.amountCents < 0 ? 'text-[var(--pos)]' : 'text-[var(--text)]'
        }`}>
          {formatCurrency(item.amountCents, currency)}
        </span>
      ),
    },
  ];

  if (current && health.failedKeys.length) return <ScreenDataNotice failedKeys={health.failedKeys} message={health.message} onRetry={health.retry} />;
  if (!ready) return <LoadingState label={reportText('r.loading-report-records', 'Loading report records…')} />;

  return (
    <>
    {partial && <p role="status">{reportText('r.party-report-partial', 'Loaded records may be incomplete. Figures are provisional; CSV export is disabled.')}</p>}
    <PartyReportLayout
      title={title}
      description={description}
      icon={icon}
      totalLabel={incomeLabel}
      totalAmountCents={totalAmountCents}
      secondaryTotalLabel={paymentLabel}
      secondaryTotalCents={totalPaidCents}
      exportFilename={exportFilename}
      onExportCSV={handleExportCSV}
      exportDisabled={partial}
      searchTerm={searchTerm}
      onSearchChange={setSearchTerm}
      searchPlaceholder={searchPlaceholder}
      startDate={startDate}
      endDate={endDate}
      onStartDateChange={handleStartDateChange}
      onEndDateChange={handleEndDateChange}
      columns={columns}
      data={filteredRows}
      emptyMessage={partial ? reportText('r.party-transactions-incomplete-empty', 'No matching transactions are in the loaded preview. The list is incomplete; CSV export is disabled.') : emptyMessage}
      getRowId={(item) => item.id}
      cappedCollections={capped}
      cappedWhat={cappedWhat}
      cappedTestId="transactions-by-party-capped"
    />
    </>
  );
}
