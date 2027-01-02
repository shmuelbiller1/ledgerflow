import { formatCurrency } from '../../lib/utils';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { screenLocale } from '../../lib/monthTitle';
import { useScreenText } from '../../lib/i18n/screenText';
import { JOURNAL_TOOLBAR_TEXT } from '../../lib/i18n/screens/journalToolbarText';

/** Present the existing filtered statistics; this component performs no ledger arithmetic. */
export function TransactionTotalsRow({ inflowCents, outflowCents, count, incomplete, totalsView, onTotalsViewChange }: { inflowCents: number; outflowCents: number; count: number; incomplete: boolean; totalsView?: 'effective' | 'all'; onTotalsViewChange?: (view: 'effective' | 'all') => void }) {
  const t = useArea(ledgerWords);
  const journalText = useScreenText(JOURNAL_TOOLBAR_TEXT);
  const bookCurrency = useBookCurrency();
  const currentTotalsView = totalsView ?? 'effective';
  return <section aria-label={t('transactionTotalsRow.filteredTransactionTotals')} className={`sticky bottom-0 z-10 border-t border-[var(--line)] bg-[var(--surface)] px-4 py-2 ${incomplete ? "" : "md:hidden"}`}>
    {totalsView && onTotalsViewChange && (
      <>
        <div role="radiogroup" aria-label={journalText('journal.totalsView', 'In/Out totals view')} className="mb-1 inline-flex items-center rounded-lg border border-[var(--line)] bg-[var(--surface)] p-0.5 text-xs">
          <button type="button" role="radio" aria-checked={currentTotalsView === 'effective'} onClick={() => onTotalsViewChange('effective')} className={`option-state min-h-11 rounded-md px-2 font-semibold ${currentTotalsView === 'effective' ? 'bg-[var(--brass-soft)] text-[var(--brass-text)]' : 'text-[var(--muted)]'}`}>{journalText('journal.totalsEffective', 'Effective activity')}</button>
          <button type="button" role="radio" aria-checked={currentTotalsView === 'all'} onClick={() => onTotalsViewChange('all')} className={`option-state min-h-11 rounded-md px-2 font-semibold ${currentTotalsView === 'all' ? 'bg-[var(--brass-soft)] text-[var(--brass-text)]' : 'text-[var(--muted)]'}`}>{journalText('journal.totalsAll', 'All activity')}</button>
        </div>
        <p data-testid="totals-view-explanation" className="mb-2 text-xs text-[var(--muted)]">{journalText(currentTotalsView === 'all' ? 'journal.totalsAllHint' : 'journal.totalsEffectiveHint', currentTotalsView === 'all' ? 'Counts every entry posted in the period, including reversed entries and their reversals.' : 'Counts only entries that affect the books now: reversed entries and their reversals cancel out; an undone reversal puts the original back.')}</p>
      </>
    )}
    <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm tabular-nums">
      <div><dt className="text-[var(--muted)]">{t('transactionTotalsRow.matchingRecords')}</dt><dd className="font-semibold">{count.toLocaleString(screenLocale())}</dd></div>
      <div><dt className="text-[var(--muted)]">{t('transactionTotalsRow.totalInflow')}</dt><dd className="font-semibold">{formatCurrency(inflowCents, bookCurrency)}</dd></div>
      <div><dt className="text-[var(--muted)]">{t('transactionTotalsRow.totalOutflow')}</dt><dd className="font-semibold">{formatCurrency(outflowCents, bookCurrency)}</dd></div>
    </dl>
    {incomplete && <p role="status" className="mt-2 text-sm">{t('transactionTotalsRow.totalsCoverLoadedMatchingRecords')}</p>}
  </section>;
}
