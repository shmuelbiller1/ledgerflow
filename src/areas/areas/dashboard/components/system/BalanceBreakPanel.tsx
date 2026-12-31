import { openBooksCurrency } from '../../lib/currencyMinorUnits';
import React, { useMemo } from 'react';
import { AlertTriangle, CheckCircle2, Scale } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';
import { findBalanceBreak } from '../../lib/balanceBreak';
import { formatCurrency, getLocalDateISO, formatDate } from '../../lib/utils';
import { fillNodes } from '../../locales/fillNodes';
import { useArea } from '../../locales/useArea';
import { systemWords } from '../../locales/areas/system';
import { LoadedEntriesOnlyNote } from '../common/LoadedEntriesOnlyNote';
import { useBookCurrency } from '../../hooks/useBookCurrency';

/**
 * Since when don't the books balance? (A-4, CA-34): the panel on Data Health that answers it. When
 * the balance sheet is off, `src/lib/balanceBreak.ts` halves the date range of the entries to find
 * the first day it was off, and this shows that day's entries with the amount each contributes,
 * each opening in the usual record viewer.
 *
 * Read-only, like the rest of Data Health: it says what it found and changes nothing. The figures
 * come from the report code (`computeBalanceSheet`) over the history loaded here, the same entries
 * the checks above use.
 */
export default function BalanceBreakPanel() {
  const t = useArea(systemWords);
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const currency = useBookCurrency();
  const openRecord = useUIStore(s => s.openRecord);
  const today = getLocalDateISO();

  const result = useMemo(() => findBalanceBreak(accounts || [], transactions || [], today, openBooksCurrency()), [accounts, transactions, today]);
  const money = (cents: number) => formatCurrency(cents, currency);

  return (
    <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3" aria-labelledby="balance-break">
      <h2 id="balance-break" className="text-sm font-bold flex items-center gap-2 text-[var(--text)]">
        <Scale size={16} className="text-[var(--brass-text)]" aria-hidden="true" />
        {t('balanceBreakPanel.sinceWhenDontBooksBalance')}
      </h2>

      <LoadedEntriesOnlyNote testId="balance-break-loaded-only" what={t('balanceBreakPanel.thisCheck')} />
      {result.balanced ? (
        <p className="text-sm text-[var(--pos)] flex items-center gap-2">
          <CheckCircle2 size={16} aria-hidden="true" />
          {t('balanceBreakPanel.booksBalanceWhatWorkspaceOwns', { endDate: formatDate(result.endDate) })}
        </p>
      ) : (
        <>
          <p className="text-sm text-[var(--warn)] dark:text-[var(--warn)] flex items-start gap-2">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>
              {fillNodes(t(result.lastBalancedDate ? 'balanceBreakPanel.stoppedAfter' : 'balanceBreakPanel.stoppedFromStart'), {
                date: <strong>{formatDate(result.firstUnbalancedDate)}</strong>,
                balancedDate: formatDate(result.lastBalancedDate),
              })}{' '}
              {result.probes === 1 ? t('balanceBreakPanel.foundInOne') : t('balanceBreakPanel.foundInMany', { count: result.probes })}
            </span>
          </p>

          <p className="text-xs text-[var(--muted)]">
            {t(result.differenceCents > 0 ? 'balanceBreakPanel.balanceSheetOffShowsMore' : 'balanceBreakPanel.balanceSheetOffShowsMore2', { endDate: formatDate(result.endDate), amount: money(Math.abs(result.differenceCents)) })}{result.differenceBeforeCents === 0 ? ` ${t('balanceBreakPanel.nothingBeforeDayMovedDifference')}` : ` ${t('balanceBreakPanel.wasAlreadyOffBeforeDay', { amount: money(Math.abs(result.differenceBeforeCents)) })}`}
          </p>

          <ul className="space-y-2">
            {result.entries.map(entry => (
              <li key={entry.transactionId} className="p-4 rounded-xl border border-[var(--line)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-[var(--text)]">
                  <p className="text-sm font-semibold">{entry.description}</p>
                  <p className="text-xs text-[var(--muted)] mt-0.5">
                    {formatDate(entry.date)}{entry.offCents === 0 ? ` ${t('balanceBreakPanel.itsOwnLinesBalanceMoves')}` : entry.offCents > 0 ? ` ${t('balanceBreakPanel.offAddsDifference', { amount: money(Math.abs(entry.offCents)) })}` : ` ${t('balanceBreakPanel.offTakesAwayFrom', { amount: money(Math.abs(entry.offCents)) })}`}{entry.missingAccounts.length > 0 ? entry.missingAccounts.length === 1 ? ` ${t('balanceBreakPanel.usesWhichNotChartAccounts', { missingAccounts: entry.missingAccounts.join(', ') })}` : ` ${t('balanceBreakPanel.usesWhichNotChartAccounts2', { missingAccounts: entry.missingAccounts.join(', ') })}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openRecord({ type: 'transaction', id: entry.transactionId })}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-[var(--line)] text-[var(--text)] shrink-0 self-start sm:self-auto"
                >
                  {t('balanceBreakPanel.openEntry')}
                </button>
              </li>
            ))}
            {result.entries.length === 0 && (
              <li className="text-xs text-[var(--muted)]">
                {t('balanceBreakPanel.noEntryDatedLoadedHistory', { firstUnbalancedDate: formatDate(result.firstUnbalancedDate) })}
              </li>
            )}
          </ul>

          <p className="text-xs text-[var(--muted)]">
            {t('balanceBreakPanel.readOnlyCheckNeverChanges')}
          </p>
        </>
      )}
    </section>
  );
}
