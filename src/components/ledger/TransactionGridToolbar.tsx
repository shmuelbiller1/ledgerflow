import { whatEntriesAreFor } from '../../areas/accounting/domain/accountForEntry';
import { commonWords } from '../../locales/areas/common';

import { useEntryOriginText } from '../../hooks/useEntryOriginText';
import { EntryOriginSelect } from './EntryOriginSelect';
import { currentLabelColumns } from '../../lib/currentLabelColumns';
import { useDialog } from '../../hooks/useDialog';


import { useRef, useState, type KeyboardEvent } from 'react';
import { Plus, Check, Layers, X, MoreHorizontal } from 'lucide-react';
import { toast } from 'sonner';

import { TransactionColumnLayoutControls } from './TransactionColumnLayoutControls';
import { OPTIONAL_COLUMNS } from '../../lib/transactionColumns';
import { columnLabel } from '../../lib/columnLayout';
import { ledgerWords } from '../../locales/areas/ledger';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';

import { cn, formatCurrency, getLocalDateISO } from '../../lib/utils';
import { csvMoneyIn, downloadCsv } from '../../lib/csvExport';

import SavedViewsBar from '../ui/SavedViewsBar';
import DeepSearchBar from '../ui/DeepSearchBar';

import type { TransactionGridModel } from './TransactionGrid';
import { BRAND } from '../../config/brand';
import { useScreenText } from '../../lib/i18n/screenText';
import { JOURNAL_TOOLBAR_TEXT } from '../../lib/i18n/screens/journalToolbarText';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { screenLocale } from '../../lib/monthTitle';

/** a key name, the same in both languages */
const COMMAND_CENTER_KEYS = 'Ctrl K';
export function TransactionGridToolbar({ model }: { model: TransactionGridModel }) {
 useArea(ledgerWords); // the column names: drawn again when their language arrives
 const { entryLabels, columnLayout, setColumnWidth, moveColumn, resetColumnLayout, formId, onAction, onNewEntry, isProMode, isCompactMode, setProMode, setCompactMode, searchTerm, setSearchTerm, viewMode, setViewMode, selectedIds, setSelectedIds, toggleSelectAll, accounts, activeView, transactionsWithBalance, stats, effectiveStats, totalsView, setTotalsView, totalBalancedSum, activeFilterColumn, setActiveFilterColumn, hiddenColumns, toggleColumnVisibility, signedCents, handleExportCSV, handleBulkUpdate, handleBulkSweep, bulkBusy } = model;
 const currentTotalsView = totalsView ?? 'effective';
 const shownTotals = currentTotalsView === 'all' ? stats : (effectiveStats ?? stats);

 const [moreOpen, setMoreOpen] = useState(false);
 type BulkAction = 'lock' | 'unlock' | 'approve' | 'flag' | 'void' | 'suggest';
 const [activeBulk, setActiveBulk] = useState<BulkAction | null>(null);
 const activeBulkRef = useRef<BulkAction | null>(null);
 const bulkWorking = bulkBusy || activeBulk !== null;
 const runBulk = (action: BulkAction, task: () => unknown) => {
   if (bulkBusy || activeBulkRef.current) return;
   const result = task();
   if (!result || typeof (result as PromiseLike<unknown>).then !== 'function') return;
   activeBulkRef.current = action;
   setActiveBulk(action);
   const done = () => { if (activeBulkRef.current === action) { activeBulkRef.current = null; setActiveBulk(null); } };
   void Promise.resolve(result).then(done, done);
 };
 const bulkLabel = (action: BulkAction, label: string, busyWord: string) => activeBulk === action ? busyWord : label;
 const journalText = useScreenText(JOURNAL_TOOLBAR_TEXT);
 const layoutText = useArea(layoutWords);
 const { originText, label: enteredLabel } = useEntryOriginText();
 const bookCurrency = useBookCurrency();
 const canWrite = useCurrentRole() !== 'viewer';
 // the More menu and Columns panel get the shared overlay lifecycle: focus moves in, Escape closes, focus returns
 const { dialogProps: { ref: moreRef } } = useDialog<HTMLDivElement>(() => setMoreOpen(false), moreOpen);
 const columnsOpen = activeFilterColumn === 'visibility';
 const { dialogProps: columnsDialogProps, titleId: columnsTitleId } = useDialog<HTMLDivElement>(() => setActiveFilterColumn(null), columnsOpen);
 const moreMenuId = `${formId}-more-menu`;
 const columnsPanelId = `${formId}-columns-panel`;
 const btn = "min-h-11 md:min-h-0 md:h-9 px-3 inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold text-[var(--text)] hover:border-[var(--brass-line)] shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-wait";
 const menuItem = "w-full min-h-11 text-start px-3 py-2 text-sm rounded-lg hover:bg-[var(--ink)] flex items-center justify-between gap-3 disabled:opacity-50 disabled:cursor-wait";
 const onMoreMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
   if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
   const items = Array.from(moreRef.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)') ?? []);
   if (!items.length) return;
   event.preventDefault();
   const at = items.indexOf(document.activeElement as HTMLButtonElement);
   const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === 'ArrowDown' ? (at < 0 ? 0 : (at + 1) % items.length) : (at <= 0 ? items.length - 1 : at - 1);
   items[next].focus();
 };
 const exportCsv = () => {
   // EU-E9: one column per label, after the fixed ones
   const labelCols = currentLabelColumns();
   downloadCsv(`${BRAND.fileSlug}_transactions_${getLocalDateISO()}.csv`,
     ['Date', 'Description', 'Amount', 'Currency', 'Account', 'Project', 'Notes', enteredLabel, ...labelCols.headers],
     transactionsWithBalance.map(t => [t.date, t.description, csvMoneyIn(bookCurrency)(signedCents(t)), bookCurrency, whatEntriesAreFor(accounts).text(t), entryLabels.project.text(t), t.notes || '', originText(t), ...labelCols.cells(t)]));
   toast.success(journalText('journal.exported', 'Transactions exported to CSV.'));
 };
 return (<div className="px-4 py-2.5 border-b border-[var(--line)] bg-[var(--surface)] space-y-2">
      {/* one row: title, search, totals, columns, more, new entry */}
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-bold text-[var(--text)] leading-none mr-2 shrink-0">{journalText('journal.title', 'Journal Entries')}</h1>
        <div className="flex-1 min-w-[10rem]">
          <DeepSearchBar
            value={searchTerm}
            onChange={setSearchTerm}
            metrics={stats}
            placeholder={activeView?.filter?.searchTerm ? journalText('journal.searchInView', 'Search within view... (default: {term})', { term: activeView.filter.searchTerm }) : journalText('journal.searchPlaceholder', 'Search entries… (e.g. > 500, this month, tag:tax)')}
          />
        </div>
        <div data-testid="filtered-totals-bar" className="hidden md:flex flex-wrap items-center gap-3 px-2 text-xs text-[var(--muted)] shrink-0">
          <div role="radiogroup" aria-label={journalText('journal.totalsView', 'In/Out totals view')} className="inline-flex items-center rounded-lg border border-[var(--line)] bg-[var(--surface)] p-0.5">
            <button type="button" role="radio" aria-checked={currentTotalsView === 'effective'} title={journalText('journal.totalsEffectiveHint', 'Counts only entries that affect the books now: reversed entries and their reversals cancel out; an undone reversal puts the original back.')} onClick={() => setTotalsView?.('effective')} className={cn('option-state min-h-11 md:min-h-0 md:h-8 rounded-md px-2 text-xs font-semibold transition-colors', currentTotalsView === 'effective' ? 'bg-[var(--brass-soft)] text-[var(--brass-text)]' : 'text-[var(--muted)] hover:text-[var(--text)]')}>{journalText('journal.totalsEffective', 'Effective activity')}</button>
            <button type="button" role="radio" aria-checked={currentTotalsView === 'all'} title={journalText('journal.totalsAllHint', 'Counts every entry posted in the period, including reversed entries and their reversals.')} onClick={() => setTotalsView?.('all')} className={cn('option-state min-h-11 md:min-h-0 md:h-8 rounded-md px-2 text-xs font-semibold transition-colors', currentTotalsView === 'all' ? 'bg-[var(--brass-soft)] text-[var(--brass-text)]' : 'text-[var(--muted)] hover:text-[var(--text)]')}>{journalText('journal.totalsAll', 'All activity')}</button>
          </div>
          <span data-testid="totals-view-explanation" className="max-w-[26rem] text-xs text-[var(--muted)]">{currentTotalsView === 'all'
            ? journalText('journal.totalsAllHint', 'Counts every entry posted in the period, including reversed entries and their reversals.')
            : journalText('journal.totalsEffectiveHint', 'Counts only entries that affect the books now: reversed entries and their reversals cancel out; an undone reversal puts the original back.')}</span>
          <span data-testid="filtered-inflow" className="whitespace-nowrap" title={journalText('journal.moneyIn', 'Money in')}>{journalText('journal.in', 'In:')} <span className="font-semibold text-[var(--pos)] tabular-nums">+{formatCurrency(shownTotals.inflowCents, bookCurrency)}</span></span>
          <span data-testid="filtered-outflow" className="whitespace-nowrap" title={journalText('journal.moneyOut', 'Money out')}>{journalText('journal.out', 'Out:')} <span className="font-semibold text-[var(--neg)] tabular-nums">-{formatCurrency(shownTotals.outflowCents, bookCurrency)}</span></span>
          <span data-testid="matching-records" className="whitespace-nowrap hidden xl:inline">{journalText('journal.entries', 'Entries:')} <span className={cn("font-semibold tabular-nums", stats.discrepancies > 0 ? "text-[var(--neg)]" : "text-[var(--text)]")}>{stats.count.toLocaleString(screenLocale())}</span></span>
          {totalBalancedSum === 0 && transactionsWithBalance.length > 0 && <span data-testid="books-balanced" className="whitespace-nowrap font-semibold text-[var(--pos)]">{journalText('journal.balanced', 'Balanced')}</span>}
        </div>
        <label className="min-h-11 md:min-h-0 md:h-9 px-2.5 inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold text-[var(--text)] shrink-0 cursor-pointer">
          <input type="checkbox" checked={isProMode} onChange={event => setProMode(event.target.checked)} className="w-3.5 h-3.5" />
          <span>{layoutText('sidebar.proMode')}</span>
        </label>
        <div className="relative shrink-0">
          <button type="button" onClick={() => setActiveFilterColumn(activeFilterColumn === 'visibility' ? null : 'visibility')} aria-expanded={activeFilterColumn === 'visibility'} aria-haspopup="dialog" aria-controls={columnsPanelId} aria-label={journalText('journal.columns', 'Columns')} title={journalText('journal.columns', 'Columns')} className={btn}>
            <Layers aria-hidden="true" size={14} /> <span className="hidden 2xl:inline">{journalText('journal.columns', 'Columns')}</span>
          </button>
          {activeFilterColumn === 'visibility' && (
            <div {...columnsDialogProps} id={columnsPanelId} className="fixed inset-x-4 top-24 md:absolute md:inset-x-auto md:top-full md:mt-1 md:end-0 z-[150] md:w-[26rem] max-h-[70vh] bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-lg p-3">
              <div role="region" aria-label={journalText('journal.columns', 'Columns')} tabIndex={0} className="max-h-[65vh] overflow-y-auto">
                <h2 id={columnsTitleId} className="text-xs font-semibold text-[var(--muted)] mb-2">{journalText('journal.visibleColumns', 'Visible columns')}</h2>
                <div className="space-y-1">
                  {[...OPTIONAL_COLUMNS.map(id => ({ id: id as string, label: columnLabel(id) })), ...(columnLayout.own ?? [])].map(({ id: col, label }) => (
                    <label htmlFor={`${formId}-column-${col}`} key={col} className="flex items-center gap-2 p-1.5 hover:bg-[var(--ink)] rounded-lg cursor-pointer">
                      <input id={`${formId}-column-${col}`} type="checkbox" checked={!hiddenColumns.has(col)} onChange={() => toggleColumnVisibility(col)} className="w-3.5 h-3.5" />
                      <span dir="auto" className="text-xs text-[var(--text)]">{label}</span>
                    </label>
                  ))}
                </div>
                <TransactionColumnLayoutControls layout={columnLayout} setWidth={setColumnWidth} move={moveColumn} reset={resetColumnLayout} />
              </div>
            </div>
          )}
        </div>
        <div className="relative shrink-0">
          <button type="button" onClick={() => setMoreOpen(!moreOpen)} aria-expanded={moreOpen} aria-haspopup="menu" aria-controls={moreMenuId} className={btn}>
            <MoreHorizontal aria-hidden="true" size={14} /> {journalText('journal.more', 'More')}
          </button>
          {moreOpen && (
            <div ref={moreRef} id={moreMenuId} onKeyDown={onMoreMenuKeyDown} role="menu" tabIndex={-1} aria-label={journalText('journal.moreActions', 'More actions')} className="absolute top-full mt-1 end-0 z-[150] w-60 bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-lg p-1.5">
              <button type="button" role="menuitem" className={menuItem} onClick={() => { setMoreOpen(false); exportCsv(); }}>{journalText('journal.exportCsv', 'Export CSV')}</button>
              <button type="button" role="menuitem" className={menuItem} onClick={() => { setMoreOpen(false); handleExportCSV(); }}>{journalText('journal.exportAll', 'Export with all columns')}</button>
              {canWrite && <button type="button" role="menuitem" className={menuItem} disabled={bulkWorking} aria-busy={activeBulk === 'suggest' || undefined} onClick={() => { setMoreOpen(false); runBulk('suggest', handleBulkSweep); }}>{bulkLabel('suggest', journalText('journal.suggest', 'Suggest categories'), commonWords.t('working'))}</button>}
              <div role="separator" className="my-1 border-t border-[var(--line)]" />
              <button type="button" role="menuitemcheckbox" aria-checked={viewMode === 'pivot'} className={`${menuItem} option-state`} onClick={() => setViewMode(viewMode === 'pivot' ? 'grid' : 'pivot')}>{journalText('journal.pivot', 'Pivot table')} {viewMode === 'pivot' && <Check aria-hidden="true" size={14} />}</button>
              <button type="button" role="menuitemcheckbox" aria-checked={isCompactMode} className={`${menuItem} option-state`} onClick={() => setCompactMode(!isCompactMode)}>{journalText('journal.compact', 'Compact rows')} {isCompactMode && <Check aria-hidden="true" size={14} />}</button>
              <div role="separator" className="my-1 border-t border-[var(--line)]" />
              <button type="button" role="menuitem" className={menuItem} onClick={() => { setMoreOpen(false); onAction?.('open-command-center'); }}>{journalText('journal.commandCenter', 'Command center')} <kbd className="text-xs text-[var(--muted)]">{COMMAND_CENTER_KEYS}</kbd></button>
            </div>
          )}
        </div>
        {canWrite && <button type="button" onClick={onNewEntry} aria-label={journalText('journal.createEntry', 'Create new entry')}
          className="min-h-11 md:min-h-0 md:h-9 px-4 inline-flex items-center gap-1.5 rounded-lg bg-[var(--brass)] text-[var(--ink)] text-xs font-bold hover:opacity-90 shrink-0 cursor-pointer">
          <Plus aria-hidden="true" size={14} className="stroke-[3px]" /> {journalText('journal.newEntry', 'New Entry')}
        </button>}
      </div>

      {/* saved views (second, thin line) */}
      <SavedViewsBar currentSearchTerm={searchTerm} compact />
      <EntryOriginSelect className="w-full md:w-auto" value={model.filterCriteria?.enteredVia} onChange={enteredVia => model.onFilterApplied({ ...model.filterCriteria, enteredVia })} />

      {/* only while rows are ticked */}
      {canWrite && selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 p-1.5 bg-[var(--ink)] border border-[var(--line)] rounded-lg">
          <span className="text-xs font-semibold text-[var(--text)] px-2">{journalText('journal.selected', '{count} selected', { count: selectedIds.size })}</span>
          <button type="button" onClick={toggleSelectAll} className={btn}>{selectedIds.size === transactionsWithBalance.length ? journalText('journal.clearAll', 'Clear all') : journalText('journal.selectAll', 'Select all')}</button>
          <button type="button" disabled={bulkWorking} aria-busy={activeBulk === 'lock' || undefined} onClick={() => runBulk('lock', () => handleBulkUpdate({ isLocked: true }))} className={btn}>{bulkLabel('lock', journalText('journal.lock', 'Lock'), commonWords.t('saving'))}</button>
          <button type="button" disabled={bulkWorking} aria-busy={activeBulk === 'unlock' || undefined} onClick={() => runBulk('unlock', () => handleBulkUpdate({ isLocked: false }))} className={btn}>{bulkLabel('unlock', journalText('journal.unlock', 'Unlock'), commonWords.t('saving'))}</button>
          <button type="button" disabled={bulkWorking} aria-busy={activeBulk === 'approve' || undefined} onClick={() => runBulk('approve', () => handleBulkUpdate({ status: 'approved' }))} className={btn}>{bulkLabel('approve', journalText('journal.approve', 'Approve'), commonWords.t('approving'))}</button>
          <button type="button" disabled={bulkWorking} aria-busy={activeBulk === 'flag' || undefined} onClick={() => runBulk('flag', () => handleBulkUpdate({ status: 'flagged' }))} className={btn}>{bulkLabel('flag', journalText('journal.flag', 'Flag'), commonWords.t('saving'))}</button>
          <button type="button" disabled={bulkWorking} aria-busy={activeBulk === 'void' || undefined} onClick={() => runBulk('void', () => handleBulkUpdate({ status: 'void' }))} className={cn(btn, 'text-[var(--neg)]')}>{bulkLabel('void', journalText('journal.void', 'Void'), commonWords.t('saving'))}</button>
          <div className="flex-1" />
          <button type="button" aria-label={journalText('journal.clearSelection', 'Clear transaction selection')} onClick={() => setSelectedIds(new Set())} className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg hover:bg-[var(--elevated)] text-[var(--muted)]"><X aria-hidden="true" size={14} /></button>
        </div>
      )}
    </div>);
}
