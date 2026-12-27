import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import React, { useState, useMemo } from 'react';
import { useLabelCatalog } from '../../hooks/useLabelCatalog';
import { savedLabelsOf } from '../../lib/labelSearch';
import { useSavedViewsStore, SavedViewFilter } from '../../stores/useSavedViewsStore';
import { getAbsoluteTotal } from '../../lib/txFilters';
import { useServerEntryQuery } from '../../hooks/useServerEntryQuery';
import { RangeReportSourceNote } from '../reporting/RangeReportSourceNote';
import { formatCurrency, getLocalDateISO, formatDate, resolveAccountName } from '../../lib/utils';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { ColumnDef } from '@tanstack/react-table';
import { Filter, Download, Bookmark } from 'lucide-react';
import { toast } from 'sonner';
import { Transaction } from '../../types';
import { Labelled } from '../ui/Labelled';
import { csvMoneyIn, downloadCsv } from '../../lib/csvExport';
import { ENTRY_QUERY_TEXT_MAX, typedAmountCents } from '../../lib/entryQuery';
import { useReportText } from '../reporting/useReportText';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { typedAmountText } from '../../lib/currencySign';
import { useEntryWho } from '../../areas/reports/ui/useEntryParties';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { sendOnEnter } from '../../lib/sendOnEnter';

// Credit note for Fava (MIT License) inspiration:
// Inspired by Fava (beancount/fava - MIT License) ad-hoc ledger query engine architecture.

export default function QueryView() {
  const t = useArea(ledgerWords);
  const reportText = useReportText();
  const { addSavedView } = useSavedViewsStore();
  const labelCatalog = useLabelCatalog();

  const [queryFilter, setQueryFilter] = useState<SavedViewFilter>({
    searchTerm: '',
    startDate: '',
    endDate: '',
    minAmountCents: undefined,
    maxAmountCents: undefined,
    accountIds: [],
    status: 'all'
  });

  // the minimum as typed: an amount the query cannot hold exactly is refused visibly, and the last good minimum
  // stays in force rather than the query running without one (CodeRabbit on #516)
  const [minText, setMinText] = useState('');
  // MU-01: the bound is compared with an entry's size in the books' currency, so it is read in its minor units
  const bookCurrency = useBookCurrency();
  const minRefused = minText.trim() !== '' && typedAmountCents(minText, bookCurrency) === undefined;
  // MU-01 (review on #1070): when the books' currency changes, the stored minimum is read again from the text in the
  // new currency's minor units (dropped when the new currency cannot hold it), never kept at the old scale
  const [minCurrency, setMinCurrency] = useState(bookCurrency);
  if (minCurrency !== bookCurrency) {
    setMinCurrency(bookCurrency);
    setQueryFilter(f => ({ ...f, minAmountCents: minText.trim() === '' ? undefined : typedAmountCents(minText, bookCurrency) }));
  }
  const [savedQueryName, setSavedQueryName] = useState('');
  const [showSaveModal, setShowSaveModal] = useState(false);
  const closeSaveModal = useGuardedClose(
    Boolean(savedQueryName.trim()),
    t('queryView.savedQuery'),
    () => {
      setShowSaveModal(false);
      setSavedQueryName('');
    },
    showSaveModal,
  );
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(closeSaveModal, showSaveModal);

  // L-123 step 5c: the server's matches when the loaded entries are capped (src/lib/entryQuery.ts is the filter)
  const { results: queryResults, source, total } = useServerEntryQuery(queryFilter);
  const whoOf = useEntryWho(queryResults);
  const accounts = useLedgerStore(s => s.accounts);

  // Define TanStack columns
  const columns = useMemo<ColumnDef<Transaction, unknown>[]>(() => [
    {
      accessorKey: 'date',
      header: reportText('r.rov.col.date', 'Date'),
      cell: (info) => <span className="font-mono text-[var(--text)]">{formatDate(info.getValue() as string)}</span>
    },
    {
      accessorKey: 'id',
      header: reportText('r.col-tx-id', 'Tx ID'),
      cell: (info) => <span className="font-mono font-bold text-[var(--text)]">{info.getValue() as string}</span>
    },
    {
      id: 'payee',
      accessorFn: whoOf,
      header: reportText('r.col-payee-entity', 'Payee / Entity'),
      cell: (info) => <span>{info.getValue() as string || info.row.original.description || 'N/A'}</span>
    },
    {
      accessorKey: 'lines',
      header: reportText('r.col-accounts-category', 'Accounts & Category'),
      cell: (info) => {
        const lines = info.getValue() as Transaction['lines'];
        if (!lines || lines.length === 0) return <span className="text-[var(--muted)]">{t('chartOfAccountsView.uncategorized')}</span>;
        const occurrences = new Map<string, number>();
        const displayedLines = lines.slice(0, 2).map(line => {
          const identity = line.id
            ? JSON.stringify(['id', line.id])
            : JSON.stringify(['content', line.accountId, line.accountName, line.description, line.category, line.amountCents]);
          const occurrence = occurrences.get(identity) || 0;
          occurrences.set(identity, occurrence + 1);
          return { line, key: JSON.stringify([identity, occurrence]) };
        });
        return (
          <div className="space-y-0.5">
            {displayedLines.map(({ line: l, key }) => (
              <div key={key} className="text-xs text-[var(--muted)]">
                <span className="font-semibold">{resolveAccountName(accounts, l.accountId, l.accountName)}</span> ({formatCurrency(l.amountCents, info.row.original.currency)})
              </div>
            ))}
            {lines.length > 2 && <div className="text-xs text-[var(--muted)]">{t('queryView.moreLines', { count: lines.length - 2 })}</div>}
          </div>
        );
      }
    },
    {
      id: 'total',
      header: reportText('r.amount', 'Amount'),
      accessorFn: entry => getAbsoluteTotal(entry, bookCurrency),
      cell: (info) => {
        return <div className="text-end font-mono font-bold tabular-nums text-[var(--text)]">{formatCurrency(getAbsoluteTotal(info.row.original, bookCurrency), bookCurrency)}</div>;
      }
    }
  ], [reportText, bookCurrency, t, whoOf, accounts]);

  // CSV Export
  const handleExportCSV = () => {
    if (queryResults.length === 0) {
      toast.error(t('queryView.noResultsExport'));
      return;
    }

    downloadCsv(`ledger_query_${getLocalDateISO()}.csv`,
      ['Date', 'Transaction ID', 'Payee', 'Description', 'Amount'],
      queryResults.map(tx => [tx.date, tx.id, whoOf(tx), tx.description || '', csvMoneyIn(bookCurrency)(getAbsoluteTotal(tx, bookCurrency))]));
    toast.success(t('queryView.queryResultsExportedCsv'));
  };

  const handleSaveQuery = () => {
    if (!savedQueryName.trim()) {
      toast.error(t('queryView.pleaseEnterQueryName'));
      return;
    }

    addSavedView({
      name: savedQueryName,
      description: 'Saved custom ad-hoc ledger query',
      filter: { ...queryFilter, ...savedLabelsOf(queryFilter.searchTerm || '', labelCatalog) },
      targetTab: 'transactions'
    });

    toast.success(t('queryView.querySavedYourViewsLibrary'));
    setShowSaveModal(false);
    setSavedQueryName('');
  };

  return (
    <div className="p-6 md:p-8 space-y-8 max-w-7xl mx-auto">
      <RangeReportSourceNote source={source} testId="query-source" what={t('queryView.theseMatches')} />
      {total > queryResults.length && <p className="text-xs text-[var(--muted)]" data-testid="query-limited">{t('queryView.showingFirstMatchingEntriesNarrow', { count: queryResults.length, total })}</p>}
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-[var(--line)]">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-[var(--text)] tracking-tight">{t('queryView.adHocDeterministicQueryBuilder')}</h1>
            <span className="px-2.5 py-0.5 bg-[var(--brass-soft)] border border-[var(--brass-line)] text-[var(--brass-text)] text-xs font-bold rounded-full uppercase">
              {t('queryView.favaBqlSpec')}
            </span>
          </div>
          <p className="text-xs text-[var(--muted)] font-medium mt-1">
            {t('queryView.buildRepeatableLedgerQueriesAcross')}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => setShowSaveModal(true)}
            className="px-4 py-2 bg-[var(--panel)] hover:bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] font-bold text-xs rounded-xl transition-all flex items-center gap-1.5 shadow-2xs cursor-pointer"
          >
            <Bookmark aria-hidden="true" size={14} className="text-[var(--brass-text)]" />
            <span>{t('queryView.saveQuery')}</span>
          </button>
          <button
            onClick={handleExportCSV}
            className="px-4 py-2 bg-[var(--brass)] hover:bg-[var(--brass)] text-[var(--on-brass)] font-bold text-xs rounded-xl transition-all flex items-center gap-1.5 shadow-2xs cursor-pointer"
          >
            <Download aria-hidden="true" size={14} />
            <span>{t('accountantQueueView.exportCsv')}</span>
          </button>
        </div>
      </div>

      {/* Query Filter Controls Box */}
      <div className="p-6 bg-[var(--panel)] border border-[var(--line)] rounded-2xl shadow-2xs space-y-4">
        <div className="flex items-center justify-between border-b border-[var(--line)] pb-3">
          <h2 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider flex items-center gap-2">
            <Filter aria-hidden="true" size={14} className="text-[var(--brass-text)]" />
            <span>{t('queryView.queryFiltersCriteria')}</span>
          </h2>
          <button
            onClick={() => { setMinText(''); setQueryFilter({ searchTerm: '', startDate: '', endDate: '', minAmountCents: undefined, maxAmountCents: undefined, accountIds: [], status: 'all' }); }}
            className="text-xs text-[var(--muted)] hover:text-[var(--muted)] font-medium"
          >
            {t('queryView.resetAll')}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div>
            <Labelled labelClassName="block text-xs font-semibold text-[var(--text)] mb-1" label={t('queryView.textSearch')}>
              <input
                type="text"
                value={queryFilter.searchTerm || ''}
                maxLength={ENTRY_QUERY_TEXT_MAX}
                aria-describedby="query-text-limit"
                onChange={e => setQueryFilter({ ...queryFilter, searchTerm: e.target.value.slice(0, ENTRY_QUERY_TEXT_MAX) })}
                placeholder={t('queryView.searchPayeeMemoTx')}
                className="input-field w-full px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-xs font-medium focus:outline-none focus:ring-2 focus:ring-[var(--focus)]"
              />
            </Labelled>
            {/* the server takes at most this much search text (CodeRabbit on #516) */}
            <p id="query-text-limit" className="mt-1 text-xs text-[var(--muted)]">{t('queryView.upCharacters', { entryQueryTextMax: ENTRY_QUERY_TEXT_MAX })}</p>
          </div>

          <div>
            <Labelled labelClassName="block text-xs font-semibold text-[var(--text)] mb-1" label={t('queryView.startDate')}>
              <input
                type="date"
                value={queryFilter.startDate || ''}
                onChange={e => setQueryFilter({ ...queryFilter, startDate: e.target.value })}
                className="input-field w-full px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-xs font-medium focus:outline-none focus:ring-2 focus:ring-[var(--focus)]"
              />
            </Labelled>
          </div>

          <div>
            <Labelled labelClassName="block text-xs font-semibold text-[var(--text)] mb-1" label={t('queryView.endDate')}>
              <input
                type="date"
                value={queryFilter.endDate || ''}
                onChange={e => setQueryFilter({ ...queryFilter, endDate: e.target.value })}
                className="input-field w-full px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-xs font-medium focus:outline-none focus:ring-2 focus:ring-[var(--focus)]"
              />
            </Labelled>
          </div>

          <div>
            <Labelled labelClassName="block text-xs font-semibold text-[var(--text)] mb-1" label={t('queryView.minAmount', { bookCurrency })}>
              <input
                type="number"
                value={minText}
                aria-invalid={minRefused}
                aria-describedby={minRefused ? 'query-min-refused' : undefined}
                onChange={e => {
                  const text = e.target.value;
                  setMinText(text);
                  if (text.trim() === '') { setQueryFilter({ ...queryFilter, minAmountCents: undefined }); return; }
                  const cents = typedAmountCents(text, bookCurrency);
                  if (cents !== undefined) setQueryFilter({ ...queryFilter, minAmountCents: cents });
                }}
                placeholder="0.00"
                className="input-field w-full px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-xs font-medium focus:outline-none focus:ring-2 focus:ring-[var(--focus)]"
              />
            </Labelled>
            {minRefused && (
              <p id="query-min-refused" role="alert" data-testid="query-min-refused" className="mt-1 text-xs text-[var(--neg)]">
                {queryFilter.minAmountCents === undefined ? t('queryView.amountCannotBeUsedAs') : t('queryView.amountCannotBeUsedAs2')}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Query Results Table */}
      <TanStackDataGrid
        caption={t('queryView.queryResults')}
        data={queryResults}
        columns={columns}
        pageSize={15}
        searchPlaceholder={t('queryView.filterExecutedQueryResults')}
      />

      {/* Save Query Modal */}
      {showSaveModal && (
        <div {...overlayDialogProps} className="fixed inset-0 z-50 bg-[var(--surface)]/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-[var(--panel)] rounded-xl shadow-2xl border border-[var(--line)] p-6 max-w-md w-full">
            <h2 id={overlayTitleId} className="text-base font-bold text-[var(--text)] mb-2">{t('queryView.saveCustomLedgerQuery')}</h2>
            <p className="text-xs text-[var(--muted)] mb-4">{t('queryView.savedQueriesCanBeExecuted')}</p>
            <input aria-label={t('queryView.savedQueryName')}
              type="text"
              value={savedQueryName}
              onChange={e => setSavedQueryName(e.target.value)}
              onKeyDown={sendOnEnter(() => void handleSaveQuery())}
              placeholder={t('queryView.eGTransactions5kQ3', { amount: typedAmountText(5000, bookCurrency) })}
              className="input-field w-full px-3.5 py-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-xs font-semibold text-[var(--text)] mb-6 focus:outline-none focus:ring-2 focus:ring-[var(--focus)]"
            />
            <div className="flex items-center justify-end gap-3">
              <button
                onClick={closeSaveModal}
                className="px-4 py-2 text-xs font-bold text-[var(--muted)] hover:bg-[var(--surface)] rounded-xl"
              >
                {t('journalEntryModal.cancel')}
              </button>
              <button
                onClick={handleSaveQuery}
                className="px-4 py-2 text-xs font-bold btn-tonal hover:bg-[var(--brass)] rounded-xl shadow-xs"
              >
                {t('queryView.savePreset')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
