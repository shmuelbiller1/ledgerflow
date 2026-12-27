import React, { useMemo, useState } from 'react';
import { screenLazy as lazy } from '../../lib/screenLazy';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { formatDate, formatCurrency, getLocalDateISO } from '../../lib/utils';
import { monthBrushPeriod } from '../../lib/chartDrillShapes';
import { reportStateToParams } from '../../lib/reportPermalink';
import { validCustomReportPeriod, type CustomReportPeriod } from '../../lib/reportCustomPeriod';
import { computeChartsData } from '../../lib/chartsData';
import { useBalanceEntries } from '../../hooks/useBalanceEntries';
import ChartExploration from '../charts/ChartExploration';
import FinancialChartPanels from '../charts/FinancialChartPanels';
import CashRunwayChart from '../charts/CashRunwayChart';
import { useAuthStore } from '../../stores/useAuthStore';
import { TrendingUp, Flame, Clock } from 'lucide-react';
import { financeWords } from '../../locales/areas/finance';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
const AccountBalanceChart = lazy(() => import('../charts/AccountBalanceChart'));

export default function FinancialChartsDashboard() {
  const uid = useAuthStore(state => state.user?.uid), workspace = useAuthStore(state => state.currentWorkspaceId);
  return <ScopedChartsDashboard key={JSON.stringify([uid, workspace])} />;
}
function ScopedChartsDashboard() {
  const t = useArea(financeWords);
  const bookCurrency = useBookCurrency();
  const uid = useAuthStore(state => state.user?.uid), workspace = useAuthStore(state => state.currentWorkspaceId);
  const scope = JSON.stringify([uid, workspace]);
  const [selectedPeriod, setSelectedPeriod] = useState<CustomReportPeriod | undefined>(() => {
    const query = new URLSearchParams(window.location.search);
    const period = { startDate: query.get('start') || '', endDate: query.get('end') || '' };
    return (!query.has('chartScope') || query.get('chartScope') === scope) && validCustomReportPeriod(period) ? period : undefined;
  });
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const partial = useLedgerStore(s => !!s.truncatedCollections.chartAccounts || !!s.truncatedCollections.transactions);
  const [timeRange, setTimeRange] = useState<'6m' | '12m'>('6m');

  // Compute monthly revenue, expenses, burn rate, and profit
  // all amounts in cents of the base currency (src/lib/chartsData.ts, tested; L-155)
  // L-123 step 3d: the cash balances read the server's sums through the oldest loaded day (the months stay the loaded entries)
  const { entries: balanceTx, serverAsOf } = useBalanceEntries(transactions, undefined, workspace || undefined);
  const currency = useAuthStore(state => state.getCurrentWorkspace()?.currency);
  const data = useMemo(() => computeChartsData(transactions, accounts, timeRange === '6m' ? 6 : 12, serverAsOf ? balanceTx : undefined, currency), [transactions, accounts, timeRange, balanceTx, serverAsOf, currency]);
  const months = data.months.map(month => month.month);
  const defaultPeriod = monthBrushPeriod(months, 0, months.length - 1);
  const today = getLocalDateISO();
  const period = selectedPeriod || defaultPeriod || { startDate: `${today.slice(0, 7)}-01`, endDate: today };
  const chosen = data.months.map((month, index) => ({ month: month.month, index })).filter(row => !selectedPeriod || (row.month >= selectedPeriod.startDate.slice(0, 7) && row.month <= selectedPeriod.endDate.slice(0, 7)));
  const selectionRange: [number, number] | undefined = selectedPeriod && chosen.length ? [chosen[0].index, chosen[chosen.length - 1].index] : undefined;
  const choosePeriod = (next: CustomReportPeriod | undefined) => {
    setSelectedPeriod(next);
    const url = new URL(window.location.href);
    if (next) { url.searchParams.set('start', next.startDate); url.searchParams.set('end', next.endDate); url.searchParams.set('chartScope', scope); }
    else { url.searchParams.delete('start'); url.searchParams.delete('end'); url.searchParams.delete('chartScope'); }
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  };
  const onRangeChange = ([start, end]: [number, number]) => { const next = monthBrushPeriod(months, start, end); if (next) choosePeriod(next); };
  const reportParams = reportStateToParams({ report: 'pnl', year: Number(period.endDate.slice(0, 4)), timeframe: 'month', quarter: 0, month: Number(period.endDate.slice(5, 7)) - 1, compare: 'none', ...period });

  return (
    <div className="w-full min-w-0 p-6 md:p-8 space-y-8 max-w-7xl mx-auto">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-[var(--line)]">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text)] tracking-tight">{t('financialChartsDashboard.executiveFinancialVisualizer')}</h1>
          <p className="text-xs text-[var(--muted)] font-medium">{t('financialChartsDashboard.realTimeBurnRateCash')}</p>
        </div>

        <div className="flex items-center gap-2 bg-[var(--surface)] dark:bg-[var(--elevated)] p-1 rounded-xl">
          <button
            onClick={() => { setTimeRange('6m'); choosePeriod(undefined); }}
            className={`min-h-11 px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer ${
              timeRange === '6m' ? 'bg-[var(--panel)] text-[var(--text)] shadow-xs' : 'text-[var(--muted)] hover:text-[var(--text)]'
            }`}
          >
            {t('financialChartsDashboard.last6Months')}
          </button>
          <button
            onClick={() => { setTimeRange('12m'); choosePeriod(undefined); }}
            className={`min-h-11 px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer ${
              timeRange === '12m' ? 'bg-[var(--panel)] text-[var(--text)] shadow-xs' : 'text-[var(--muted)] hover:text-[var(--text)]'
            }`}
          >
            {t('financialChartsDashboard.last12Months')}
          </button>
        </div>
      </div>

      {/* Metric Callouts */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="p-6 bg-[var(--panel)] border border-[var(--line)] rounded-2xl shadow-xs">
          <div className="flex items-center justify-between text-[var(--muted)] mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">{t('financialChartsDashboard.cashRunway')}</span>
            <Clock size={18} className="text-[var(--pos)]" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-extrabold text-[var(--text)]">{data.runwayMonths ?? '—'}</span>
            <span className="text-xs font-semibold text-[var(--muted)]">{t('financialChartsDashboard.monthsRemaining')}</span>
          </div>
          <p className="text-xs text-[var(--muted)] mt-2">{data.runwayMonths === null ? t('financialChartsDashboard.needsCashBalanceSomeSpending') : t('financialChartsDashboard.basedCashBalance', { amount: formatCurrency(data.totalCashCents, bookCurrency) })}</p>
        </div>

        <div className="p-6 bg-[var(--panel)] border border-[var(--line)] rounded-2xl shadow-xs">
          <div className="flex items-center justify-between text-[var(--muted)] mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">{t('financialChartsDashboard.averageMonthlyBurn')}</span>
            <Flame size={18} className="text-[var(--neg)]" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-extrabold text-[var(--text)]">{formatCurrency(data.avgBurnCents, bookCurrency)}</span>
            <span className="text-xs font-semibold text-[var(--muted)]">/ mo</span>
          </div>
          <p className="text-xs text-[var(--muted)] mt-2">{t('financialChartsDashboard.averageOperatingExpensesOverSelected')}</p>
        </div>

        <div className="p-6 bg-[var(--panel)] border border-[var(--line)] rounded-2xl shadow-xs">
          <div className="flex items-center justify-between text-[var(--muted)] mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">{t('financialChartsDashboard.netProfitTrend')}</span>
            <TrendingUp size={18} className="text-[var(--brass-text)]" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-extrabold text-[var(--text)]">
              {formatCurrency(data.months.reduce((sum, m) => sum + m.profitCents, 0), bookCurrency)}
            </span>
            <span className="text-xs font-semibold text-[var(--pos)]">{t('financialChartsDashboard.netTotal')}</span>
          </div>
          <p className="text-xs text-[var(--muted)] mt-2">{t('financialChartsDashboard.cumulativeNetMarginPeriod')}</p>
        </div>
      </div>

      <div className="space-y-2">
        <p role="status">{period ? t('financialChartsDashboard.reportPeriod', { startDate: formatDate(period.startDate), endDate: formatDate(period.endDate) }) : t('financialChartsDashboard.noPlottedMonthsAvailableReport')}</p>
        <p className="text-sm">{t('financialChartsDashboard.timePlotsShowLoadedWhole')}</p>
        {partial && <p role="alert">{t('financialChartsDashboard.loadedLedgerHistoryIncompleteTime')}</p>}
        {serverAsOf && <p data-testid="charts-balances-source" className="text-xs text-[var(--muted)]">{t('financialChartsDashboard.cashRunwayIncludeEveryEntry', { serverAsOf: formatDate(serverAsOf) })}</p>}
        <p className="text-sm">{!months.length ? `${t('financialChartsDashboard.noTimeSeriesMonthsAvailable')} ` : ''}{`${t('financialChartsDashboard.brushSetsReportPeriodBoth')} `}{timeRange === '6m' ? t('financialChartsDashboard.summaryCardsCashAllocationExpense') : t('financialChartsDashboard.summaryCardsCashAllocationExpense2')}</p>
        {period && <a className="inline-flex min-h-11 items-center underline" href={`?${reportParams}#reports`}>{t('financialChartsDashboard.openPLSelectedPeriod')}</a>}
        {selectedPeriod && <button type="button" className="min-h-11 px-3 border rounded ml-2" onClick={() => choosePeriod(undefined)}>{t('financialChartsDashboard.resetReportPeriod')}</button>}
      </div>
      {/* D-55: the runway card's two figures, month by month */}
      <CashRunwayChart totalCashCents={data.totalCashCents} avgBurnCents={data.avgBurnCents} startMonth={today.slice(0, 7)} currency={currency} />
      <FinancialChartPanels key={timeRange} data={data} currency={currency} selectionRange={selectionRange} onRangeChange={onRangeChange} onRangeReset={() => choosePeriod(undefined)} emptyPeriod={!!selectedPeriod && !chosen.length} />
      {period && <React.Suspense fallback={<p role="status">{t('financialChartsDashboard.loadingAccountBalanceChart')}</p>}><AccountBalanceChart endDate={period.endDate} currency={currency} /></React.Suspense>}
      <ChartExploration months={chosen.map(row => row.month)} currency={currency} />
    </div>
  );
}
