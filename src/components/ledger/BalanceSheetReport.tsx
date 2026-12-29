import { toast } from 'sonner';
import { useMemo, useState } from 'react';
import { AlertCircle, Layers, HandCoins, ShieldCheck, Activity, FileSpreadsheet, ArrowUp, ArrowDown, ExternalLink } from 'lucide-react';
import { cn, formatCurrency as booksMoney, formatDate } from '../../lib/utils';
import type { ChartAccount } from '../../types';
import { accountGroupLayout, groupSubtotals, toggleAccountGroup, visibleGroupRows } from '../../lib/accountGroups';
import { BalanceSheetAccountRows } from './BalanceSheetAccountRows';
import { isEarningsAccount, isPostable, isTransactionInDateRange } from '../../lib/txFilters';
import { motion } from 'motion/react';
import MonthNavigator from '../ui/MonthNavigator';
import DrillDownModal from '../layout/DrillDownModal';
import { statementTotalDrill, type StatementTotal } from '../../lib/statementDrill';
import { balanceSheetEarningsRows, balanceSheetEarningsTotal } from '../../areas/reports/domain/balanceSheetEarnings';
import type { BalanceSheetModel } from './BalanceSheetView';
import { StatementColumns } from './StatementColumns';
import { ReportProvenanceNote } from '../reporting/ReportProvenanceNote';
import ReportPeriodHeading from '../reporting/ReportPeriodHeading';
import { GroupViewLink } from '../reporting/GroupViewLink';
import ReportEmptyState from '../reporting/ReportEmptyState';
import ReportNote from '../reporting/ReportNote';
import { useReportText } from '../reporting/useReportText';
import { accountValues, buildStatementChange, movementWindow } from '../../lib/statementChange';
import StatementChangePanel from '../reporting/StatementChangePanel';
import BalanceSheetComposition from './BalanceSheetComposition';
import { useAuthStore } from '../../stores/useAuthStore';
import { fill as fillText } from '../reporting/useReportText';
import { statementsWords } from '../../locales/areas/statements';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { percentOf } from '../../lib/percentBar';
import { stateWord } from '../../lib/stateWord';

/** R-7: the one sentence above the accounts, in the reader's language. */
function fillChangeSentence(
  reportText: (key: string, fallback: string) => string,
  sectionName: string,
  now: string, before: string, change: string, priorDate: string, asOfDate: string,
): string {
  return fillText(reportText('r.bs-change-sentence', '{section}: {now} on {asOf} and {before} on {prior}, a change of {change}.'),
    { section: sectionName, now, asOf: formatDate(asOfDate), before, prior: formatDate(priorDate), change }) + ' '
    + reportText('r.the-accounts-behind-it-biggest-share-first', 'The accounts behind it, biggest share first.');
}

export function BalanceSheetReport({ serverAsOf, columnMode, setColumnMode, showPercent, setShowPercent, columnStartDate, columnCompareStartDate, accounts, formatCurrency, formId, transactions, asOfDate, setAsOfDate, isComparative, setIsComparative, priorDate, setPriorDate, sortBy, sortDir, drillDownTarget, setDrillDownTarget, basis, chooseBasis, cashReady, provenance, loadingStates, isServerAuthoritative, loadServerReport, toggleSort, labels, currentData, prevData, exportBalanceSheet }: BalanceSheetModel) {
  const words = useArea(statementsWords);
  const bookCurrency = useBookCurrency();

  // C-95: the totals open the posted entries they are made of (the server explains the same figure).
  // On cash basis the server's totals carry cash adjustments the posted lines do not hold (unapplied
  // payments are added to liabilities), so the entries are not opened there and the button says why.
  const cashBasis = basis === 'cash';
  const workspaceCurrency = useAuthStore(state => state.getCurrentWorkspace()?.currency);
  const drillTotal = (total: StatementTotal) => {
    if (cashBasis) { toast.info(words('balanceSheetReport.cashBasisTotalsIncludeServers')); return; }
    const target = statementTotalDrill(total, transactions);
    if (target) setDrillDownTarget(target);
  };
  const totalIds = (section?: Record<string, number>) => Object.keys(section || {});
  /** the accounts whose balances make the earnings on this date (the same rule as calculateNetIncome) */
  const earningsAccountIds = accounts.filter(isEarningsAccount).map(account => account.id);
  const cashReason = words('balanceSheetReport.cashBasisTotalsIncludeServers2');
  const entriesLink = "min-h-11 px-1 text-xs font-bold uppercase tracking-wider text-[var(--muted)] underline decoration-dotted underline-offset-2 hover:text-[var(--brass-text)] focus-visible:text-[var(--focus)] disabled:no-underline disabled:opacity-60 self-end";
  // Account groups (K-14): the same accounts, a group's children indented under their parent with a
  // subtotal under them. A group starts open, and the section totals below are the report's own.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const groupedSection = (type: ChartAccount['type'], balances: Record<string, number>) => {
    const members = accounts.filter(account => account.type === type);
    const compare = (a: ChartAccount, b: ChartAccount) => {
      const comp = sortBy === 'code' ? (a.code || '').localeCompare(b.code || '')
        : sortBy === 'name' ? (a.name || '').localeCompare(b.name || '')
        : (balances[a.id] || 0) - (balances[b.id] || 0);
      return sortDir === 'asc' ? comp : -comp;
    };
    return {
      rows: visibleGroupRows(accountGroupLayout(members, compare), collapsedGroups),
      subtotals: groupSubtotals(members, account => ({ amount: balances[account.id] || 0 })),
    };
  };
  const assetGroups = groupedSection('asset', currentData.assets);
  const liabilityGroups = groupedSection('liability', currentData.liabilities);
  const equityGroups = groupedSection('equity', currentData.equity);

  // R-7: "what moved" between the two dates, from the sheet's own balances. The days between the two
  // dates are the movement, so the entries behind an account are exactly its change. Equity is left
  // out on purpose: the subtotal printed beside it also carries retained earnings, which is not an
  // account, so an account-by-account list could not add up to it.
  const reportText = useReportText();
  const [changeSection, setChangeSection] = useState<'assets' | 'liabilities' | null>(null);
  const movementDays = isComparative ? movementWindow(priorDate, asOfDate) : null;
  const assetsChange = useMemo(() => buildStatementChange(
    { assets: accountValues(accounts, currentData.assets, 'asset') },
    { assets: accountValues(accounts, prevData.assets, 'asset') },
    { signs: { assets: 1 } },
  ), [accounts, currentData.assets, prevData.assets]);
  const liabilitiesChange = useMemo(() => buildStatementChange(
    { liabilities: accountValues(accounts, currentData.liabilities, 'liability') },
    { liabilities: accountValues(accounts, prevData.liabilities, 'liability') },
    { signs: { liabilities: 1 } },
  ), [accounts, currentData.liabilities, prevData.liabilities]);
  const sectionChange = changeSection === 'assets' ? assetsChange : liabilitiesChange;

  // TB-6: two lines when the answer tells earlier years' profit from this year's (the server says where the line
  // is drawn); one line of all-time earnings otherwise, as it was.
  const earningsRows = balanceSheetEarningsRows({
    current: currentData,
    prior: prevData,
    labels,
    words,
    asOfDate,
  });
  const earningsTotal = balanceSheetEarningsTotal(currentData);

  return (
    <div className="space-y-6">
      {/* AUD-10: where these figures come from */}
      <ReportProvenanceNote id="bs-statement-provenance" provenance={provenance} onRefresh={loadServerReport} busy={loadingStates.balanceSheet} />
      {/* A-220: the as-of date in the reader's own date style */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ReportPeriodHeading
          asOf
          className="text-sm font-medium text-[var(--muted)] tabular-nums"
          startDate={columnStartDate}
          endDate={asOfDate}
          compareEndDate={isComparative ? priorDate : undefined}
        />
        {/* Z-20: the balances on this day across a group of books (the year so far for its profit) */}
        <GroupViewLink startDate={columnStartDate} endDate={asOfDate} basis={cashBasis ? 'cash' : 'accrual'} />
      </div>
      {/* R-4: the note for the date on screen */}
      <ReportNote key={`balance-sheet|${asOfDate}`} report="balance-sheet" startDate={asOfDate} endDate={asOfDate} />
      {serverAsOf && <p data-testid="bs-balances-source" className="text-xs text-[var(--muted)]">{words('balanceSheetReport.balancesIncludeEveryEntryThrough', { serverAsOf: formatDate(serverAsOf) })}</p>}


      {/* Period navigation/actions and aligned report filters. */}
      <div data-testid="report-controls" role="region" aria-label={words('balanceSheetReport.reportFilters')} className="p-4 sm:p-5 bg-[var(--surface)] border border-[var(--line)]/80 rounded-xl shadow-3xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <MonthNavigator
            className="[&_button]:min-h-11 [&_button]:min-w-11 [&_button]:text-[var(--text)]"
            currentDate={asOfDate}
            onMonthChange={({ end }) => setAsOfDate(end)}
          />
          {(basis === 'cash' || (columnMode === 'total' && !showPercent && !isComparative)) && <button data-report-primary-action
            onClick={exportBalanceSheet}
            className="flex min-h-11 items-center justify-center gap-2 px-4 py-2 bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--contrast-fg)] rounded-lg font-bold uppercase text-xs tracking-wider transition-all shadow-sm active:scale-95 group/btn w-full sm:w-auto cursor-pointer"
           aria-label={words('balanceSheetReport.exportExcel')}>
            <FileSpreadsheet aria-hidden="true" size={13} className="text-[var(--pos)] group-hover/btn:text-[var(--pos)] transition-colors shrink-0" />
            <span>{words('balanceSheetReport.exportExcel')}</span>
          </button>}
        </div>
        <div data-testid="report-filter-grid" className={cn("grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(130px,1fr)_minmax(146px,1.2fr)_minmax(128px,1fr)_minmax(210px,1.3fr)] gap-2 items-start", isComparative && "xl:grid-cols-[minmax(130px,1fr)_minmax(130px,1fr)_minmax(146px,1.2fr)_minmax(128px,1fr)_minmax(210px,1.3fr)]")}>
          <label data-filter-group className="flex min-w-0 flex-col gap-1 text-xs font-bold text-[var(--text)]" htmlFor={`${formId}-as-of`}>{words('balanceSheetReport.asReportingDate')}
            <input id={`${formId}-as-of`} type="date" value={asOfDate} onChange={(e) => setAsOfDate(e.target.value)} className="input-field bg-[var(--ink)] min-h-11 min-w-0 w-full border border-[var(--line)] text-xs font-semibold px-2 py-1 rounded-md focus-visible:ring-2 focus-visible:ring-[var(--focus)] outline-none text-[var(--text)] normal-case tracking-normal" />
          </label>
          {isComparative && <label data-filter-group className="flex min-w-0 flex-col gap-1 text-xs font-bold text-[var(--text)]" htmlFor={`${formId}-prior-as-of`}>{words('balanceSheetReport.priorAsReference')}
            <input id={`${formId}-prior-as-of`} type="date" value={priorDate} onChange={(e) => setPriorDate(e.target.value)} className="input-field bg-[var(--ink)] min-h-11 min-w-0 w-full border border-[var(--line)] text-xs font-semibold px-2 py-1 rounded-md focus-visible:ring-2 focus-visible:ring-[var(--focus)] outline-none text-[var(--text)] normal-case tracking-normal" />
          </label>}
          <label data-filter-group className="flex min-w-0 flex-col gap-1 text-xs font-bold text-[var(--text)]">{words('balanceSheetReport.basis')}
            <select aria-label={words('balanceSheetReport.basis')} value={basis} onChange={e => chooseBasis(e.target.value === 'cash' ? 'cash' : 'accrual')} className="input-field bg-[var(--ink)] min-h-11 min-w-0 w-full border border-[var(--line)] text-xs font-semibold px-2 py-1 rounded-md focus-visible:ring-2 focus-visible:ring-[var(--focus)] outline-none text-[var(--text)] normal-case tracking-normal">
              <option value="accrual">{words('balanceSheetReport.accrualAsPosted')}</option><option value="cash">{words('balanceSheetReport.cashWhenPaid')}</option>
            </select>
          </label>
          <div data-filter-group className="flex min-w-0 flex-col gap-1 text-xs font-bold text-[var(--text)]">
            <span>{words('balanceSheetReport.comparison')}</span>
            <label htmlFor={`${formId}-comparative`} aria-label={words('balanceSheetReport.comparativeYearYear')} className="flex min-h-11 items-center gap-2 cursor-pointer rounded focus-within:outline focus-within:outline-2 focus-within:outline-[var(--focus)]">
              <input id={`${formId}-comparative`} type="checkbox" className="sr-only" checked={isComparative} disabled={basis === 'cash'} onChange={(e) => setIsComparative(e.target.checked)} />
              <span aria-hidden="true" className={cn("w-8 h-4 shrink-0 rounded-full flex items-center p-0.5", isComparative ? "bg-[var(--brass)]" : "bg-[var(--elevated)]")}>
                <span className={cn("w-3 h-3 bg-[var(--surface)] rounded-full shadow-sm", isComparative ? "translate-x-4 rtl:-translate-x-4" : "translate-x-0")} />
              </span>
              <span className="text-xs text-[var(--text)]">{words('balanceSheetReport.previousYear')}</span>
            </label>
          </div>
          <div data-filter-group className="flex min-w-0 flex-col gap-1 text-xs font-bold text-[var(--text)]"><span>{words('balanceSheetReport.sort')}</span>
            <div className="flex items-center gap-1 bg-[var(--ink)] rounded-lg">
            {(['code', 'name', 'balance'] as const).map(field => (
              <button
                key={field}
                aria-pressed={sortBy === field}
                onClick={() => toggleSort(field)}
                className={cn(
                  "option-state min-h-11 min-w-11 flex-1 justify-center px-2 py-1 text-xs font-bold tracking-normal rounded transition-colors flex items-center gap-1 cursor-pointer",
                  sortBy === field ? "shadow-xs" : "text-[var(--text)] hover:text-[var(--text)]"
                )}
              >
                <span>{stateWord(field)}</span>
                {sortBy === field && (
                  sortDir === 'asc' ? <ArrowUp aria-hidden="true" size={9} /> : <ArrowDown aria-hidden="true" size={9} />
                )}
              </button>
            ))}
            </div>
          </div>
        </div>
      </div>

      {accounts.length === 0 && (
        <ReportEmptyState title={words('balanceSheetReport.noAccountsYet')} description={words('balanceSheetReport.setUpChartAccountsThen')} />
      )}

      {/* Balance check Card */}
      <div className="flex flex-col md:flex-row md:items-center justify-between p-5 bg-[var(--contrast-bg)] rounded-xl text-[var(--contrast-fg)] shadow-sm relative overflow-hidden border border-[var(--line)] gap-4">
        <div className="absolute technical-grid inset-0 opacity-[0.03] pointer-events-none" />
        <div className="flex flex-col relative z-10">
          <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider mb-1">{words('balanceSheetReport.balanceCheck')}</span>
          <div className="flex items-baseline gap-3">
             <span className="text-xl font-black text-[var(--contrast-fg)] tracking-tight">
               {currentData.isBalanced ? labels.isBalancedSuccess : words('balanceSheetReport.driftAlert')}
             </span>
             <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">
               • {currentData.isBalanced ? words('balanceSheetReport.stable') : labels.isBalancedDrift}
             </p>
          </div>
        </div>

        <div className="flex items-center gap-6 relative z-10">
          {isComparative && (
            <div className="text-right">
              <span className="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest leading-none mb-1">{words('balanceSheetReport.as', { priorDate: formatDate(priorDate) })}</span>
              <span className="block text-xs font-mono font-medium text-[var(--muted)] tabular-nums whitespace-nowrap">
                <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(prevData.totalAssets, bookCurrency)}</bdi> {fillNodes(words('balanceSheetReport.assetsClaims'), { amount: <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(prevData.totalClaims, bookCurrency)}</bdi> })}
              </span>
            </div>
          )}
          <motion.div 
            animate={currentData.isBalanced ? { scale: [1, 1.02, 1] } : { x: [0, -3, 3, -3, 3, 0] }}
            transition={{ duration: 3, repeat: Infinity }}
            className={cn(
              "w-8 h-8 rounded-lg flex items-center justify-center border font-bold text-xs relative z-10 shadow-sm shrink-0",
              currentData.isBalanced 
                ? "bg-[var(--pos)]/10 border-[var(--pos)]/30/20 text-[var(--pos)]" 
                : "bg-[var(--neg)]/10 border-[var(--neg)]/30/20 text-[var(--neg)]"
            )}
          >
            {currentData.isBalanced ? <ShieldCheck aria-hidden="true" size={16} /> : <AlertCircle aria-hidden="true" size={16} />}
          </motion.div>
        </div>
      </div>

      {/* R-7: the accounts behind the movement, offered beside the comparison it belongs to */}
      {movementDays && !cashBasis && (
        <div data-bs-what-moved className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">
            {reportText('r.since-the-compared-date', 'Since the compared date')} {formatDate(priorDate)}
          </span>
          <button
            type="button"
            onClick={() => setChangeSection(section => section === 'assets' ? null : 'assets')}
            aria-expanded={changeSection === 'assets'}
            className={cn(entriesLink, 'rounded-lg border border-[var(--line)] px-3 no-underline')}
          >{reportText('r.what-moved-in-total-assets', 'What moved in total assets')}</button>
          <button
            type="button"
            onClick={() => setChangeSection(section => section === 'liabilities' ? null : 'liabilities')}
            aria-expanded={changeSection === 'liabilities'}
            className={cn(entriesLink, 'rounded-lg border border-[var(--line)] px-3 no-underline')}
          >{reportText('r.what-moved-in-total-liabilities', 'What moved in total liabilities')}</button>
        </div>
      )}

      {currentData.orphanedLines && currentData.orphanedLines.length > 0 && (
        <div className="p-4 bg-[var(--warn)]/10 border border-[var(--warn-line)]/30 rounded-xl flex items-start gap-3 text-[var(--warn)] dark:text-[var(--warn)]">
          <AlertCircle aria-hidden="true" className="w-5 h-5 text-[var(--warn)] dark:text-[var(--warn)] shrink-0 mt-0.5" />
          <div className="flex-1 text-xs">
            <p className="font-bold uppercase tracking-wider text-[var(--warn)] dark:text-[var(--warn)]">
              {currentData.orphanedLines.length > 1 ? words('balanceSheetReport.orphanedAccountReferencesDetectedLines', { count: currentData.orphanedLines.length }) : words('balanceSheetReport.orphanedAccountReferencesDetectedLine', { count: currentData.orphanedLines.length })}
            </p>
            <p className="mt-1 text-[var(--muted)]">
              {words('balanceSheetReport.transactionsReferenceAccountsNotFound')}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {Array.from(new Set(currentData.orphanedLines.map(l => l.accountId))).map(accId => (
                <span key={accId} className="px-2 py-0.5 bg-[var(--warn-soft)] rounded text-xs font-mono font-medium">
                  {words('balanceSheetReport.missingId', { accId })}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {basis === 'cash' && (
        <p role="status" className="text-xs text-[var(--muted)]">
          {cashReady
            ? <>{words('balanceSheetReport.cashBasisWhatCustomersOwe')}{currentData.leftOut ? currentData.leftOut === 1 ? ` ${words('balanceSheetReport.1EntryReceivablesPayablesWithout')}` : ` ${words('balanceSheetReport.entriesReceivablesPayablesWithoutCash', { leftOut: currentData.leftOut })}` : ''}</>
            : loadingStates.bs ? words('balanceSheetReport.calculatingCashBasis') : words('balanceSheetReport.cashBasisCalculatedServerCould')}
        </p>
      )}
      {basis === 'accrual' && <StatementColumns kind="bs" title={words('balanceSheetReport.balanceSheet')} accounts={accounts} transactions={transactions}
        startDate={columnStartDate} endDate={asOfDate} compare={isComparative}
        compareStartDate={columnCompareStartDate} compareEndDate={priorDate}
        mode={columnMode} onModeChange={setColumnMode} showPercent={showPercent} onPercentChange={setShowPercent}
        totalData={currentData} previousTotalData={prevData} totalAuthoritative={isServerAuthoritative}
        formatMoney={cents => formatCurrency(cents, bookCurrency)} sortBy={sortBy} sortDir={sortDir} onSort={toggleSort}
        onDrillDown={(accountName, selectedTransactions, explain) => setDrillDownTarget({ accountName, transactions: selectedTransactions, explain })} />}
      {/* D-54: the composition of the statement on screen (cash basis: once the server's answer is in) */}
      {(basis === 'accrual' || cashReady) && <BalanceSheetComposition data={currentData} accounts={accounts} asOfDate={asOfDate} currency={workspaceCurrency} />}
      {(basis === 'cash' || (columnMode === 'total' && !showPercent && !isComparative)) && (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Assets Column */}
        <motion.div 
          initial={{ y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-[var(--surface)] rounded-xl border border-[var(--line)]/80 shadow-3xs overflow-hidden group hover:border-[var(--line)] transition-all flex flex-col"
        >
          <div className="p-4 border-b border-[var(--line)] bg-[var(--ink)]/50 flex justify-between items-center relative overflow-hidden shrink-0">
            <div className="absolute top-0 end-0 p-2 opacity-[0.015] pointer-events-none group-hover:rotate-6 transition-transform duration-700">
              <Layers aria-hidden="true" size={80} className="text-[var(--text)]" />
            </div>
            <div className="relative z-10">
              <h2 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider leading-none">{labels.assetsLabel}</h2>
              <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider mt-1 block">{labels.assetsSub}</span>
            </div>
          </div>
          <div className="p-4 flex-1 flex flex-col justify-between">
            <div className="space-y-2">
              <BalanceSheetAccountRows
                rows={assetGroups.rows} subtotals={assetGroups.subtotals} balances={currentData.assets}
                priorBalances={prevData.assets} isComparative={isComparative} greenWhen="up"
                fallbackCategory={words('balanceSheetReport.directAsset')} formatCurrency={formatCurrency}
                collapsedGroups={collapsedGroups}
                onToggleGroup={(accountId) => setCollapsedGroups(collapsed => toggleAccountGroup(collapsed, accountId))}
                onDrillDown={setDrillDownTarget} transactions={transactions} asOfDate={asOfDate} />
            </div>
            <div className="mt-6 pt-4 border-t border-[var(--line)] flex flex-wrap justify-between items-center gap-x-4 gap-y-2">
              <div className="flex items-center gap-1.5">
                 <Activity aria-hidden="true" size={14} className="text-[var(--muted)] shrink-0" />
                 <span className="text-[var(--text)] font-bold uppercase tracking-wider text-xs">{words('balanceSheetReport.total', { assetsLabel: labels.assetsLabel })}</span>
              </div>
              <div className="text-end">
                <span className="text-lg font-mono font-bold text-[var(--text)] tracking-tight block tabular-nums whitespace-nowrap"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(currentData.totalAssets, bookCurrency)}</bdi></span>
                {isComparative && prevData.totalAssets !== 0 && (
                  <span className={cn("text-xs font-bold block mt-1", currentData.totalAssets >= prevData.totalAssets ? "text-[var(--pos)]" : "text-[var(--neg)]")}>
                    {words('balanceSheetReport.vsPrior', { value: (percentOf(currentData.totalAssets - prevData.totalAssets, Math.abs(prevData.totalAssets))).toFixed(1) })}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => drillTotal({ name: words('balanceSheetReport.total', { assetsLabel: labels.assetsLabel }), accountIds: totalIds(currentData.assets), expectedCents: currentData.totalAssets, sign: 1, endDate: asOfDate || undefined })}
                aria-label={words('balanceSheetReport.seeEntriesBehindTotal', { assetsLabel: labels.assetsLabel })}
                disabled={cashBasis}
                title={cashBasis ? cashReason : undefined}
                className={entriesLink}
              >{words('balanceSheetReport.entries')}</button>
            </div>
          </div>
        </motion.div>

        {/* Liabilities & Equity Column */}
        <motion.div 
          initial={{ y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-[var(--surface)] rounded-xl border border-[var(--line)]/80 shadow-3xs overflow-hidden group hover:border-[var(--line)] transition-all flex flex-col"
        >
          <div className="p-4 border-b border-[var(--line)] bg-[var(--ink)]/50 flex justify-between items-center relative overflow-hidden shrink-0">
            <div className="absolute top-0 end-0 p-2 opacity-[0.015] pointer-events-none group-hover:-rotate-6 transition-transform duration-700">
               <HandCoins aria-hidden="true" size={80} className="text-[var(--text)]" />
            </div>
            <div className="relative z-10">
              <h2 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider leading-none">{labels.liabilitiesLabel} & {labels.equityLabel}</h2>
              <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider mt-1 block">{labels.liabilitiesSub} / {labels.equitySub}</span>
            </div>
          </div>
          <div className="p-4 flex-1 flex flex-col justify-between">
            <div className="space-y-6">
              {/* Liabilities Section */}
              <div className="space-y-2">
                <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider truncate border-b border-[var(--line)] pb-2">{labels.liabilitiesLabel}</p>
                <BalanceSheetAccountRows
                  rows={liabilityGroups.rows} subtotals={liabilityGroups.subtotals} balances={currentData.liabilities}
                  priorBalances={prevData.liabilities} isComparative={isComparative} greenWhen="down"
                  fallbackCategory={words('balanceSheetReport.currentLiability')} formatCurrency={formatCurrency}
                  collapsedGroups={collapsedGroups}
                  onToggleGroup={(accountId) => setCollapsedGroups(collapsed => toggleAccountGroup(collapsed, accountId))}
                  onDrillDown={setDrillDownTarget} transactions={transactions} asOfDate={asOfDate} />
                {Boolean(currentData.notApplied) && (
                  <div className="flex justify-between items-center p-3 text-xs text-[var(--text)]">
                    <span>{words('balanceSheetReport.paidNotYetAppliedInvoice')}</span>
                    <span className="font-mono tabular-nums whitespace-nowrap"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(currentData.notApplied || 0, bookCurrency)}</bdi></span>
                  </div>
                )}
                <div className="flex flex-wrap justify-between items-center pt-2 text-[var(--muted)] text-xs font-bold uppercase tracking-wider">
                  <span>{words('balanceSheetReport.subTotalLiabilities')}</span>
                  <span className="font-mono font-semibold tabular-nums whitespace-nowrap"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(currentData.totalLiabilities, bookCurrency)}</bdi></span>
                  <button
                    type="button"
                    onClick={() => drillTotal({ name: words('balanceSheetReport.subTotal', { liabilitiesLabel: labels.liabilitiesLabel }), accountIds: totalIds(currentData.liabilities), expectedCents: currentData.totalLiabilities, sign: -1, endDate: asOfDate || undefined })}
                    aria-label={words('balanceSheetReport.seeEntriesBehindSubTotal', { liabilitiesLabel: labels.liabilitiesLabel })}
                    disabled={cashBasis}
                    title={cashBasis ? cashReason : undefined}
                    className={entriesLink}
                  >{words('balanceSheetReport.entries')}</button>
                </div>
              </div>

              {/* Equity Section */}
              <div className="space-y-2">
                <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider truncate border-b border-[var(--line)] pb-2">{labels.equityLabel}</p>
                <BalanceSheetAccountRows
                  rows={equityGroups.rows} subtotals={equityGroups.subtotals} balances={currentData.equity}
                  priorBalances={prevData.equity} isComparative={isComparative} greenWhen="down"
                  fallbackCategory={words('balanceSheetReport.ownerEquity')} formatCurrency={formatCurrency}
                  collapsedGroups={collapsedGroups}
                  onToggleGroup={(accountId) => setCollapsedGroups(collapsed => toggleAccountGroup(collapsed, accountId))}
                  onDrillDown={setDrillDownTarget} transactions={transactions} asOfDate={asOfDate} />

                {/* TB-6: the profit of earlier years (Retained Earnings) and of the fiscal year on screen (Net
                    Income) are two lines, so a year's profit does not sit in equity for ever. One line when the
                    answer could not tell them apart (cash basis), as before. */}
                {earningsRows.map(row => (
                  <button
                    key={row.key}
                    type="button" onClick={() => {
                      const matchedTxs = transactions.filter(t => isPostable(t) && isTransactionInDateRange(t, row.startDate, row.endDate) && t.lines?.some(l => {
                        const account = accounts.find(a => a.id === l.accountId);
                        return account && isEarningsAccount(account);
                      }));
                      setDrillDownTarget({ accountName: row.label, transactions: matchedTxs, explain: { accountIds: earningsAccountIds, startDate: row.startDate, endDate: row.endDate || undefined, expectedCents: row.amount, sign: -1 } });
                    }}
                    title={words('balanceSheetReport.clickDrillDownIntoRetained')}
                    className="w-full text-start flex justify-between items-center bg-[var(--brass-soft)] hover:bg-[var(--surface)] text-[var(--text)] p-2 rounded-lg transition-all border border-[var(--brass-line)] hover:border-[var(--brass)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] min-h-11 min-w-0 cursor-pointer group/row"
                    data-testid={`bs-earnings-${row.key}`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 bg-[var(--panel)] text-[var(--text)] rounded-md flex items-center justify-center text-xs font-bold font-mono border border-[var(--line)] shrink-0">
                        {words('balanceSheetReport.inc')}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[var(--text)] uppercase tracking-tight min-w-0 flex items-center gap-1.5">
                          <span className="min-w-0 [overflow-wrap:anywhere] sm:truncate">{row.label}</span>
                          <ExternalLink aria-hidden="true" size={10} className="opacity-0 group-hover/row:opacity-100 text-[var(--text)] transition-opacity" />
                        </p>
                        <p className="text-xs font-bold text-[var(--text)] uppercase tracking-wider [overflow-wrap:anywhere] sm:truncate">{row.sub}</p>
                      </div>
                    </div>
                    <div className="flex flex-col items-end shrink-0 ms-2">
                      <span className="font-mono font-bold text-xs text-[var(--text)] tabular-nums whitespace-nowrap">
                        <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(row.amount, bookCurrency)}</bdi>
                      </span>
                      {isComparative && (
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="font-mono text-xs text-[var(--text)] tabular-nums whitespace-nowrap">{fillNodes(words('balanceSheetAccountRows.prev'), { amount: <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(row.prior, bookCurrency)}</bdi> })}</span>
                          {row.prior !== 0 && (
                            <span className="text-xs font-bold text-[var(--text)]">
                              {(percentOf(row.amount - row.prior, Math.abs(row.prior))).toFixed(1)}%
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </button>
                ))}

                <div className="flex flex-wrap justify-between items-center pt-2 text-[var(--muted)] text-xs font-bold uppercase tracking-wider">
                  <span>{words('balanceSheetReport.subTotalLiabilities')}</span>
                  <span className="font-mono font-semibold tabular-nums whitespace-nowrap"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(currentData.totalLiabilities, bookCurrency)}</bdi></span>
                  <button
                    type="button"
                    onClick={() => drillTotal({ name: words('balanceSheetReport.subTotal', { liabilitiesLabel: labels.liabilitiesLabel }), accountIds: totalIds(currentData.liabilities), expectedCents: currentData.totalLiabilities, sign: -1, endDate: asOfDate || undefined })}
                    aria-label={words('balanceSheetReport.seeEntriesBehindSubTotal', { liabilitiesLabel: labels.liabilitiesLabel })}
                    disabled={cashBasis}
                    title={cashBasis ? cashReason : undefined}
                    className={entriesLink}
                  >{words('balanceSheetReport.entries')}</button>
                </div>
              </div>

              {/* Equity Section */}
              <div className="space-y-2">
                <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider truncate border-b border-[var(--line)] pb-2">{labels.equityLabel}</p>
                <BalanceSheetAccountRows
                  rows={equityGroups.rows} subtotals={equityGroups.subtotals} balances={currentData.equity}
                  priorBalances={prevData.equity} isComparative={isComparative} greenWhen="down"
                  fallbackCategory={words('balanceSheetReport.ownerEquity')} formatCurrency={formatCurrency}
                  collapsedGroups={collapsedGroups}
                  onToggleGroup={(accountId) => setCollapsedGroups(collapsed => toggleAccountGroup(collapsed, accountId))}
                  onDrillDown={setDrillDownTarget} transactions={transactions} asOfDate={asOfDate} />

                {/* Retained Earnings Line Item */}
                <button
                  type="button" onClick={() => {
                    const matchedTxs = transactions.filter(t => isPostable(t) && isTransactionInDateRange(t, undefined, asOfDate) && t.lines?.some(l => {
                      const account = accounts.find(a => a.id === l.accountId);
                      return account && (account.type === 'income' || account.type === 'revenue' || account.type === 'expense' || account.type === 'cost_of_goods');
                    }));
                    setDrillDownTarget({ accountName: words('balanceSheetReport.retainedEarningsIncomeExpenses'), transactions: matchedTxs, explain: { accountIds: earningsAccountIds, endDate: asOfDate || undefined, expectedCents: currentData.netIncome, sign: -1 } });
                  }}
                  title={words('balanceSheetReport.clickDrillDownIntoRetained')}
                  className="w-full text-start flex justify-between items-center bg-[var(--brass-soft)] hover:bg-[var(--surface)] text-[var(--text)] p-2 rounded-lg transition-all border border-[var(--brass-line)] hover:border-[var(--brass)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] min-h-11 min-w-0 cursor-pointer group/row"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 bg-[var(--panel)] text-[var(--text)] rounded-md flex items-center justify-center text-xs font-bold font-mono border border-[var(--line)] shrink-0">
                      {words('balanceSheetReport.inc')}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[var(--text)] uppercase tracking-tight min-w-0 flex items-center gap-1.5">
                        <span className="min-w-0 [overflow-wrap:anywhere] sm:truncate">{labels.retainedEarningsLabel}</span>
                        <ExternalLink aria-hidden="true" size={10} className="opacity-0 group-hover/row:opacity-100 text-[var(--text)] transition-opacity" />
                      </p>
                      <p className="text-xs font-bold text-[var(--text)] uppercase tracking-wider [overflow-wrap:anywhere] sm:truncate">{labels.retainedEarningsSub}</p>
                    </div>
                  </div>
                  <div className="flex flex-col items-end shrink-0 ms-2">
                    <span className="font-mono font-bold text-xs text-[var(--text)] tabular-nums whitespace-nowrap">
                      <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(currentData.netIncome, bookCurrency)}</bdi>
                    </span>
                    {isComparative && (
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="font-mono text-xs text-[var(--text)] tabular-nums whitespace-nowrap">{fillNodes(words('balanceSheetAccountRows.prev'), { amount: <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(prevData.netIncome, bookCurrency)}</bdi> })}</span>
                        {prevData.netIncome !== 0 && (
                          <span className="text-xs font-bold text-[var(--text)]">
                            {(percentOf(currentData.netIncome - prevData.netIncome, Math.abs(prevData.netIncome))).toFixed(1)}%
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </button>

                <div className="flex flex-wrap justify-between items-center pt-2 text-[var(--muted)] text-xs font-bold uppercase tracking-wider">
                  <span>{words('balanceSheetReport.subTotalEquity')}</span>
                  <span className="font-mono font-semibold tabular-nums whitespace-nowrap"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(currentData.totalEquity + earningsTotal, bookCurrency)}</bdi></span>
                  <button
                    type="button"
                    onClick={() => drillTotal({
                      name: words('balanceSheetReport.subTotal2', { equityLabel: labels.equityLabel }),
                      // the subtotal printed beside this button is the equity accounts plus the earnings
                      accountIds: [...totalIds(currentData.equity), ...earningsAccountIds],
                      expectedCents: currentData.totalEquity + earningsTotal,
                      sign: -1,
                      endDate: asOfDate || undefined,
                    })}
                    aria-label={words('balanceSheetReport.seeEntriesBehindSubTotal2', { equityLabel: labels.equityLabel })}
                    disabled={cashBasis}
                    title={cashBasis ? cashReason : undefined}
                    className={entriesLink}
                  >{words('balanceSheetReport.entries')}</button>
                </div>
              </div>
            </div>

            {/* Combined Total Liabilities & Equity */}
            <div className="mt-6 pt-4 border-t border-[var(--line)] flex flex-wrap justify-between items-center gap-x-4 gap-y-2">
              <div className="space-y-0.5 min-w-0">
                <span className="text-[var(--text)] font-bold uppercase tracking-wider text-xs block">{labels.totalClaimsLabel}</span>
                {!currentData.isBalanced && (
                  <motion.span 
                    animate={{ opacity: [1, 0.4, 1] }}
                    transition={{ duration: 1.5, repeat: Infinity }}
                    className="text-xs text-[var(--neg)] font-bold uppercase tracking-wider flex items-center gap-1 truncate"
                  >
                    <AlertCircle aria-hidden="true" size={10} className="shrink-0" /> {words('balanceSheetReport.balanceDriftDetected')}
                  </motion.span>
                )}
              </div>
              <div className="ms-auto text-end shrink-0">
                <span className="text-lg font-mono font-bold text-[var(--text)] tracking-tight block tabular-nums whitespace-nowrap">
                  <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(currentData.totalClaims, bookCurrency)}</bdi>
                </span>
                {isComparative && prevData.totalClaims !== 0 && (
                  <span className={cn("text-xs font-bold block mt-1", currentData.totalClaims >= prevData.totalClaims ? "text-[var(--pos)]" : "text-[var(--neg)]")}>
                    {words('balanceSheetReport.vsPrior', { value: (((currentData.totalClaims - prevData.totalClaims) / Math.abs(prevData.totalClaims)) * 100).toFixed(1) })}
                  </span>
                )}
              </div>
            </div>
          </div>
        </motion.div>
      </div>

      )}

      {changeSection && movementDays && (
        <StatementChangePanel
          title={changeSection === 'assets'
            ? reportText('r.what-moved-in-total-assets', 'What moved in total assets')
            : reportText('r.what-moved-in-total-liabilities', 'What moved in total liabilities')}
          summary={fillChangeSentence(reportText, changeSection === 'assets' ? labels.assetsLabel : labels.liabilitiesLabel, formatCurrency(sectionChange.currentTotalCents, bookCurrency), formatCurrency(sectionChange.priorTotalCents, bookCurrency), formatCurrency(sectionChange.changeCents, bookCurrency), priorDate, asOfDate)}
          change={sectionChange}
          source={{ kind: 'movement', start: movementDays.start, end: movementDays.end }}
          sign={1}
          formatCurrency={formatCurrency}
          onClose={() => setChangeSection(null)}
        />
      )}

      {/* Drill-Down Modal */}

      {drillDownTarget && (
        <DrillDownModal
          isOpen={!!drillDownTarget}
          onClose={() => setDrillDownTarget(null)}
          accountName={drillDownTarget.accountName}
          from={words('balanceSheetReport.balanceSheet')}
          transactions={drillDownTarget.transactions}
          formatCurrency={booksMoney}
          explain={drillDownTarget.explain}
        />
      )}
    </div>
  );
}
