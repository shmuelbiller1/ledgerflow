import { RowTable } from '../ui/RowTable';
import { useKeptState } from '../../hooks/useKeptState';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import React, { useState, useMemo } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { workspaceYearMonth } from '../../lib/calendarDate';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import { computeGeneralLedger } from '../../server/reports/computeReports';
import { useServerGeneralLedger } from '../../hooks/useServerGeneralLedger';
import { RangeReportSourceNote } from '../reporting/RangeReportSourceNote';
import ReportEmptyState from '../reporting/ReportEmptyState';
import { Search, BookOpen, Printer } from 'lucide-react';
import { Labelled } from '../ui/Labelled';
import { usePagedRows } from '../../hooks/usePagedRows';
import { ShowMoreRows } from '../common/ShowMoreRows';
import { printElementById } from '../../lib/printRoot';
import { useReportDates } from '../reporting/useReportDates';
import { labelFilterScreenWords } from '../../lib/labelFilterRows';
import { useReportLabelFilter } from '../reporting/ReportLabelFilter';
import { LabelExpressionError, resolveLabelExpression, scopeTransactionsToExpression, singleLabelExpression } from '../../lib/labelExpression';
import { isTransactionInDateRange } from '../../lib/txFilters';
import { useReportText } from '../reporting/useReportText';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { serverAnswer } from '../../locales/serverAnswer';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { ownFieldValue, type CustomFieldDef } from '../../lib/customFields';
import { stateWord } from '../../lib/stateWord';

const NO_FIELDS: CustomFieldDef[] = [];

function keyedLedgerEntries(entries: ReturnType<typeof computeGeneralLedger>['accounts'][number]['entries']) {
  const occurrences = new Map<string, number>();
  return entries.map(entry => {
    const content = JSON.stringify([
      entry.transactionId, entry.date, entry.description, entry.reference, entry.debitCents, entry.creditCents
    ]);
    const occurrence = occurrences.get(content) || 0;
    occurrences.set(content, occurrence + 1);
    return { entry, key: JSON.stringify([content, occurrence]) };
  });
}

type LedgerAccount = ReturnType<typeof computeGeneralLedger>['accounts'][number];

/** One account's ledger. #642: a busy account (the bank) draws its first page of lines at once; printing draws them all. */
function AccountLedgerCard({ acc, resetKey, dateText }: { acc: LedgerAccount; resetKey: string; dateText: (date: string) => string }) {
  const words = useArea(ledgerWords);
  const bookCurrency = useBookCurrency();
  const reportText = useReportText();
  const defs = useAuthStore(s => (s.getCurrentWorkspace()?.customFields as CustomFieldDef[] | undefined) ?? NO_FIELDS);
  // OR-3: the owner's own fields of an entry, each one that a line of this account fills in
  const own = useMemo(() => defs.filter(def => def.entityType === 'journal' && acc.entries.some(entry => ownFieldValue(def, entry.own) !== undefined)), [defs, acc.entries]);
  const keyed = useMemo(() => keyedLedgerEntries(acc.entries), [acc.entries]);
  // fifty lines per account at first: a ledger of forty accounts would otherwise draw thousands of rows at once
  const paged = usePagedRows(keyed, resetKey, undefined, 50);
  return (
    <div className="border border-[var(--line)] rounded-xl overflow-hidden bg-[var(--panel)] shadow-2xs">
      {/* Account Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-4 bg-[var(--surface)]/50 border-b border-[var(--line)]">
        <div>
          <span className="text-xs font-mono px-2 py-0.5 rounded-md bg-[var(--elevated)] dark:bg-[var(--surface)] text-[var(--text)] mr-2 font-bold">
            {acc.accountCode || reportText('r.n-a', 'N/A')}
          </span>
          <span className="text-sm font-bold text-[var(--text)]">
            {acc.accountName}
          </span>
          <span className="text-xs text-[var(--muted)] ml-2 capitalize">
            ({stateWord(acc.type)}{acc.category ? ` • ${acc.category}` : ''})
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 sm:gap-6 text-xs font-mono">
          <div>
            <span className="text-[var(--muted)] mr-1">{reportText('r.opening', 'Opening:')}</span>
            <span className="font-semibold text-[var(--text)]">
              {formatCurrency(acc.openingBalanceCents, bookCurrency)}
            </span>
          </div>
          <div>
            <span className="text-[var(--muted)] mr-1">{reportText('r.period-debits', 'Period Debits:')}</span>
            <span className="font-semibold text-[var(--pos)]">
              +{formatCurrency(acc.periodDebitsCents, bookCurrency)}
            </span>
          </div>
          <div>
            <span className="text-[var(--muted)] mr-1">{reportText('r.period-credits', 'Period Credits:')}</span>
            <span className="font-semibold text-[var(--neg)]">
              -{formatCurrency(acc.periodCreditsCents, bookCurrency)}
            </span>
          </div>
          <div className="pl-2 border-l border-[var(--line)]">
            <span className="text-[var(--muted)] mr-1">{reportText('r.ending', 'Ending:')}</span>
            <span className="font-bold text-[var(--text)]">
              {formatCurrency(acc.endingBalanceCents, bookCurrency)}
            </span>
          </div>
        </div>
      </div>

      {/* Entries Table */}
      {acc.entries.length === 0 ? (
        <div className="p-4 text-center text-xs text-[var(--muted)]">
          {reportText('r.no-transactions-recorded-in-selected-period', 'No transactions recorded in selected period')}
        </div>
      ) : (
        <div className="overflow-x-auto" role="region" aria-label={`${reportText('r.general-ledger', 'General Ledger')}: ${acc.accountName}`} tabIndex={0}>{/* NOSONAR: named, keyboard-scrollable schedule */}
          <RowTable
            windowed /* D-61: long list, drawn near the screen only */
            caption={reportText('r.general-ledger', 'General Ledger')}
            captionClassName="sr-only"
            tableClassName="w-full text-left text-xs"
            headRowClassName="border-b border-[var(--line)] bg-[var(--surface)]/50 dark:bg-[var(--surface)]/40 text-[var(--muted)] font-semibold uppercase text-xs"
            bodyClassName="divide-y divide-[var(--line)]/60 font-mono"
            rowClassName="hover:bg-[var(--elevated)]/30"
            rows={paged.visible}
            rowKey={({ key }) => key}
            rowHeaderClassName="font-normal text-start"
            columns={[
              {
                header: reportText('r.date-2', 'Date'),
                headClassName: 'py-2.5 px-4', className: 'py-2 px-4 text-[var(--muted)] whitespace-nowrap',
                cell: ({ entry }) => dateText(entry.date),
              },
              {
                header: reportText('r.description', 'Description'),
                headClassName: 'py-2.5 px-4',
                rowHeader: true,
                className: 'py-2 px-4 text-[var(--text)] font-sans font-medium',
                cell: ({ entry }) => entry.description,
              },
              {
                header: reportText('r.reference', 'Reference'),
                headClassName: 'py-2.5 px-4', className: 'py-2 px-4 text-[var(--muted)]',
                cell: ({ entry }) => entry.reference || '-',
              },
              ...own.map(def => ({
                key: `own:${def.key}`,
                header: def.label,
                headClassName: 'py-2.5 px-4', className: 'py-2 px-4 text-[var(--text)] font-sans',
                cell: ({ entry }: (typeof keyed)[number]) => {
                  const value = ownFieldValue(def, entry.own);
                  return <bdi>{value === undefined ? '-' : def.type === 'date' ? dateText(String(value)) : String(value)}</bdi>;
                },
              })),
              {
                header: reportText('r.debit', 'Debit'),
                headClassName: 'py-2.5 px-4 text-right', className: 'py-2 px-4 text-right text-[var(--pos)]',
                cell: ({ entry }) => (entry.debitCents > 0 ? formatCurrency(entry.debitCents, bookCurrency) : '-'),
              },
              {
                header: reportText('r.credit', 'Credit'),
                headClassName: 'py-2.5 px-4 text-right', className: 'py-2 px-4 text-right text-[var(--neg)]',
                cell: ({ entry }) => (entry.creditCents > 0 ? formatCurrency(entry.creditCents, bookCurrency) : '-'),
              },
              {
                header: reportText('r.running-balance', 'Running Balance'),
                headClassName: 'py-2.5 px-4 text-right', className: 'py-2 px-4 text-right font-bold text-[var(--text)]',
                cell: ({ entry }) => formatCurrency(entry.runningBalanceCents, bookCurrency),
              },
            ]}
          />
          <ShowMoreRows shown={paged.visible.length} total={paged.total} noun={words('generalLedgerView.lines')} onMore={paged.more} onAll={paged.all} />
        </div>
      )}
    </div>
  );
}

export default function GeneralLedgerView({ startDate: pageStartDate, endDate: pageEndDate, embedded = false }: { startDate?: string; endDate?: string; embedded?: boolean } = {}) {
  const reportText = useReportText();
  const words = useArea(ledgerWords);
  const accounts = useLedgerStore(s => s.accounts);
  const reportDates = useReportDates();

  const [startDate, setStartDate] = usePageSyncedState(JSON.stringify([pageStartDate, pageEndDate]), pageStartDate || undefined, `${workspaceYearMonth().year}-01-01`);
  const [endDate, setEndDate] = usePageSyncedState(JSON.stringify([pageStartDate, pageEndDate]), pageEndDate || undefined, getLocalDateISO());
  // Follow the Reports page period when it gives one
  const [selectedAccountId, setSelectedAccountId] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useKeptState('generalLedger.search', '');

  // L-123 step 5a: the server's ledger when the loaded entries are capped; one account is picked from it
  const { ledger: wholeLedger, source } = useServerGeneralLedger(startDate, endDate);
  // EU-E4: one label's lines only. Built from the loaded entries, so it is offered only when none are left out
  const capped = useLedgerStore(s => Boolean(s.truncatedCollections?.transactions));
  const { filter: labelFilter, control: labelControl, dimensions: labelDimensions, nodes } = useReportLabelFilter({ several: true });
  const allTransactions = useLedgerStore(s => s.transactions);
  // the books' currency: an entry with no stored home amount is converted (and a split line split) in it, as the server does
  const booksCurrency = useAuthStore(s => s.getCurrentWorkspace()?.currency);
  // RCC-1: the filter is resolved and applied as the server's general ledger does (labelExpression.ts), so a value
  // the label does not have is said (as the route refuses it), never shown as an empty ledger
  const labelScope = useMemo((): { transactions?: typeof allTransactions; refusal?: string } | null => {
    const expr = capped ? null : singleLabelExpression(labelFilter);
    if (!expr) return null;
    try {
      // entries up to the end date (earlier ones make the opening balance), as the server's ledger loads them: a later
      // entry cannot change this ledger, so its label is not checked (Codex P2 on #1349: an April "Twin" refused March)
      const through = (allTransactions || []).filter(t => !endDate || isTransactionInDateRange(t, undefined, endDate));
      return { transactions: scopeTransactionsToExpression(through, resolveLabelExpression(expr, { dimensions: labelDimensions, nodes, homeCurrency: booksCurrency })) };
    } catch (err) {
      if (err instanceof LabelExpressionError) return { refusal: serverAnswer(err.message) };
      throw err;
    }
  }, [capped, labelFilter, allTransactions, labelDimensions, nodes, booksCurrency, endDate]);
  const labelRefusal = labelScope?.refusal;
  const ledger = useMemo(() => (labelScope
    // the chart's opening balance belongs to the whole company, not to one label: it is left out here
    ? computeGeneralLedger(accounts.map(a => ({ ...a, openingBalanceCents: 0 })), labelScope.transactions || [], startDate, endDate, undefined, undefined, booksCurrency)
    : wholeLedger), [labelScope, accounts, startDate, endDate, wholeLedger, booksCurrency]);
  const glData = useMemo(() => (selectedAccountId === 'all' ? ledger : { ...ledger, accounts: ledger.accounts.filter(a => a.accountId === selectedAccountId) }),
    [ledger, selectedAccountId]);

  const filteredAccounts = useMemo(() => {
    if (!searchTerm) return glData.accounts;
    const term = searchTerm.toLowerCase();
    return glData.accounts.filter(a => 
      a.accountName.toLowerCase().includes(term) ||
      a.accountCode.toLowerCase().includes(term) ||
      a.category.toLowerCase().includes(term)
    );
  }, [glData.accounts, searchTerm]);

  // Row pagination resets when the requested period or account search changes.
  // This is an internal hook key; it is never displayed as a reader-facing date.
  const paginationKey = [startDate, endDate, searchTerm].join('|');

  return (
    <div className="w-full min-w-0 p-4 sm:p-6 space-y-6 max-w-7xl mx-auto">
      <div id="general-ledger-sheet" data-print-root={embedded ? undefined : ''} className="min-w-0 space-y-6">
        <div className="hidden print:block">
          <h1 className="text-xl font-bold">{reportText('r.general-ledger', 'General Ledger')}</h1>
          <p className="text-xs">{selectedAccountId === 'all' ? reportText('r.all-accounts', 'All accounts') : accounts.find(a => a.id === selectedAccountId)?.name || reportText('r.account', 'Account')} · {reportDates.periodText(startDate, endDate)}</p>
          {labelFilter && !capped && <p className="text-xs">{reportText('r.only', 'Only')} {labelFilter.and || labelFilter.beneath ? labelFilterScreenWords(labelFilter, labelDimensions) : `${labelFilter.dimensionId} = ${labelFilter.value}`}{reportText('r.opening-balances-not-carried-by-a-label-are-left', '; opening balances not carried by a label are left out.')}</p>}
        </div>
      <RangeReportSourceNote source={source} testId="general-ledger-source" what={reportText('r.these-balances-and-lines', 'these balances and lines')} />
      {/* Header */}
      <div data-print-hide className="flex flex-wrap items-start sm:items-center justify-between gap-4 border-b border-[var(--line)] pb-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-[var(--brass)]/10 text-[var(--brass-text)] dark:text-[var(--brass-text)]">
            <BookOpen aria-hidden="true" className="w-6 h-6" />
          </div>
          <div>
            {embedded
              ? <h2 className="text-xl font-bold text-[var(--text)]">{reportText('r.general-ledger', 'General Ledger')}</h2>
              : <h1 className="text-xl font-bold text-[var(--text)]">{reportText('r.general-ledger', 'General Ledger')}</h1>}
            <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)]">
              {reportText('r.complete-itemized-transaction-ledger-for-all-cha', 'Complete itemized transaction ledger for all chart of accounts')}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => embedded ? window.print() : printElementById('general-ledger-sheet')}
          className="btn-tonal print:hidden"
        >
          <Printer aria-hidden="true" className="w-4 h-4" />
          {reportText('r.print-ledger', 'Print Ledger')}
        </button>
      </div>

      {/* Filter Bar */}
      <div data-print-hide className="flex flex-wrap items-center justify-between gap-4 p-4 bg-[var(--surface)]/60 rounded-xl border border-[var(--line)]">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase mb-1" label={reportText('r.from', 'From')}>
              <input
                type="date"
                value={startDate}
                onChange={e => setStartDate(e.target.value)}
                className="input-field min-h-11 px-3 py-1.5 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
              />
            </Labelled>
          </div>
          <div>
            <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase mb-1" label={reportText('r.to', 'To')}>
              <input
                type="date"
                value={endDate}
                onChange={e => setEndDate(e.target.value)}
                className="input-field min-h-11 px-3 py-1.5 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
              />
            </Labelled>
          </div>
          <div>
            <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase mb-1" label={reportText('r.account', 'Account')}>
              <select
                value={selectedAccountId}
                onChange={e => setSelectedAccountId(e.target.value)}
                className="input-field min-h-11 px-3 py-1.5 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)] max-w-full"
              >
                <option value="all">{reportText('r.all-accounts-2', 'All Accounts (')}{accounts.length})</option>
                {accounts.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.code ? `${a.code} - ${a.name}` : a.name}
                  </option>
                ))}
              </select>
            </Labelled>
          </div>
          {/* EU-E4: hidden, not ignored, when entries are left out of this browser */}
          {!capped && labelControl && <div className="w-full sm:w-56">{labelControl}</div>}
        </div>

        <div className="relative w-full sm:w-auto">
          <Search aria-hidden="true" className="w-4 h-4 absolute left-3 top-3.5 text-[var(--muted)]" />
          <input aria-label={reportText('r.search-gl-accounts', 'Search GL accounts')}
            type="text"
            placeholder={reportText('r.search-gl-accounts-2', 'Search GL accounts...')}
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            className="input-field min-h-11 pl-9 pr-3 py-1.5 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)] w-full sm:w-56"
          />
        </div>
      </div>

      {labelRefusal && (
        <div role="alert" data-testid="gl-label-refusal" className="rounded-xl border border-[var(--warn-line)] bg-[var(--warn-soft)] p-4 text-sm text-[var(--warn)] dark:border-[var(--warn-line)] dark:text-[var(--warn)]">
          {labelRefusal}
        </div>
      )}
      {/* Account Ledgers List */}
      <div className="min-w-0 space-y-6">
        {!labelRefusal && filteredAccounts.length === 0 && (
          <ReportEmptyState
            title={searchTerm.trim() ? words('chartOfAccountsView.noAccountsMatchSearch') : reportText('r.no-accounts-found', 'No accounts found')}
            description={searchTerm.trim() ? words('chartOfAccountsView.tryAnotherAccountNameCode') : reportText('r.set-up-the-chart-of-accounts-then-add-an-entry-o', 'Set up the chart of accounts, then add an entry or choose another date.')}
            actionLabel={searchTerm.trim() ? words('chartOfAccountsView.clearSearch') : undefined}
            onAction={searchTerm.trim() ? () => setSearchTerm('') : undefined}
          />
        )}
        {!labelRefusal && filteredAccounts.map(acc => <AccountLedgerCard key={acc.accountId} acc={acc} resetKey={paginationKey} dateText={reportDates.dateText} />)}
      </div>
      </div>
    </div>
  );
}
