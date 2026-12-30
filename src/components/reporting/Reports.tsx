import { useServerEntryYears } from '../../hooks/useServerEntryYears';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { screenLazy as lazy } from '../../lib/screenLazy';
import ReportSkeleton from './ReportSkeleton';
import { usePerformanceTrace } from '../../hooks/usePerformanceTrace';
import { Transaction } from '../../types';
import { 
  Download,
  Link2,
  Printer
} from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import { cn, formatCurrency, workspaceYearMonth } from '../../lib/utils';
const ReportPackDialog = lazy(() => import('./reportPack/ReportPackDialog'));
const RegisteredReportExplorer = lazy(() => import('./RegisteredReportExplorer'));
const DrillDownModal = lazy(() => import('../layout/DrillDownModal'));
type ExplainRequest = import('../layout/DrillDownModal').ExplainRequest;

import { REPORT_TABS_REGISTRY, REPORT_COMPONENTS } from '../../config/registry';
import { useUIStore } from '../../stores/useUIStore';
import { getCachedReport, setCachedReport } from '../../lib/reportCache';
import { ViewErrorBoundary } from '../common/ViewErrorBoundary';
import ReportTotalExplainer from './ReportTotalExplainer';
import ReportPicker from './ReportPicker';
import PrintLayoutControl from './PrintLayoutControl';
import ReportPeriodHeading from './ReportPeriodHeading';
import { ReadingCurrencyNote, ReadingCurrencyPicker } from './ReadingCurrencyBar';
import { useReadingCurrency } from '../../hooks/useReadingCurrency';
import { ReportMoneyContext } from '../../hooks/useReportMoney';
import { countPrintedColumns } from '../../lib/printLayout';



import { useLedgerStore } from '../../stores/useLedgerStore';
import { useCommandDispatcher } from '../../hooks/useSystemContext';
import { useAuthStore } from '../../stores/useAuthStore';
import { getComparePeriod, getReportPeriod } from '../../lib/fiscalCalendar';
import type { CompareMode } from '../../lib/fiscalCalendar';
import { reportStateFromParams, reportStateToParams } from '../../lib/reportPermalink';
import type { ReportUrlState } from '../../lib/reportPermalink';
import { copyReportLink } from '../../lib/reportViews';
import { RULE_TRAIL_REPORT } from '../../lib/rules/ruleTrailFocus';
import ReportViewsControls from './ReportViewsControls';
import EmailMeMondays from './EmailMeMondays';
import { isTransactionInDateRange } from '../../lib/txFilters';
import { entriesForAccounts } from '../../lib/statementDrill';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import ReportNote from './ReportNote';
import { useReportText } from './useReportText';
import TaxCapabilityNotice from './TaxCapabilityNotice';
import { TAX_CAPABILITY_TABLE } from '../../lib/tax/capability';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import ConsolidatedReportView from '../../areas/reporting/ui/ConsolidatedReportView';
import type { ConsolidatedKind } from '../../areas/reporting/domain/consolidation';

/** R-4: these reports move their own dates, so each shows its note for the dates on screen. */
const OWN_PERIOD_REPORTS = new Set(['pnl', 'balance-sheet', 'my-pages']);

/** F-18: the four reports that offer the consolidated company view. */
const CONSOLIDATED_KIND_BY_TAB: Record<string, ConsolidatedKind> = {
  pnl: 'profit-and-loss',
  'balance-sheet': 'balance-sheet',
  'cash-flow': 'cash-flow',
  'trial-balance': 'trial-balance',
};
type CompanyScopeMode = { mode: 'all' | 'consolidated' | 'company'; companyId?: string; consolidatedIds?: string[] };
const COMPANY_SCOPE_KEY = (workspaceId: string) => `lf.reports.companyScope.v1.${workspaceId}`;

/**
 * C-55: these report screens print their own capability notice from inside TaxReportFrame, so the
 * shell must not add a second badge above them. Every other screen in TAX_CAPABILITY_TABLE gets
 * its badge from this shell (guarded by c55-tax-capability-coverage.test.ts).
 */
const FRAME_CAPABILITY_SCREENS: ReadonlySet<string> = new Set([
  'tax-returns-by-registration',
  'sales-tax-by-place',
  'rule-outcomes',
  'il-allocation-numbers',
]);

/** The report settings in the address bar when the page opened (a shared link), if any. */
function linkedReportParams(): URLSearchParams {
  return new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
}

const monthNames = () => [reportingWords.t('reports.january'), reportingWords.t('reports.february'), reportingWords.t('reports.march'), reportingWords.t('reports.april'), reportingWords.t('reports.may'), reportingWords.t('reports.june'), reportingWords.t('reports.july'), reportingWords.t('reports.august'), reportingWords.t('reports.september'), reportingWords.t('reports.october'), reportingWords.t('reports.november'), reportingWords.t('reports.december')];
const quarterNames = ["Q1", "Q2", "Q3", "Q4"];

const Reports = React.memo(() => {
  const words = useArea(reportingWords);
  const reportText = useReportText();
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const projects = useLedgerStore(s => s.projects);
  const budgets = useLedgerStore(s => s.budgets);
  useLedgerCollections('budgets');
  const { handleAction: onAction } = useCommandDispatcher();
  usePerformanceTrace("Reports");
  const activeTab = useUIStore(state => state.activeReportTab || 'pnl');
  const setActiveTab = useUIStore(state => state.setActiveReportTab);
  const reportPeriodRequest = useUIStore(state => state.reportPeriodRequest);
  const clearReportPeriodRequest = useUIStore(state => state.clearReportPeriodRequest);
  const fiscalYearStartMonth = useAuthStore(s => s.getCurrentWorkspace()?.fiscalYearStartMonth) || 1;
  const workspaceName = useAuthStore(s => s.getCurrentWorkspace()?.name || '');
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId || '');
  const workspaceDimensions = useAuthStore(s => s.getCurrentWorkspace()?.dimensions);
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const worldAxisId = useMemo(() => ((workspaceDimensions || []) as Array<{ id?: string; isWorld?: boolean }>).find(d => d.isWorld)?.id || 'world', [workspaceDimensions]);
  const worldCompanies = useMemo(
    () => (dimensionNodes || []).filter(node => node.dimensionId === worldAxisId && node.status !== 'archived').map(node => ({ id: node.id, name: node.description || node.id })),
    [dimensionNodes, worldAxisId],
  );
  const [companyScope, setCompanyScope] = useState<CompanyScopeMode>({ mode: 'all' });
  useEffect(() => {
    if (!currentWorkspaceId || typeof window === 'undefined') return;
    try {
      const parsed = JSON.parse(window.localStorage.getItem(COMPANY_SCOPE_KEY(currentWorkspaceId)) || 'null') as CompanyScopeMode | null;
      setCompanyScope(parsed && (parsed.mode === 'all' || parsed.mode === 'consolidated' || parsed.mode === 'company') ? parsed : { mode: 'all' });
    } catch {
      setCompanyScope({ mode: 'all' });
    }
  }, [currentWorkspaceId]);
  const saveCompanyScope = (next: CompanyScopeMode) => {
    setCompanyScope(next);
    if (currentWorkspaceId && typeof window !== 'undefined') {
      try { window.localStorage.setItem(COMPANY_SCOPE_KEY(currentWorkspaceId), JSON.stringify(next)); } catch { /* storage is optional */ }
    }
  };
  // C-55/C-60: the capability badge also warns when tax-profile facts back the figures on screen.
  const taxProfiles = useAuthStore(s => s.getCurrentWorkspace()?.taxProfiles);
  /** An applied saved view becomes the new explicit link state, so auto-defaults cannot replace it. */
  const [linked, setLinked] = useState<ReportUrlState>(() => {
    return reportStateFromParams(linkedReportParams(), {
      report: activeTab, year: 0, timeframe: 'month', quarter: -1, month: -1, compare: 'none',
    });
  });
  const [timeframe, setTimeframe] = useState<'month' | 'quarter' | 'year'>(linked.timeframe);
  const [customPeriod, setCustomPeriod] = useState(() => linked.startDate && linked.endDate ? { startDate: linked.startDate, endDate: linked.endDate } : undefined);
  const [compareMode, setCompareMode] = useState<CompareMode>(linked.compare);
  const [packPeriod, setPackPeriod] = useState<{ startDate: string; endDate: string }>();
  const [showCanonicalReports, setShowCanonicalReports] = useState(false);
  /**
   * A-218: the columns the report on screen actually has, measured when Print is pressed, so a wide
   * table (balance sheet with comparison, trial balance with many accounts) turns the sheet instead
   * of printing its last columns off the paper.
   */
  const [printColumns, setPrintColumns] = useState(0);
  const printReport = React.useCallback(() => {
    const root = typeof document === 'undefined' ? null : document.querySelector('[data-print-root]');
    setPrintColumns(countPrintedColumns(root));
    // let the paper rule (portrait → landscape) reach the DOM before the print dialog opens
    requestAnimationFrame(() => window.print());
  }, []);
  const [drillDownAccount, setDrillDownAccount] = useState<string | null>(null);
  // N-12: a report that knows the figure's filter gets it explained from the server
  const [drillDownExplain, setDrillDownExplain] = useState<ExplainRequest | undefined>(undefined);
  const [linkNotice, setLinkNotice] = useState('');
  const { years: serverYears, failed: serverYearsFailed } = useServerEntryYears();
  const availableYears = useMemo(() => {
    if ((!transactions || transactions.length === 0) && serverYears.length === 0) return [...new Set([workspaceYearMonth().year, ...(linked.year ? [linked.year] : [])])].sort((a, b) => b - a);
    const yearsSet = new Set<number>(linked.year ? [linked.year] : []);
    const list = transactions || [];
    for (let i = 0; i < list.length; i++) {
      const d = list[i].date;
      if (d && d.length >= 4) {
        yearsSet.add(Number.parseInt(d.slice(0, 4), 10));
      }
    }
    // L-123 step 5c: with capped entries the server names the years before the oldest loaded day too
    serverYears.forEach(y => yearsSet.add(y));
    return Array.from(yearsSet).sort((a, b) => b - a);
  }, [transactions, linked.year, serverYears]);

  const [selectedYear, setSelectedYear] = useState<number>(() => {
    if (linked.year) return linked.year;
    if (!transactions || transactions.length === 0) return workspaceYearMonth().year;
    let maxYear = 0;
    for (let i = 0; i < transactions.length; i++) {
      const d = transactions[i].date;
      if (d && d.length >= 4) {
        const y = Number.parseInt(d.slice(0, 4), 10);
        if (y > maxYear) maxYear = y;
      }
    }
    return maxYear || workspaceYearMonth().year;
  });



  useMemo(() => {
    if (!transactions || transactions.length === 0) return [workspaceYearMonth().month];
    const monthsSet = new Set<number>();
    for (let i = 0; i < transactions.length; i++) {
      const t = transactions[i];
      if (t.date && t.date.length >= 10 && Number.parseInt(t.date.slice(0, 4), 10) === selectedYear) {
        monthsSet.add(Number.parseInt(t.date.slice(5, 7), 10) - 1);
      }
    }
    if (monthsSet.size === 0) return [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    return Array.from(monthsSet).sort((a, b) => a - b);
  }, [transactions, selectedYear]);

  const [selectedMonth, setSelectedMonth] = useState<number>(() => {
    if (linked.month >= 0) return linked.month;
    if (!transactions || transactions.length === 0) return workspaceYearMonth().month;
    let maxMonth = -1;
    for (let i = 0; i < transactions.length; i++) {
      const t = transactions[i];
      if (t.date && t.date.length >= 7 && Number.parseInt(t.date.slice(0, 4), 10) === selectedYear) {
        const m = Number.parseInt(t.date.slice(5, 7), 10) - 1;
        if (m > maxMonth) maxMonth = m;
      }
    }
    return maxMonth === -1 ? workspaceYearMonth().month : maxMonth;
  });

  const [selectedQuarter, setSelectedQuarter] = useState<number>(() => (linked.quarter >= 0 ? linked.quarter : 0));
  /** C-85/C-96: one state object backs the named views and the exact share link. */
  const reportState = useMemo<ReportUrlState>(() => ({
    report: activeTab,
    year: selectedYear,
    timeframe,
    quarter: selectedQuarter,
    month: selectedMonth,
    compare: compareMode,
    ...(customPeriod || {}),
  }), [activeTab, selectedYear, timeframe, selectedQuarter, selectedMonth, compareMode, customPeriod]);

  // A search figure question hands over the report and its dates. The report itself fetches the figure.
  useEffect(() => {
    if (!reportPeriodRequest || reportPeriodRequest.sub !== activeTab) return;
    setCustomPeriod({ startDate: reportPeriodRequest.startDate, endDate: reportPeriodRequest.endDate });
    clearReportPeriodRequest();
  }, [reportPeriodRequest, activeTab, clearReportPeriodRequest]);

  // The dates every report uses (fiscal-year aware) and the comparison period
  const period = useMemo(
    () => customPeriod || getReportPeriod(timeframe, selectedYear, selectedQuarter, selectedMonth, fiscalYearStartMonth),
    [customPeriod, timeframe, selectedYear, selectedQuarter, selectedMonth, fiscalYearStartMonth]
  );
  const comparePeriod = useMemo(() => getComparePeriod(period.startDate, period.endDate, compareMode), [period, compareMode]);

  // Open the report named in a shared link, then keep the address bar in step with the settings
  const linkOpened = useRef(false);
  useEffect(() => {
    if (linkOpened.current) return;
    linkOpened.current = true;
    // A figure question just opened this report; an older shared-link ?report= must not replace it.
    if (reportPeriodRequest && reportPeriodRequest.sub === activeTab) return;
    if (linked.report !== activeTab && REPORT_TABS_REGISTRY.some(t => t.id === linked.report)) setActiveTab(linked.report);
  }, [linked.report, activeTab, setActiveTab, reportPeriodRequest]);
  useEffect(() => {
    const syncFromUrl = () => {
      const next = reportStateFromParams(linkedReportParams(), {
        report: useUIStore.getState().activeReportTab || 'pnl',
        year: 0,
        timeframe: 'month',
        quarter: -1,
        month: -1,
        compare: 'none',
      });
      setLinked(next);
      if (REPORT_TABS_REGISTRY.some(t => t.id === next.report)) setActiveTab(next.report);
      if (next.year > 0) setSelectedYear(next.year);
      setTimeframe(next.timeframe);
      if (next.quarter >= 0) setSelectedQuarter(next.quarter);
      if (next.month >= 0) setSelectedMonth(next.month);
      setCompareMode(next.compare);
      setCustomPeriod(next.startDate && next.endDate ? { startDate: next.startDate, endDate: next.endDate } : undefined);
    };
    window.addEventListener('ledgerflow:report-link', syncFromUrl);
    window.addEventListener('popstate', syncFromUrl);
    return () => {
      window.removeEventListener('ledgerflow:report-link', syncFromUrl);
      window.removeEventListener('popstate', syncFromUrl);
    };
  }, [setActiveTab]);
  const previousTab = useRef(activeTab);
  useEffect(() => {
    const url = new URL(window.location.href);
    const params = reportStateToParams({ report: activeTab, year: selectedYear, timeframe, quarter: selectedQuarter, month: selectedMonth, compare: compareMode, ...customPeriod }, url.searchParams);
    // A document chosen in the rule outcome viewer does not follow the reader to another report. It is dropped when the
    // reader leaves that report, or when the link was for another report. It is kept while a link to the viewer is
    // still opening: the first render has the default report, and the switch to the linked one comes after it.
    const leftTrail = previousTab.current === RULE_TRAIL_REPORT && activeTab !== RULE_TRAIL_REPORT;
    previousTab.current = activeTab;
    if (leftTrail || (activeTab !== RULE_TRAIL_REPORT && linked.report !== RULE_TRAIL_REPORT)) params.delete('focus');
    const next = `${url.pathname}?${params.toString()}${url.hash}`;
    if (next !== `${url.pathname}${url.search}${url.hash}`) window.history.replaceState(window.history.state, '', next);
  }, [activeTab, selectedYear, timeframe, selectedQuarter, selectedMonth, compareMode, customPeriod, linked.report]);

  // Keep state synchronized when transactions stream in from Firestore
  useEffect(() => {
    if (transactions && transactions.length > 0) {
      let maxYear = 0;
      const yearsSet = new Set<number>();
      for (let i = 0; i < transactions.length; i++) {
        const d = transactions[i].date;
        if (d && d.length >= 4) {
          const y = Number.parseInt(d.slice(0, 4), 10);
          yearsSet.add(y);
          if (y > maxYear) maxYear = y;
        }
      }
      // a year only the server names (before the oldest loaded day) stays chosen (Codex on #516)
      serverYears.forEach(y => yearsSet.add(y));
      if (maxYear > 0 && !yearsSet.has(selectedYear) && !linked.year) {
        setSelectedYear(maxYear);
      }
    }
  }, [transactions, selectedYear, linked.year, serverYears]);

  useEffect(() => {
    if (transactions && transactions.length > 0) {
      let maxMonth = -1;
      const monthsSet = new Set<number>();
      for (let i = 0; i < transactions.length; i++) {
        const t = transactions[i];
        if (t.date && t.date.length >= 7 && Number.parseInt(t.date.slice(0, 4), 10) === selectedYear) {
          const m = Number.parseInt(t.date.slice(5, 7), 10) - 1;
          monthsSet.add(m);
          if (m > maxMonth) maxMonth = m;
        }
      }
      if (maxMonth !== -1 && !monthsSet.has(selectedMonth) && linked.month < 0) {
        setSelectedMonth(maxMonth);
      }
    }
  }, [transactions, selectedYear, selectedMonth, linked.month]);

  const reading = useReadingCurrency(activeTab, period.endDate);

  const filteredReportTransactions = useMemo(() => {
    if (!transactions) return [];
    const cacheKey = `report_tx_${period.startDate}_${period.endDate}_${transactions.length}`;
    const cached = getCachedReport<Transaction[]>(cacheKey);
    if (cached) return cached;
    const filtered = transactions.filter(t => isTransactionInDateRange(t, period.startDate, period.endDate));
    setCachedReport(cacheKey, filtered);
    return filtered;
  }, [transactions, period]);

  const periodLabel = useMemo(() => {
    // A-220: the dates themselves come from ReportPeriodHeading below, in the reader's own date
    // style, so this line does not repeat them in the storage format.
    if (customPeriod) return words('reports.customRange');
    const fy = fiscalYearStartMonth === 1 ? String(selectedYear) : `FY${selectedYear}`;
    if (timeframe === 'month') return `${monthNames()[selectedMonth]} ${period.startDate.slice(0, 4)}`;
    if (timeframe === 'quarter') return `${quarterNames[selectedQuarter]} ${fy}`;
    return fiscalYearStartMonth === 1 ? `FY ${selectedYear}` : fy;
  }, [customPeriod, timeframe, selectedMonth, selectedYear, selectedQuarter, fiscalYearStartMonth, period.startDate, words]);

  /**
   * The fallback list when the server cannot explain a figure. A statement total is made of several
   * accounts and is named after none of them ("Total debits"), so the list is built from the figure's
   * own accounts and period — never from the label on the button, which matches no account.
   */
  const drillDownTransactions = useMemo(() => {
    if (!drillDownAccount || !transactions) return [];
    if (drillDownExplain?.accountIds?.length) {
      return entriesForAccounts(transactions, drillDownExplain.accountIds, drillDownExplain.startDate, drillDownExplain.endDate);
    }
    return entriesForAccounts(transactions, (accounts || []).filter(a => a.name === drillDownAccount).map(a => a.id));
  }, [transactions, accounts, drillDownAccount, drillDownExplain]);

  const accountTypeMap = useMemo(() => {
    const map = new Map<string, string>();
    accounts.forEach(a => {
      if (a.name) map.set(a.name.toLowerCase(), a.type);
      map.set(a.id, a.type);
    });
    return map;
  }, [accounts]);

  return (
    <div className="sentence-case-controls w-full max-w-[1400px] mx-auto px-4 sm:px-6 py-6 space-y-6" data-print-root>
      {/* Printed / PDF heading: the report and its period */}
      <div className={cn('hidden', activeTab !== 'my-pages' && 'print:block')}>
        <h1 className="text-xl font-bold">{(REPORT_TABS_REGISTRY.find(t => t.id === activeTab)?.label as Record<string, string> | undefined)?.[useUIStore.getState().language] || reportText('r.report', 'Report')}</h1>
        {workspaceName && <p className="text-sm font-semibold"><bdi>{workspaceName}</bdi></p>}
        <p className="text-sm">{customPeriod ? reportText('r.custom-range', 'Custom range') : periodLabel}</p>
        {/* A-220: the printed period in the reader's own date format, with the comparison when there is one */}
        <ReportPeriodHeading
          className="text-sm"
          startDate={period.startDate}
          endDate={period.endDate}
          compareStartDate={comparePeriod?.startDate}
          compareEndDate={comparePeriod?.endDate}
        />
      </div>
      {/* R-4: the note for this report and period, on screen and in the print / PDF */}
      {!OWN_PERIOD_REPORTS.has(activeTab) && <ReportNote key={`${activeTab}|${period.startDate}|${period.endDate}`} report={activeTab} startDate={period.startDate} endDate={period.endDate} />}
      <section data-print-hide data-testid="reports-heading" aria-label={reportText('r.reports-heading', 'Reports heading')} className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-[var(--text)]">{reportText('r.reports', 'Reports')}</h1>
          {/* A-220: the period in the workspace's own date style, on the line the page already had
              (a second line would grow the heading past the 120 px the UI guide allows) */}
          <p className={cn('text-sm text-[var(--muted)]', activeTab === 'my-pages' && 'hidden')}>
            {/* which company, where there is room; the period stays one text of its own */}
            {workspaceName && <span className="hidden sm:inline"><bdi>{workspaceName}</bdi>{' · '}</span>}
            <span>{periodLabel}{' · '}
            <ReportPeriodHeading
              as="span"
              className="tabular-nums"
              startDate={period.startDate}
              endDate={period.endDate}
              compareStartDate={comparePeriod?.startDate}
              compareEndDate={comparePeriod?.endDate}
            /></span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => onAction('export')} className="btn-tonal min-h-11 px-3 rounded-md text-sm font-normal">
            <Download size={16} aria-hidden="true" /> {reportText('r.export', 'Export')}
          </button>
          <button onClick={printReport} className="btn-tonal min-h-11 px-3 rounded-md text-sm font-normal">
            <Printer size={16} aria-hidden="true" /> {reportText('r.print-pdf', 'Print / PDF')}
          </button>
          <button type="button" onClick={() => {
            const writeText = (text: string) => {
              if (!navigator.clipboard?.writeText) return Promise.reject(new Error(words('reports.clipboardUnavailable')));
              return navigator.clipboard.writeText(text);
            };
            void copyReportLink(reportState, window.location.href, writeText).then(result => {
              setLinkNotice(result.ok
                ? words('reports.reportLinkCopiedPasteOpen')
                : words('reports.couldNotCopyAutomaticallyAddress'));
            });
          }} className="btn-tonal min-h-11 px-3 rounded-md text-sm font-normal">
            <Link2 size={16} aria-hidden="true" /> {reportText('r.copy-link', 'Copy link')}
          </button>
        </div>
        {linkNotice && <p role="status" className="w-full text-xs text-[var(--muted)]">{linkNotice}</p>}
      </section>
      {/* a person's own page has dates for each of its reports, so the ones of this bar would do nothing there */}
      <div data-print-hide role="region" aria-label={reportText('r.report-period', 'Report period')} className={cn('flex flex-wrap items-center gap-2 [&_button]:min-h-11 [&_select]:min-h-11 [&_button]:min-w-11', activeTab === 'my-pages' && 'hidden')}>
            {/* A-218: which paper this report prints on, beside the period controls so the page
                heading stays within the 120 px the UI guide allows on a phone */}
            <PrintLayoutControl columnCount={printColumns} />
            <button onClick={() => onAction('generate')} className="px-3.5 py-1.5 rounded-lg text-sm font-medium bg-[var(--surface)] text-[var(--text)] border border-[var(--line)] hover:border-[var(--brass)] transition-all shadow-xs cursor-pointer">
              {reportText('r.generate', 'Generate')}
            </button>
            
            <div className="flex items-center gap-1 bg-[var(--panel)] border border-[var(--line)] p-0.5 rounded-lg">
              {(['month', 'quarter', 'year'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={!customPeriod && timeframe === t}
                  onClick={() => { setCustomPeriod(undefined); setTimeframe(t); }}
                  className={cn(
                    "option-state btn-quiet min-h-11 px-3 py-1 rounded-md border-0 text-sm font-medium transition-all cursor-pointer",
                    !customPeriod && timeframe === t
                      ? "shadow-xs font-bold"
                      : "text-[var(--muted)] hover:text-[var(--text)]"
                  )}
                >
                  {t === 'month' ? reportText('r.month', 'Month') : t === 'quarter' ? reportText('r.quarter', 'Quarter') : reportText('r.year', 'Year')}
                </button>
              ))}
            </div>

            <div className="h-4 w-px bg-[var(--line)]" />

            {/* Dynamic Year Selector */}
            <select
              value={selectedYear}
              onChange={(e) => { setCustomPeriod(undefined); setSelectedYear(Number(e.target.value)); }}
              aria-label={reportText('r.select-year', 'Select Year')}
              className="input-field px-2.5 py-1 bg-[var(--surface)] border border-[var(--line)] rounded-lg text-xs font-bold text-[var(--text)] hover:border-[var(--brass-line)] focus:outline-none focus:ring-1 focus:ring-[var(--focus)] cursor-pointer"
            >
              {availableYears.map(year => (
                <option key={year} value={year}>{year}</option>
              ))}
            </select>
            {serverYearsFailed && <span role="status" data-testid="report-years-incomplete" className="text-xs text-[var(--muted)]">{reportText('r.older-years-may-be-missing-the-server-could-not', 'Older years may be missing: the server could not be asked.')}</span>}

            {/* Dynamic Month/Quarter Selector */}
            {timeframe === 'month' && (
              <select
                value={selectedMonth}
                onChange={(e) => { setCustomPeriod(undefined); setSelectedMonth(Number(e.target.value)); }}
                aria-label={reportText('r.select-month', 'Select Month')}
                className="input-field px-2.5 py-1 bg-[var(--surface)] border border-[var(--line)] rounded-lg text-xs font-bold text-[var(--text)] hover:border-[var(--brass-line)] focus:outline-none focus:ring-1 focus:ring-[var(--focus)] cursor-pointer animate-fade-in"
              >
                {monthNames().map((name, idx) => (
                  <option key={name} value={idx}>{name}</option>
                ))}
              </select>
            )}

            {timeframe === 'quarter' && (
              <select
                value={selectedQuarter}
                onChange={(e) => { setCustomPeriod(undefined); setSelectedQuarter(Number(e.target.value)); }}
                aria-label={reportText('r.select-quarter', 'Select Quarter')}
                className="input-field px-2.5 py-1 bg-[var(--surface)] border border-[var(--line)] rounded-lg text-xs font-bold text-[var(--text)] hover:border-[var(--brass-line)] focus:outline-none focus:ring-1 focus:ring-[var(--focus)] cursor-pointer animate-fade-in"
              >
                {quarterNames.map((name, idx) => (
                  <option key={name} value={idx}>{name}</option>
                ))}
              </select>
            )}

            <select
              value={compareMode}
              onChange={(e) => setCompareMode(e.target.value as CompareMode)}
              aria-label={reportText('r.compare-to', 'Compare to')}
              className="input-field px-2.5 py-1 bg-[var(--surface)] border border-[var(--line)] rounded-lg text-xs font-bold text-[var(--text)] hover:border-[var(--brass-line)] focus:outline-none focus:ring-1 focus:ring-[var(--focus)] cursor-pointer"
            >
              <option value="none">{reportText('r.no-comparison', 'No comparison')}</option>
              <option value="previous">{reportText('r.vs-previous-period', 'vs previous period')}</option>
              <option value="lastYear">{reportText('r.vs-same-period-last-year', 'vs same period last year')}</option>
            </select>
            <ReadingCurrencyPicker reading={reading} />

            {CONSOLIDATED_KIND_BY_TAB[activeTab] && (
              <div className="flex flex-wrap items-center gap-2" data-testid="company-scope-selector">
                <select
                  aria-label={reportText('r.company-view', 'Company view')}
                  value={companyScope.mode === 'company' ? `company:${companyScope.companyId || ''}` : companyScope.mode}
                  onChange={e => {
                    const value = e.target.value;
                    if (value === 'all') saveCompanyScope({ mode: 'all' });
                    else if (value === 'consolidated') saveCompanyScope({ mode: 'consolidated', consolidatedIds: companyScope.consolidatedIds?.length ? companyScope.consolidatedIds : worldCompanies.map(c => c.id) });
                    else if (value.startsWith('company:')) saveCompanyScope({ mode: 'company', companyId: value.slice('company:'.length) });
                  }}
                  className="input-field px-2.5 py-1 bg-[var(--surface)] border border-[var(--line)] rounded-lg text-xs font-bold text-[var(--text)]"
                >
                  <option value="all">{reportText('r.all-companies', 'All companies')}</option>
                  <option value="consolidated">{reportText('r.consolidated', 'Consolidated')}</option>
                  {worldCompanies.map(company => <option key={company.id} value={`company:${company.id}`}>{company.name}</option>)}
                </select>
                {companyScope.mode === 'consolidated' && worldCompanies.length > 0 && (
                  <span className="flex flex-wrap items-center gap-2 text-xs">
                    {worldCompanies.map(company => {
                      const selected = !companyScope.consolidatedIds || companyScope.consolidatedIds.includes(company.id);
                      return (
                        <label key={company.id} className="inline-flex items-center gap-1">
                          <input type="checkbox" checked={selected} onChange={e => {
                            const current = companyScope.consolidatedIds?.length ? companyScope.consolidatedIds : worldCompanies.map(c => c.id);
                            const next = e.target.checked ? [...new Set([...current, company.id])] : current.filter(id => id !== company.id);
                            saveCompanyScope({ mode: 'consolidated', consolidatedIds: next });
                          }} />
                          {company.name}
                        </label>
                      );
                    })}
                  </span>
                )}
              </div>
            )}

            <div className="h-4 w-px bg-[var(--line)]" />
            
            <button className="min-h-11 px-3 border border-[var(--line)] rounded-md text-xs" onClick={() => setPackPeriod({ startDate: period.startDate, endDate: period.endDate })}>{reportText('r.report-pack', 'Report pack')}</button>
            <button
              type="button"
              className="min-h-11 px-3 border border-[var(--line)] rounded-md text-xs"
              onClick={() => setShowCanonicalReports(prev => !prev)}
            >
              {reportText('r.canonical-reports', 'Server Excel (.xlsx)')}
            </button>
            <EmailMeMondays reportTab={activeTab} />
            <ReportViewsControls state={reportState} onUse={next => {
              setLinked(next);
              setActiveTab(next.report);
              setSelectedYear(next.year);
              setTimeframe(next.timeframe);
              setSelectedQuarter(next.quarter);
              setSelectedMonth(next.month);
              setCompareMode(next.compare);
              setCustomPeriod(next.startDate && next.endDate ? { startDate: next.startDate, endDate: next.endDate } : undefined);
            }} />
      </div>

      {packPeriod && <React.Suspense fallback={<p role="status">{reportText('r.loading-report-pack', 'Loading report pack…')}</p>}><ReportPackDialog {...packPeriod} onClose={() => setPackPeriod(undefined)} /></React.Suspense>}
      {showCanonicalReports && (
        <React.Suspense fallback={<p role="status">{reportText('r.loading-report', 'Loading report…')}</p>}>
          <RegisteredReportExplorer
            activeTab={activeTab}
            startDate={period.startDate}
            endDate={period.endDate}
            onClose={() => setShowCanonicalReports(false)}
          />
        </React.Suspense>
      )}

      <nav role="navigation" data-print-hide data-testid="report-tabs" aria-label={reportText('r.report-pages', 'Report pages')}>
        <ReportPicker activeTab={activeTab} onSelect={setActiveTab} />
      </nav>

      {/* Content */}
      <ReadingCurrencyNote reading={reading} />
      <div className="min-h-[600px]">
        <ReportMoneyContext.Provider value={reading.money}>
        <React.Suspense fallback={<ReportSkeleton rows={9} columns={4} label={reportText('r.loading-report', 'Loading report…')} className="p-2 min-h-[600px]" />}>
          <AnimatePresence mode="wait">
            {REPORT_TABS_REGISTRY.map(tab => {
              if (tab.id !== activeTab) return null;
              const Component = REPORT_COMPONENTS[tab.componentName];
              const consolidatedKind = CONSOLIDATED_KIND_BY_TAB[tab.id];
              const useConsolidated = Boolean(consolidatedKind) && (companyScope.mode === 'consolidated' || (companyScope.mode === 'company' && companyScope.companyId));
              
              // We pass all possible props to the dynamic component. 
              // React ignores extra props, and components grab what they need.
              const standardProps = {
                // Embedded reports keep the page's single h1; standalone registry views still own their h1.
                embedded: true,
                transactions: filteredReportTransactions,
                allTransactions: transactions,
                accounts,
                projects,
                budgets,
                selectedYear,
                periodLabel,
                startDate: period.startDate,
                endDate: period.endDate,
                asOfDate: period.endDate,
                compareStartDate: comparePeriod?.startDate,
                compareEndDate: comparePeriod?.endDate,
                formatCurrency: reading.money.format,
                accountTypeMap,
                onDrillDown: (nameOrId: string, figure?: { asOfDate?: string; expectedCents?: number; sign?: 1 | -1; accountIds?: string[]; label?: string }) => {
                  // the trial balance sends the account id and its figure; other reports send the account name
                  const byId = figure && !figure.accountIds ? accounts.find(a => a.id === nameOrId) : undefined;
                  setDrillDownAccount(byId ? byId.name : (figure?.label || nameOrId));
                  // C-95: a statement total sends every account it adds up, so the server explains the same figure
                  const ids = figure?.accountIds?.length ? figure.accountIds : byId ? [byId.id] : undefined;
                  setDrillDownExplain(ids && figure ? {
                    accountIds: ids,
                    ...(figure.asOfDate ? { endDate: figure.asOfDate } : {}),
                    ...(figure.expectedCents === undefined ? {} : { expectedCents: figure.expectedCents }),
                    sign: figure.sign || 1,
                    ...(figure.label ? { label: figure.label } : {}),
                  } : undefined);
                }
              };

              const reportTitle = typeof tab.label === 'string' ? tab.label : (tab.label?.en || tab.id);

              return (
                <ViewErrorBoundary key={tab.id} viewName={reportTitle}>
                  <div data-report-view={tab.id} className="min-w-0">
                    {TAX_CAPABILITY_TABLE[tab.id] && !FRAME_CAPABILITY_SCREENS.has(tab.id) && (
                      <TaxCapabilityNotice screenId={tab.id} profiles={taxProfiles} />
                    )}
                    {useConsolidated && consolidatedKind ? (
                      <ConsolidatedReportView
                        kind={consolidatedKind}
                        startDate={period.startDate}
                        endDate={period.endDate}
                        selectedCompanyIds={companyScope.mode === 'consolidated' ? (companyScope.consolidatedIds || 'all') : [companyScope.companyId || '']}
                      />
                    ) : <Component {...standardProps} />}
                  </div>
                </ViewErrorBoundary>
              );
            })}
          </AnimatePresence>
        </React.Suspense>
        </ReportMoneyContext.Provider>
      </div>

      {/* A-202: what the report's main totals mean, in the reader's language */}
      <ReportTotalExplainer reportId={activeTab} />

      {/* Footer Actions */}
      <div data-print-hide className="flex justify-center pt-12">
        <button 
          onClick={() => onAction('export')}
          className="flex items-center gap-3 px-10 py-5 bg-[var(--contrast-bg)] border-2 border-[var(--line)] rounded-full text-[var(--text)] font-medium uppercase tracking-wider text-xs hover:brightness-95 hover:text-[var(--contrast-fg)] transition-all group"
        >
          <Download size={16} className="group-hover:translate-y-0.5 transition-transform" />
          {reportText('r.workspace-exports', 'Workspace exports')}
        </button>
      </div>
      <React.Suspense fallback={null}>
        <DrillDownModal
          key={drillDownAccount || 'closed'}
          isOpen={!!drillDownAccount}
          onClose={() => { setDrillDownAccount(null); setDrillDownExplain(undefined); }}
          accountName={drillDownAccount || ''}
          explain={drillDownExplain}
          from={words('reports.reports')}
          transactions={drillDownTransactions}
          formatCurrency={formatCurrency}
        />
      </React.Suspense>
    </div>
  );
});

export default Reports;
