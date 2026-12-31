import { AccountChoice } from '../ui/AccountChoice';
import React, { useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useUIStore } from '../../stores/useUIStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { CappedCollectionsNote } from '../common/LoadedEntriesOnlyNote';
import { formatCurrency, formatDate, getLocalDateISO } from '../../lib/utils';
import { isCashAccount } from '../../lib/txFilters';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import { bankClearance } from '../../areas/banking/domain/bankClearance';
import { csvMoneyForBook } from '../../lib/csvExport';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import type { ColumnDef } from '@tanstack/react-table';
import { useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';

type ClearanceRow = ReturnType<typeof bankClearance>['rows'][number];

const COLLECTIONS = ['accounts', 'transactions', 'bankLines', 'reconciliations'] as const;

const field = 'px-2 py-1.5 border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

/**
 * Bank clearance summary (CB-24): for a bank account and a period, each entry on it and the day the
 * bank cleared it (from the matched statement lines), and at the end what is still outstanding, with
 * the balance the bank should show (src/areas/banking/domain/bankClearance.ts). Each entry opens.
 */
export default function BankClearanceReportView() {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const { loading } = useLedgerCollections('accounts', 'transactions', 'bankLines', 'reconciliations');
  const health = useScreenDataHealth(COLLECTIONS);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const loadedWorkspaceId = useDataNeedsStore(s => s.loadedWorkspaceId);
  const current = isGuest || (!!workspaceId && workspaceId === loadedWorkspaceId);
  const ready = current && health.ready;
  const currency = useBookCurrency();
  const accounts = useLedgerStore(s => s.accounts);
  const transactions = useLedgerStore(s => s.transactions);
  const bankLines = useLedgerStore(s => s.bankLines);
  const agreements = useLedgerStore(s => s.reconciliations);
  const openRecord = useUIStore(s => s.openRecord);
  const banks = (accounts || []).filter(a => !a.isArchived && isCashAccount(a)).sort((a, b) => a.name.localeCompare(b.name));
  const [picked, setPicked] = useState('');
  const accountId = picked || banks[0]?.id || '';
  const [from, setFrom] = useState(`${getLocalDateISO().slice(0, 7)}-01`);
  const [to, setTo] = useState(getLocalDateISO());
  const summary = accountId && from <= to ? bankClearance(accountId, transactions || [], bankLines || [], from, to, currency, agreements || []) : null;
  const money = (cents: number) => formatCurrency(cents, currency);
  // #910 family: clearance amounts are in the book currency, so the file's decimals come from it
  const moneyCell = csvMoneyForBook(currency);
  const isOutstanding = (row: ClearanceRow) => row.clearedOn === null || Boolean(row.clearedOn && row.clearedOn > to);
  const clearedText = (row: ClearanceRow) =>
    isOutstanding(row) ? t('bankClearanceReportView.outstanding') : row.clearedOn ? formatDate(row.clearedOn) : t('bankClearanceReportView.reconciled');
  /**
   * The order the Cleared column sorts in: reconciled entries, then the dates, then outstanding ones.
   * An entry that cleared after the period reads as outstanding, and `clearedOn` is `null` for an
   * outstanding entry but `''` for one reconciled with no date, so the state comes from `isOutstanding`
   * — the same rule the cell prints.
   */
  const clearedSortKey = (row: ClearanceRow) =>
    isOutstanding(row) ? '2Outstanding' : row.clearedOn ? `1${row.clearedOn}` : '0Reconciled';

  const clearanceColumns: ColumnDef<ClearanceRow, unknown>[] = [
    { id: 'date', accessorFn: row => row.date, header: reportText('r.date-2', 'Date'), cell: info => <span className="font-mono text-xs">{formatDate(String(info.getValue()))}</span> },
    { id: 'entry', accessorFn: row => row.description || t('bankClearanceReportView.entry'), header: reportText('r.entry', 'Entry'), cell: info => (
      <button type="button" className="text-left text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance" onClick={() => openRecord({ type: 'transaction', id: (info.row.original as ClearanceRow).id })}>
        <bdi>{String(info.getValue())}</bdi><span className="sr-only">{reportText('r.open-it', ': open it')}</span>
      </button>
    ) },
    { id: 'in', accessorFn: row => (row.amountCents > 0 ? row.amountCents : null), header: reportText('r.in-2', 'In'), cell: info => (info.getValue() === null ? '' : <span className="font-mono">{money(Number(info.getValue()))}</span>) },
    { id: 'out', accessorFn: row => (row.amountCents < 0 ? -row.amountCents : null), header: reportText('r.out', 'Out'), cell: info => (info.getValue() === null ? '' : <span className="font-mono">{money(Number(info.getValue()))}</span>) },
    /**
     * Sorted on the stored date, with the two states on either side of the dates: sorting the printed
     * date put "Feb 01, 2026" before "Jan 20, 2026", and a day-first format sorted by day of month.
     * Two jobs, kept apart.
     *
     * Sorting: `sortingFn` compares `clearedSortKey`, which starts with the state and then the stored
     * date (`0Reconciled` / `1<iso date>` / `2Outstanding`). The printed date cannot be the sort value —
     * "Feb 01, 2026" sorted before "Jan 20, 2026", and a day-first format sorted by day of month.
     *
     * Searching: `accessorFn` returns what the cell prints, so typing "Outstanding" finds every
     * outstanding entry — including the ones that cleared after the period — and "Reconciled" does not
     * also return them. The key must not lead the accessor: the grid's global filter compares the
     * accessor, and a key in front of it would put the printed-first ordering back.
     */
    { id: 'cleared', accessorFn: clearedText, sortingFn: (a, b) => clearedSortKey(a.original).localeCompare(clearedSortKey(b.original)), header: reportText('r.cleared', 'Cleared'), cell: info => {
      // the cell prints the record's own state; only the sort key carries the stored date
      const text = clearedText(info.row.original as ClearanceRow);
      return isOutstanding(info.row.original as ClearanceRow) ? <span className="text-[var(--warn)] dark:text-[var(--warn)]">{text}</span> : <span className="text-xs">{text}</span>;
    } },
  ];

  return (
    <section aria-labelledby="bank-clearance-title" className="space-y-4">
      <h2 id="bank-clearance-title" className="text-lg font-bold text-[var(--text)]">{reportText('r.bank-clearance-summary', 'Bank clearance summary')}</h2>
      <ScreenDataNotice failedKeys={current ? health.failedKeys : []} message={health.message} onRetry={health.retry} what={reportText('r.this-report-lower', 'this report')} />
      {(!current || (loading && health.failedKeys.length === 0)) && <LoadingState what={reportText('r.this-account-s-entries', 'this account\'s entries')} rows={5} />}
      {ready && <CappedCollectionsNote testId="bank-clearance-capped" keys={COLLECTIONS} what={reportText('r.this-report-lower', 'this report')} />}
      {ready && (banks.length === 0 ? <p className="text-sm text-[var(--muted)]">{reportText('r.no-bank-or-cash-account-yet', 'No bank or cash account yet.')}</p> : (
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label htmlFor="bank-clearance-account" className="flex flex-col gap-1 text-[var(--muted)]">{reportText('r.bank-account', 'Bank account')}
            <AccountChoice id="bank-clearance-account" accounts={banks} value={accountId} onPick={setPicked} nameOf={a => a.name} className={field} />
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">{reportText('r.from', 'From')}<input type="date" value={from} onChange={e => setFrom(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} /></label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">{reportText('r.to', 'To')}<input type="date" value={to} onChange={e => setTo(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} /></label>
        </div>
      ))}
      {ready && summary && (
        <>
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
            {[[t('bankClearanceReportView.bookBalance'), summary.bookBalanceCents], [t('bankClearanceReportView.depositsNotYetStatement'), summary.outstandingInCents], [t('bankClearanceReportView.paymentsNotYetTaken'), summary.outstandingOutCents], [t('bankClearanceReportView.bankShouldShow'), summary.bankBalanceCents]].map(([label, cents]) => (
              <div key={label} className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3">
                <dt className="text-xs text-[var(--muted)]">{label} {reportText('r.on-2', 'on')} {formatDate(to)}</dt>
                <dd className="font-mono font-semibold text-[var(--text)]">{money(Number(cents))}</dd>
              </div>
            ))}
          </dl>
          <TanStackDataGrid
            caption={reportText('r.each-entry-on-the-account-in-the-period-and-the', 'Each entry on the account in the period and the day the bank cleared it')}
            data={summary.rows}
            columns={clearanceColumns}
            rowHeaderColumn="entry"
            pageSize={25}
            searchPlaceholder={reportText('r.search-this-account-s-entries', 'Search this account\'s entries...')}
            searchLabel={t('bankClearanceReportView.searchAccountsEntries')}
            columnScope="report-bank-clearance"
            columnLabel={t('bankClearanceReportView.bankClearanceColumns')}
            columnNames={[t('bankClearanceReportView.date'), t('bankClearanceReportView.entry'), t('bankClearanceReportView.in'), t('bankClearanceReportView.out'), t('bankClearanceReportView.cleared')]}
            exportConfig={{
              filename: 'bank-clearance.csv',
              label: reportText('r.export-csv', 'Export CSV'),
              headers: ['Date', 'Entry', 'In', 'Out', 'Cleared'],
              // amounts leave the app as plain decimals (`1234.50`), never the display format
              mapRow: row => [row.date, row.description || 'Entry', row.amountCents > 0 ? moneyCell(row.amountCents) : '', row.amountCents < 0 ? moneyCell(-row.amountCents) : '', clearedText(row)],
            }}
            emptyState={<EmptyState title={reportText('r.no-entries-on-this-account-in-the-period', 'No entries on this account in the period')} description={reportText('r.choose-another-account-or-a-wider-period', 'Choose another account or a wider period.')} />}
            filteredEmptyState={<EmptyState title={reportText('r.no-entry-matches-your-search', 'No entry matches your search')} description={reportText('r.try-another-description-or-date', 'Try another description or date.')} />}
          />
        </>
      )}
    </section>
  );
}
