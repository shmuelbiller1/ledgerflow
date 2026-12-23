import { RowTable } from '../ui/RowTable';
/**
 * R-09 close comparison (AI #3, A-1): the month being closed beside the month before it and the
 * same month last year. Read-only — the figures come from `buildCloseComparison`
 * (src/lib/closeComparison.ts), which calls the same statement functions the reports use.
 */
import React, { useMemo, useState } from 'react';
import { AlertTriangle, TrendingUp } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { formatCurrency } from '../../lib/utils';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { reportPercent } from '../../lib/reportColumns';
import {
  CLOSE_COMPARISON_PERCENT,
  CLOSE_COMPARISON_THRESHOLD_CENTS,
  buildCloseComparison,
  thresholdFromInput,
} from '../../lib/closeComparison';
import type { CloseComparisonResult, CloseComparisonRow, CloseComparisonStatement } from '../../lib/closeComparison';
import { closeWords } from '../../locales/areas/close';
import { useArea } from '../../locales/useArea';

function monthLabel(month: string): string {
  const [year, index] = month.split('-').map(Number);
  return new Date(year, (index || 1) - 1, 1).toLocaleString(undefined, { month: 'long', year: 'numeric' });
}

/** "+$250.00" / "−$250.00" / "$0.00" — the direction is in the text, not only in the colour. */
function signedMoney(cents: number, currency?: string): string {
  const amount = formatCurrency(Math.abs(cents || 0), currency);
  if (!cents) return amount;
  return `${cents > 0 ? '+' : '\u2212'}${amount}`;
}

function changeText(change: number, percent: number | null, currency?: string, comparable = true): string {
  if (!comparable) return closeWords.t('closeComparisonPanel.notComparable');
  if (!change) return closeWords.t('closeComparisonPanel.noChange');
  return percent === null ? closeWords.t('closeComparisonPanel.fromZero', { signedMoney: signedMoney(change, currency) }) : `${signedMoney(change, currency)} (${reportPercent(percent)})`;
}

function ComparisonTable({
  statement,
  currency,
  result,
}: {
  statement: CloseComparisonStatement;
  currency?: string;
  result: CloseComparisonResult;
}) {
  const t = useArea(closeWords);
  const { periods } = result;
  return (
    // a table that scrolls sideways can be reached and scrolled with the keyboard
    <div className="overflow-x-auto rounded-xl border border-[var(--line)]" tabIndex={0} role="region" aria-label={statement.title}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
      <RowTable
caption={<>{t('closeComparisonPanel.beside', { title: statement.title, monthLabel: monthLabel(periods.current.month), monthLabel2: monthLabel(periods.previousMonth.month) })}{' '}
          {monthLabel(periods.previousYear.month)}</>}
captionClassName={"sr-only"}
tableClassName={"w-full border-collapse text-sm tabular-nums"}
headRowClassName={"bg-[var(--ink)]"}
bodyClassName={''}
rows={statement.rows}
rowKey={row => `${statement.id}:${row.id}`}
rowHeaderClassName={''}
rowClassName={row => row.kind === 'total' ? 'border-t border-[var(--line)] font-semibold bg-[var(--ink)]' : 'border-t border-[var(--line)]'}
columns={[
{ header: t('closeComparisonPanel.account'), headClassName: "p-3 text-left", className: "p-3 text-left", cell: row => (<><span className="block">{row.label}</span>
                {row.code && <span className="block text-xs font-normal text-[var(--muted)]">{row.code}</span>}
                {(row.bigMove || row.bigMoveYear) && (
                  <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-[var(--warn-line)]/60 px-2 py-0.5 text-xs font-semibold text-[var(--warn)]">
                    <AlertTriangle className="w-3 h-3" aria-hidden="true" /> {t('closeComparisonPanel.bigMove')}
                  </span>
                )}</>) },
{ header: <>{monthLabel(periods.current.month)}
              <span className="block text-xs font-normal">{statement.id === 'bs' ? periods.current.endDate : t('closeComparisonPanel.month')}</span>
              {statement.incomplete.current && <span data-testid={`close-comparison-incomplete-${statement.id}-current`} className="block text-xs font-normal text-[var(--neg)]">{t('closeComparisonPanel.incompleteLoadedEntriesOnly')}</span>}</>, headClassName: "p-3 text-right whitespace-nowrap", className: "p-3 text-right whitespace-nowrap", cell: row => (formatCurrency(row.current, currency)) },
{ header: <>{t('closeComparisonPanel.previousMonth')}
              <span className="block text-xs font-normal">{statement.id === 'bs' ? periods.previousMonth.endDate : monthLabel(periods.previousMonth.month)}</span>
              {statement.incomplete.previousMonth && <span data-testid={`close-comparison-incomplete-${statement.id}-previousMonth`} className="block text-xs font-normal text-[var(--neg)]">{t('closeComparisonPanel.incompleteLoadedEntriesOnly')}</span>}</>, headClassName: "p-3 text-right whitespace-nowrap", className: "p-3 text-right whitespace-nowrap", cell: row => (formatCurrency(row.previousMonth, currency)) },
{ header: t('closeComparisonPanel.change'), headClassName: "p-3 text-right whitespace-nowrap", className: "p-3 text-right whitespace-nowrap", cell: row => (changeText(row.changePreviousMonth, row.percentPreviousMonth, currency, row.comparablePreviousMonth)) },
{ header: <>{t('closeComparisonPanel.sameMonthLastYear')}
              <span className="block text-xs font-normal">{statement.id === 'bs' ? periods.previousYear.endDate : monthLabel(periods.previousYear.month)}</span>
              {statement.incomplete.previousYear && <span data-testid={`close-comparison-incomplete-${statement.id}-previousYear`} className="block text-xs font-normal text-[var(--neg)]">{t('closeComparisonPanel.incompleteLoadedEntriesOnly')}</span>}</>, headClassName: "p-3 text-right whitespace-nowrap", className: "p-3 text-right whitespace-nowrap", cell: row => (formatCurrency(row.previousYear, currency)) },
{ header: t('closeComparisonPanel.change'), headClassName: "p-3 text-right whitespace-nowrap", className: "p-3 text-right whitespace-nowrap", cell: row => (changeText(row.changePreviousYear, row.percentPreviousYear, currency, row.comparablePreviousYear)) }
]}
/>
    </div>
  );
}

function BigMoveSummary({ bigMoves, currency }: { bigMoves: CloseComparisonRow[]; currency?: string }) {
  const t = useArea(closeWords);
  if (!bigMoves.length) return <p className="text-sm text-[var(--muted)]">{t('closeComparisonPanel.noMovesBigEitherComparison')}</p>;
  return (
    <div>
      <p className="text-sm text-[var(--text)]">
        {bigMoves.length === 1 ? t('closeComparisonPanel.1BigMoveLookBefore') : t('closeComparisonPanel.bigMovesLookBeforeClosing', { count: bigMoves.length })}
      </p>
      <ul className="mt-1 list-disc pl-5 text-sm text-[var(--muted)]">
        {bigMoves.map(row => (
          <li key={`move:${row.id}`}>
            <span className="font-medium text-[var(--text)]">{row.label}</span>
            {' — '}
            {row.bigMove ? t('closeComparisonPanel.vsPreviousMonth', { changeText: changeText(row.changePreviousMonth, row.percentPreviousMonth, currency) }) : ''}
            {row.bigMove && row.bigMoveYear && <>{' · '}</>}
            {row.bigMoveYear ? t('closeComparisonPanel.vsSameMonthLastYear', { changeText: changeText(row.changePreviousYear, row.percentPreviousYear, currency) }) : ''}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function CloseComparisonPanel({ month, currency }: { month: string; currency?: string }) {
  const t = useArea(closeWords);
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const serverOpening = useLedgerStore(s => s.serverOpening);
  const truncated = useLedgerStore(s => !!s.truncatedCollections?.transactions);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || undefined;
  // MU-01: the threshold is typed in the books' currency and read in its minor units
  const [thresholdInput, setThresholdInput] = useState(() => String(minorToMajor(CLOSE_COMPARISON_THRESHOLD_CENTS, currency)));
  const thresholdCents = thresholdFromInput(thresholdInput, currency);
  const result = useMemo(() => buildCloseComparison({
    month,
    accounts: accounts || [],
    transactions: transactions || [],
    ...(thresholdCents !== null ? { thresholdCents } : {}),
    // L-123 step 3d: month ends on or after the oldest loaded day, and months after it, read the server's balances
    opening: serverOpening,
    workspaceId,
    capped: truncated,
  }), [month, accounts, transactions, thresholdCents, serverOpening, workspaceId, truncated]);

  return (
    <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-4" aria-labelledby="close-comparison">
      <div className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <h2 id="close-comparison" className="text-lg font-medium text-[var(--text)] flex items-center gap-2">
            <TrendingUp className="w-5 h-5 text-[var(--brass-text)]" aria-hidden="true" /> {t('closeComparisonPanel.compare', { monthLabel: monthLabel(result.month) })}
          </h2>
          <p className="text-sm text-[var(--muted)] mt-1">
            {t('closeComparisonPanel.monthBesideMonthBeforeSame', { closeComparisonPercent: CLOSE_COMPARISON_PERCENT })}
          </p>
        </div>
        <div>
          <label htmlFor="close-comparison-threshold" className="block text-xs font-semibold text-[var(--muted)] mb-1">
            {t('closeComparisonPanel.flagMovesLeast')}
          </label>
          <input
            id="close-comparison-threshold"
            value={thresholdInput}
            onChange={e => setThresholdInput(e.target.value)}
            inputMode="decimal"
            className="input-field w-40 px-3 py-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]"
            aria-describedby="close-comparison-threshold-hint"
          />
          <p id="close-comparison-threshold-hint" className={thresholdCents === null ? 'text-xs text-[var(--neg)] mt-1' : 'text-xs text-[var(--muted)] mt-1'}>
            {thresholdCents === null ? t('closeComparisonPanel.notAmountUsing', { amount: formatCurrency(CLOSE_COMPARISON_THRESHOLD_CENTS, currency) }) : t('closeComparisonPanel.workspaceCurrency')}
          </p>
        </div>
      </div>

      {[result.profitAndLoss, result.balanceSheet].some(st => Object.values(st.incomplete).some(Boolean)) && (
        <p role="alert" data-testid="close-comparison-incomplete" className="text-sm text-[var(--neg)]">
          {t('closeComparisonPanel.loadedLedgerHistoryIncompleteColumns')}
        </p>
      )}
      <BigMoveSummary bigMoves={result.bigMoves} currency={currency} />

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-[var(--text)]">{result.profitAndLoss.title}</h3>
        <ComparisonTable statement={result.profitAndLoss} currency={currency} result={result} />
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-[var(--text)]">{t('closeComparisonPanel.closingBalances', { title: result.balanceSheet.title })}</h3>
        <ComparisonTable statement={result.balanceSheet} currency={currency} result={result} />
      </div>
      <p className="text-xs text-[var(--muted)]">
        {t('closeComparisonPanel.accountsNoActivityTheseThree')}
      </p>
    </section>
  );
}
