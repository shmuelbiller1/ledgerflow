import { useReportText } from '../reporting/useReportText';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import React, { useId, useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { getComparePeriod } from '../../lib/fiscalCalendar';
import { cn, getLocalDateISO, monthBoundsISO, formatDate } from '../../lib/utils';
import { useReportMoney } from '../../hooks/useReportMoney';
import { currentReportExportContext, exportToExcel } from '../../lib/excelExport';
import { computeCashFlow, isCashFlowCashAccount, scopeCashFlowToLabels } from '../../server/reports/computeReports';
import { LabelExpressionError, resolveLabelExpression, singleLabelExpression } from '../../lib/labelExpression';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { openingDebitCents } from '../../lib/accountUtils';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { Calendar, FileSpreadsheet, Waves, SplitSquareHorizontal } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useFinancialReporting, ServerCashFlowData } from '../../hooks/useFinancialReporting';
import MonthNavigator from '../ui/MonthNavigator';
import { ReportProvenanceNote } from '../reporting/ReportProvenanceNote';
import ReportEmptyState from '../reporting/ReportEmptyState';
import { STATEMENT_COLLECTIONS, useBrowserProvenance } from '../../hooks/useBrowserProvenance';
import { provenanceFromResponse } from '../../lib/reportProvenance';
import { useReportLabelFilter } from '../reporting/ReportLabelFilter';
import { statementsWords } from '../../locales/areas/statements';
import { useArea } from '../../locales/useArea';
import { serverAnswer } from '../../locales/serverAnswer';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { percentOf } from '../../lib/percentBar';

interface CashFlowViewProps {
  /** Period and comparison chosen on the Reports page; the view follows them when given. */
  startDate?: string;
  endDate?: string;
  compareStartDate?: string;
  compareEndDate?: string;
}

export default function CashFlowView({ startDate, endDate, compareStartDate, compareEndDate }: CashFlowViewProps = {}) {
  const words = useArea(statementsWords);
  const bookCurrency = useBookCurrency();
  const reportText = useReportText();
  const formId = useId();
  const transactions = useLedgerStore(s => s.transactions);
  const rawAccounts = useLedgerStore(s => s.accounts);
  const computedAccounts = useLedgerStore(s => s.computedAccounts);
  const baseCurrency = useLedgerStore(s => s.baseCurrency);
  // EU-E4: one label's cash movements only, built from the loaded entries. The filter is gated on
  // completeness everywhere (calculation, server-result selection, control): once entries are left
  // out of this browser it is off, so the screen never shows a scoped figure from a partial ledger
  // with no control left to clear it (Codex P2 on #1160).
  const capped = useLedgerStore(s => Boolean(s.truncatedCollections?.transactions));
  const { filter: labelFilter, control: labelControl, dimensions: labelDimensions, nodes } = useReportLabelFilter({ several: true });
  const effectiveFilter = capped ? null : labelFilter;
  const accounts = useMemo(() => {
    return computedAccounts && computedAccounts.length > 0 ? computedAccounts : rawAccounts;
  }, [computedAccounts, rawAccounts]);

  const [dateRange, setDateRange] = usePageSyncedState(
    JSON.stringify([startDate, endDate]),
    startDate && endDate ? { start: startDate, end: endDate } : undefined,
    () => ({
    start: monthBoundsISO(getLocalDateISO()).start,
    end: getLocalDateISO()
  }));
  const formatCurrency = useReportMoney({ asOf: dateRange.end });
  const [isComparative, setIsComparative] = usePageSyncedState(
    JSON.stringify([startDate, compareStartDate]), startDate ? Boolean(compareStartDate) : undefined, false);

  const { fetchCashFlow, loadingStates } = useFinancialReporting();
  const [serverData, setServerData] = useState<ServerCashFlowData | null>(null);
  const [serverPrevData, setServerPrevData] = useState<ServerCashFlowData | null>(null);
  const [isServerAuthoritative, setIsServerAuthoritative] = useState(false);
  const [serverFailed, setServerFailed] = useState(false);
  const browserFigures = useBrowserProvenance(STATEMENT_COLLECTIONS, serverFailed);
  const reportGen = useRef(0);

  // The page's comparison period, else the calendar period just before
  const getPrevPeriod = useCallback((start: string, end: string) => {
    if (compareStartDate && compareEndDate) return { start: compareStartDate, end: compareEndDate };
    const prev = getComparePeriod(start, end, 'previous');
    return { start: prev?.startDate || start, end: prev?.endDate || end };
  }, [compareStartDate, compareEndDate]);

  // RCC-1 / TB-9: the server's rule (computeReports.ts scopeCashFlowToLabels), so the screen, the routes and Flo agree.
  // The whole history is scoped so the label's opening cash can be shown; an unknown value is still said, not shown
  // as 0, and a mixed or cash-only entry no longer refuses the report (its cash is the unexplained line).
  // the books' currency, for the server's cash rule (foreign lines without stored home amounts round at its unit)
  const booksCurrency = useAuthStore(s => s.getCurrentWorkspace()?.currency);
  const labelScope = useMemo((): { transactions: typeof transactions; description?: string; refusal?: string } => {
    const expr = singleLabelExpression(effectiveFilter);
    if (!expr) return { transactions };
    try {
      const resolved = resolveLabelExpression(expr, { dimensions: labelDimensions, nodes, homeCurrency: booksCurrency });
      return { transactions: scopeCashFlowToLabels(accounts, transactions, resolved, booksCurrency), description: resolved.description };
    } catch (err) {
      if (err instanceof LabelExpressionError) return { transactions: [], refusal: serverAnswer(err.message) };
      throw err;
    }
  }, [transactions, effectiveFilter, labelDimensions, nodes, accounts, booksCurrency]);
  const scopedTransactions = labelScope.transactions;
  const labelRefusal = labelScope.refusal;

  const loadServerReport = useCallback(async () => {
    try {
      const gen = ++reportGen.current;
      const res = await fetchCashFlow(dateRange.start, dateRange.end);
      // BUG-02: a failed or late answer never leaves another period's figures on screen
      if (gen !== reportGen.current) return;
      setServerData(res || null);
      setIsServerAuthoritative(Boolean(res));
      setServerFailed(!res);
      if (isComparative) {
        const prev = getPrevPeriod(dateRange.start, dateRange.end);
        const prevRes = await fetchCashFlow(prev.start, prev.end);
        if (gen !== reportGen.current) return;
        setServerPrevData(prevRes || null);
      }
    } catch {
      setIsServerAuthoritative(false);
      setServerFailed(true);
    }
  }, [fetchCashFlow, dateRange.start, dateRange.end, isComparative, getPrevPeriod]);

  useEffect(() => {
    void Promise.resolve().then(loadServerReport);
  }, [loadServerReport]);

  const workspaces = useAuthStore(s => s.workspaces);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const currentWorkspace = workspaces.find(w => w.id === currentWorkspaceId);
  const businessType = currentWorkspace?.businessType || 'generic';

  const labels = useMemo(() => {
    if (businessType === 'personal') {
      return {
        title: reportText('r.statement-of-cash-flows-household', 'Statement of Cash Flows (Household)'),
        operating: words('cashFlowView.livingHouseholdCashFlow'),
        operatingSub: words('cashFlowView.dailyLivingInflowsStandardExpenses'),
        investing: words('cashFlowView.assetPortfolioSavingsFlows'),
        investingSub: words('cashFlowView.acquisitionSaleFinancialAssets'),
        financing: words('cashFlowView.debtCapitalTransfers'),
        financingSub: words('cashFlowView.lendingCreditCardRepaymentsMortgage'),
        netChange: words('cashFlowView.householdNetCashPositionShift'),
        netChangeSub: words('cashFlowView.liquidityDeltaSynthesisPosition'),
        netSectionLabel: (sec: string) => words('cashFlowView.netHouseholdCashFrom', { sec })
      };
    } else if (businessType === 'nonprofit') {
      return {
        title: reportText('r.statement-of-cash-flows-fund', 'Statement of Cash Flows (Fund)'),
        operating: words('cashFlowView.operatingPublicProgramCashFlow'),
        operatingSub: words('cashFlowView.charitableGrantReceiptsProgramSpending'),
        investing: words('cashFlowView.charitableCapitalProgramOutlays'),
        investingSub: words('cashFlowView.developmentProgramInfrastructure'),
        financing: words('cashFlowView.endowmentsBorrowing'),
        financingSub: words('cashFlowView.restrictedEndowmentFundsBorrowing'),
        netChange: words('cashFlowView.netShiftReserveLiquidity'),
        netChangeSub: words('cashFlowView.liquidityDeltaSynthesisPosition'),
        netSectionLabel: (sec: string) => words('cashFlowView.netFundFlowFrom', { sec })
      };
    } else {
      return {
        title: reportText('r.statement-of-cash-flows', 'Statement of Cash Flows'),
        operating: words('cashFlowView.operatingActivities'),
        operatingSub: words('cashFlowView.coreOperationalReceiptsVendorDisbursements'),
        investing: words('cashFlowView.investingActivities'),
        investingSub: words('cashFlowView.capitalExpenditureDirectAssetAsset'),
        financing: words('cashFlowView.financingActivities'),
        financingSub: words('cashFlowView.longTermLiabilitiesDebtServicing'),
        netChange: words('cashFlowView.netIncreaseDecreaseCash'),
        netChangeSub: words('cashFlowView.liquidityDeltaSynthesisPosition'),
        netSectionLabel: (sec: string) => words('cashFlowView.netCashFrom', { sec })
      };
    }
  }, [businessType, reportText, words]);

  const localCalculation = useMemo(() => {
    // the same statement the server builds (src/server/reports/computeReports.ts, tested).
    // Codex P2 on #1160: the books' currency is computeCashFlow's fifth argument — without it a
    // JPY/KWD line that carries no baseAmountCents would be converted into USD minor units.
    const homeCurrency = currentWorkspace?.currency;
    const cashAccounts = accounts.filter(isCashFlowCashAccount);
    const cashIds = new Set(cashAccounts.map(a => a.id));
    const openingFor = (start: string) => {
      const prior = scopedTransactions.filter(t => isPostable(t) && String(t.date || '').slice(0, 10) < start)
        .reduce((sum, t) => sum + (t.lines || []).reduce((s, l) => s + (cashIds.has(l.accountId) ? lineAmount(l, t, homeCurrency) : 0), 0), 0);
      // a label filter leaves out the accounts' own opening balances (they carry no label)
      return prior + (effectiveFilter ? 0 : cashAccounts.reduce((sum, a) => sum + openingDebitCents(a), 0));
    };
    const zero = { total: 0, inflow: 0, outflow: 0 };
    const calcPeriod = (start: string, end: string) => {
      const { operating, investing, financing, unexplained, netChange } = computeCashFlow(accounts, scopedTransactions, start, end, homeCurrency);
      const section = (s: typeof operating) => ({ total: s.total, inflow: s.inflow, outflow: s.outflow });
      const openingCashCents = openingFor(start);
      return {
        operating: section(operating), investing: section(investing), financing: section(financing),
        unexplained: section(unexplained), netChange, openingCashCents, closingCashCents: openingCashCents + netChange,
      };
    };

    const currentData = calcPeriod(dateRange.start, dateRange.end);
    let prevData = {
        operating: zero, investing: zero, financing: zero, unexplained: zero,
        netChange: 0, openingCashCents: 0, closingCashCents: 0,
    };

    if (isComparative) {
      const prev = getPrevPeriod(dateRange.start, dateRange.end);
      prevData = calcPeriod(prev.start, prev.end);
    }

    return { currentData, prevData };
  }, [scopedTransactions, accounts, dateRange, isComparative, getPrevPeriod, currentWorkspace?.currency, effectiveFilter]);

  const currentData = useMemo(() => {
    // EU-E4: the server's statement has no label in it — while a label is chosen, the scoped browser figures are the report
    if (isServerAuthoritative && !effectiveFilter && serverData) {
      return {
        operating: { total: serverData.operating.total, inflow: serverData.operating.inflow, outflow: serverData.operating.outflow },
        investing: { total: serverData.investing.total, inflow: serverData.investing.inflow, outflow: serverData.investing.outflow },
        financing: { total: serverData.financing.total, inflow: serverData.financing.inflow, outflow: serverData.financing.outflow },
        unexplained: serverData.unexplained ? { total: serverData.unexplained.total, inflow: serverData.unexplained.inflow, outflow: serverData.unexplained.outflow } : { total: 0, inflow: 0, outflow: 0 },
        netChange: serverData.netChange,
        openingCashCents: serverData.openingCashCents ?? localCalculation.currentData.openingCashCents,
        closingCashCents: serverData.closingCashCents ?? localCalculation.currentData.closingCashCents,
      };
    }
    return localCalculation.currentData;
  }, [isServerAuthoritative, effectiveFilter, serverData, localCalculation]);

  // AUD-10: the server's answer, or the figures worked out here (a label filter is always worked out here)
  const provenance = isServerAuthoritative && !effectiveFilter && serverData ? provenanceFromResponse(serverData)
    : serverFailed || browserFigures.completeness !== 'complete' ? browserFigures : null;
  // Only a whole-period answer can establish that the period has no cash movement; a label filter scopes the
  // browser's own complete ledger the same way
  const historyComplete = effectiveFilter ? !serverFailed && browserFigures.completeness === 'complete'
    : isServerAuthoritative && Boolean(serverData) && !serverFailed
    && provenance?.completeness === 'complete';
  const noCashMovement = !labelRefusal && !loadingStates.cf && [currentData.operating, currentData.investing, currentData.financing, currentData.unexplained]
    .every(section => section.inflow === 0 && section.outflow === 0 && section.total === 0);

  const prevData = useMemo(() => {
    if (isServerAuthoritative && !effectiveFilter && serverPrevData) {
      return {
        operating: { total: serverPrevData.operating.total, inflow: serverPrevData.operating.inflow, outflow: serverPrevData.operating.outflow },
        investing: { total: serverPrevData.investing.total, inflow: serverPrevData.investing.inflow, outflow: serverPrevData.investing.outflow },
        financing: { total: serverPrevData.financing.total, inflow: serverPrevData.financing.inflow, outflow: serverPrevData.financing.outflow },
        unexplained: serverPrevData.unexplained ? { total: serverPrevData.unexplained.total, inflow: serverPrevData.unexplained.inflow, outflow: serverPrevData.unexplained.outflow } : { total: 0, inflow: 0, outflow: 0 },
        netChange: serverPrevData.netChange,
        openingCashCents: serverPrevData.openingCashCents ?? localCalculation.prevData.openingCashCents,
        closingCashCents: serverPrevData.closingCashCents ?? localCalculation.prevData.closingCashCents,
      };
    }
    return localCalculation.prevData;
  }, [isServerAuthoritative, effectiveFilter, serverPrevData, localCalculation]);

  const exportCashFlow = async () => {
    const isComp = isComparative;
    const columns = [
      { header: words('cashFlowView.metric'), key: 'metric', width: 40 },
      { header: words('cashFlowView.amount', { currency: baseCurrency }), key: 'amount', width: 20 },
      { header: isComp ? words('cashFlowView.priorPeriod', { currency: baseCurrency }) : '', key: 'prior', width: 20 },
      { header: isComp ? words('balanceSheetView.variance2') : '', key: 'variance', width: 15 },
    ];

    if (labelRefusal) return;
    const context = {
      ...currentReportExportContext(labels.title, `${dateRange.start} to ${dateRange.end}`, 'Posted cash movements'),
      // RCC-1: a filtered file says its filter in the standard header block, like the P&L's (plExport.ts)
      ...(labelScope.description ? { filters: [`only the cash of entries where ${labelScope.description} (activity in the period)`] } : {}),
    };

    const major = (cents: number) => minorToMajor(cents, baseCurrency);
    const rows = [
      {
        metric: words('cashFlowView.openingCash').toUpperCase(),
        amount: major(currentData.openingCashCents),
        prior: isComp ? major(prevData.openingCashCents) : null
      },
      {
        metric: `CASH FLOWS FROM ${labels.operating.toUpperCase()}`,
        amount: major(currentData.operating.total),
        prior: isComp ? major(prevData.operating.total) : null
      },
      {
        metric: `CASH FLOWS FROM ${labels.investing.toUpperCase()}`,
        amount: major(currentData.investing.total),
        prior: isComp ? major(prevData.investing.total) : null
      },
      {
        metric: `CASH FLOWS FROM ${labels.financing.toUpperCase()}`,
        amount: major(currentData.financing.total),
        prior: isComp ? major(prevData.financing.total) : null
      },
      ...(currentData.unexplained.total !== 0 || currentData.unexplained.inflow !== 0 || currentData.unexplained.outflow !== 0
        ? [{
          metric: words('cashFlowView.unexplainedCash').toUpperCase(),
          amount: major(currentData.unexplained.total),
          prior: isComp ? major(prevData.unexplained.total) : null
        }] : []),
      [],
      {
        metric: labels.netChange.toUpperCase(),
        amount: major(currentData.netChange),
        prior: isComp ? major(prevData.netChange) : null
      },
      {
        metric: words('cashFlowView.closingCash').toUpperCase(),
        amount: major(currentData.closingCashCents),
        prior: isComp ? major(prevData.closingCashCents) : null
      }
    ];

    await exportToExcel(columns, rows, {
      sheetName: 'Cash Flows',
      fileName: `Cash_Flow_Statement_${dateRange.start}_${dateRange.end}.xlsx`,
      reportContext: context,
    });
  };

  return (
    <div className="space-y-6">
      {/* AUD-10: where these figures come from */}
      <ReportProvenanceNote id="cf-statement-provenance" provenance={provenance} onRefresh={() => loadServerReport()} busy={loadingStates.cf} />
      {noCashMovement && (historyComplete
        ? <ReportEmptyState title={reportText('r.no-cash-movement-in-this-period', 'No cash movement in this period')}
          description={`${reportText('r.choose-another-period-or-record-a-posted-receipt', 'Choose another period, or record a posted receipt or payment on a cash or bank account. This statement reads posted cash movements only.')}${effectiveFilter ? ` Only ${effectiveFilter.dimensionId} = ${effectiveFilter.value}.` : ''}`} />
        : <ReportEmptyState title={reportText('r.no-cash-movement-in-the-loaded-records', 'No cash movement in the loaded records')}
          description={reportText('r.the-complete-server-report-is-not-available-and-', 'The complete server report is not available and the browser ledger may be capped or partial. Load the full server report above before treating this period as empty; an older posted cash movement may not be loaded.')} />)}


      {/* Date Range & Controls */}
      <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between p-5 bg-[var(--surface)] border border-[var(--line)]/80 rounded-xl shadow-3xs relative overflow-hidden group gap-4">
        <div className="absolute technical-grid inset-0 opacity-[0.015] pointer-events-none" />
        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 relative z-10 w-full lg:w-auto">
          <MonthNavigator
            currentDate={dateRange.start}
            onMonthChange={({ start, end }) => setDateRange({ start, end })}
          />
          <div className="flex items-center gap-3 w-full">
            <div className="w-8 h-8 bg-[var(--ink)] border border-[var(--line)] rounded-lg flex items-center justify-center text-[var(--muted)] shrink-0">
               <Calendar aria-hidden="true" size={13} />
            </div>
            <div className="flex flex-col min-w-0">
              <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider mb-0.5">{reportText('r.period', 'Period')}</span>
              <div className="flex flex-wrap items-center gap-2">
                <input 
                  aria-label={reportText('r.reporting-period-start-date', 'Reporting period start date')}
                  type="date" 
                  value={dateRange.start}
                  onChange={(e) => setDateRange(prev => ({ ...prev, start: e.target.value }))}
                  className="input-field bg-[var(--surface)] bg-[var(--surface)] dark:bg-[var(--elevated)] border-none text-xs font-semibold px-2 py-1 rounded-md focus:ring-1 focus:ring-[var(--line)] outline-none text-[var(--text)]"
                />
                <span className="text-[var(--faint)] font-mono text-sm leading-none">/</span>
                <input 
                  aria-label={reportText('r.reporting-period-end-date', 'Reporting period end date')}
                  type="date" 
                  value={dateRange.end}
                  onChange={(e) => setDateRange(prev => ({ ...prev, end: e.target.value }))}
                  className="input-field bg-[var(--surface)] bg-[var(--surface)] dark:bg-[var(--elevated)] border-none text-xs font-semibold px-2 py-1 rounded-md focus:ring-1 focus:ring-[var(--line)] outline-none text-[var(--text)]"
                />
              </div>
            </div>
          </div>
          <div className="hidden sm:block w-px h-8 bg-[var(--elevated)]" />
          <label htmlFor={`${formId}-comparative`} aria-label={reportText('r.comparative-mode-sp', 'Comparative Mode')} className="flex items-center gap-2 cursor-pointer group/toggle">
            <input 
               id={`${formId}-comparative`}
               type="checkbox" 
               className="hidden" 
               checked={isComparative} 
               onChange={(e) => setIsComparative(e.target.checked)} 
            />
            <div className={cn(
              "w-8 h-4 rounded-full flex items-center p-0.5 transition-colors duration-300",
              isComparative ? "bg-[var(--brass)]" : "bg-[var(--elevated)]"
            )}>
              <div className={cn(
                "w-3 h-3 bg-[var(--surface)] rounded-full shadow-sm transition-transform duration-300",
                isComparative ? "translate-x-4 rtl:-translate-x-4" : "translate-x-0"
              )} />
            </div>
            <div className="flex flex-col">
              <span className="text-xs font-bold text-[var(--text)] uppercase tracking-wider group-hover/toggle:text-[var(--text)] transition-colors flex items-center gap-1">
                {reportText('r.comparative-mode', 'Comparative Mode ')}<SplitSquareHorizontal aria-hidden="true" size={10} className={cn(isComparative ? "text-[var(--brass-text)]" : "text-[var(--muted)]")} />
              </span>
              <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{reportText('r.compare-to-prior-prev', 'Compare to Prior Prev')}</span>
            </div>
          </label>
          {/* EU-E4: hidden, not ignored, when entries are left out of this browser */}
          {!capped && labelControl}
        </div>
        <button 
          onClick={exportCashFlow}
          disabled={Boolean(labelRefusal)}
          className="flex items-center justify-center gap-2 px-4 py-2 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-lg font-bold uppercase text-xs tracking-wider hover:brightness-95 transition-all shadow-sm active:scale-95 group/btn w-full lg:w-auto cursor-pointer"
        >
          <FileSpreadsheet aria-hidden="true" size={13} className="text-[var(--pos)] group-hover/btn:text-[var(--pos)] transition-colors shrink-0" />
          <span>{reportText('r.export-to-excel', 'Export to Excel')}</span>
        </button>
      </div>

      {labelRefusal && (
        <div role="alert" data-testid="cf-label-refusal" className="rounded-xl border border-[var(--warn-line)] bg-[var(--warn-soft)] p-4 text-sm text-[var(--warn)] dark:border-[var(--warn-line)] dark:text-[var(--warn)]">
          <p className="font-bold">{reportText('r.this-label-cannot-be-shown-on-the-cash-flow', 'This label filter cannot be shown on the cash flow')}</p>
          <p>{labelRefusal}</p>
        </div>
      )}
      {!labelRefusal && <div className="bg-[var(--surface)] rounded-xl border border-[var(--line)]/80 shadow-3xs overflow-hidden relative p-4 md:p-8">
        <div className="absolute top-0 right-0 p-4 md:p-8 opacity-[0.02] pointer-events-none">
          <Waves aria-hidden="true" size={160} />
        </div>
        
        <div className="relative z-10 max-w-4xl mx-auto space-y-12">
           <div className="border-b border-[var(--line)] pb-4 flex items-end justify-between">
              <div>
                <h2 className="text-xl font-bold text-[var(--text)] tracking-tight uppercase italic">{labels.title}</h2>
                <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{reportText('r.for-period-ending', 'For period ending ')}{formatDate(dateRange.end)}</p>
              </div>
              <Waves aria-hidden="true" size={24} className="text-[var(--faint)]" />
           </div>

           <div className="flex justify-between items-center text-sm border-b border-[var(--line)] pb-2">
              <span className="text-[var(--muted)] font-medium">{words('cashFlowView.openingCash')}</span>
              <span className="font-mono tabular-nums">{formatCurrency(currentData.openingCashCents, bookCurrency)}</span>
           </div>

           <div className="space-y-8">
              {[
                  { id: 'operating', label: labels.operating, desc: labels.operatingSub, data: currentData.operating, prev: prevData.operating },
                  { id: 'investing', label: labels.investing, desc: labels.investingSub, data: currentData.investing, prev: prevData.investing },
                  { id: 'financing', label: labels.financing, desc: labels.financingSub, data: currentData.financing, prev: prevData.financing }
              ].map(section => (
                  <div key={section.id} className="space-y-4">
                     <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[var(--line)] pb-2">
                        <h3 className="text-xs font-bold bg-[var(--contrast-bg)] text-[var(--contrast-fg)] px-3 py-1 rounded inline-flex uppercase tracking-wider">{section.label}</h3>
                        <span className="text-xs font-semibold text-[var(--faint)] uppercase tracking-wider text-[var(--muted)]">{section.desc}</span>
                     </div>
                     
                     <div className="pl-4 space-y-3">
                        <div className="flex justify-between items-center text-sm">
                           <span className="text-[var(--muted)] font-medium">{reportText('r.cash-inflows', 'Cash Inflows')}</span>
                           <span className="font-mono tabular-nums">{formatCurrency(section.data.inflow, bookCurrency)}</span>
                        </div>
                        <div className="flex justify-between items-center text-sm">
                           <span className="text-[var(--muted)] font-medium">{reportText('r.cash-outflows', 'Cash Outflows')}</span>
                           <span className="font-mono tabular-nums text-[var(--neg)]/80">({formatCurrency(section.data.outflow, bookCurrency)})</span>
                        </div>
                        <div className="flex justify-between items-center border-t border-[var(--line)] pt-2 font-bold cursor-default hover:bg-[var(--ink)] p-1 -mx-1 px-1 rounded transition-colors group">
                           <span className="text-[var(--text)] text-sm">{labels.netSectionLabel(section.label)}</span>
                           <div className="flex items-center gap-4">
                             {isComparative && section.prev.total !== 0 && (
                                <span className={cn("text-xs opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity", section.data.total >= section.prev.total ? "text-[var(--pos)]" : "text-[var(--neg)]")}>
                                   {(percentOf(section.data.total - section.prev.total, Math.abs(section.prev.total))).toFixed(1)}{reportText('r.vs-prior', '% vs Prior')}
                                </span>
                             )}
                             <span className="font-mono tabular-nums text-[var(--text)]">{formatCurrency(section.data.total, bookCurrency)}</span>
                           </div>
                        </div>
                     </div>
                  </div>
              ))}
              {(currentData.unexplained.total !== 0 || currentData.unexplained.inflow !== 0 || currentData.unexplained.outflow !== 0) && (
                <div className="space-y-4" data-testid="cf-unexplained">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[var(--line)] pb-2">
                    <h3 className="text-xs font-bold bg-[var(--contrast-bg)] text-[var(--contrast-fg)] px-3 py-1 rounded inline-flex uppercase tracking-wider">{words('cashFlowView.unexplainedCash')}</h3>
                  </div>
                  <div className="pl-4 space-y-3">
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-[var(--muted)] font-medium">{reportText('r.cash-inflows', 'Cash Inflows')}</span>
                      <span className="font-mono tabular-nums">{formatCurrency(currentData.unexplained.inflow, bookCurrency)}</span>
                    </div>
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-[var(--muted)] font-medium">{reportText('r.cash-outflows', 'Cash Outflows')}</span>
                      <span className="font-mono tabular-nums text-[var(--neg)]/80">({formatCurrency(currentData.unexplained.outflow, bookCurrency)})</span>
                    </div>
                    <div className="flex justify-between items-center border-t border-[var(--line)] pt-2 font-bold">
                      <span className="text-[var(--text)] text-sm">{words('cashFlowView.unexplainedCash')}</span>
                      <span className="font-mono tabular-nums text-[var(--text)]">{formatCurrency(currentData.unexplained.total, bookCurrency)}</span>
                    </div>
                  </div>
                </div>
              )}
           </div>

           <div className="mt-12 p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)] flex justify-between items-center shadow-lg">
               <div>
                 <span className="text-xs font-bold text-[var(--contrast-fg)]/40 uppercase tracking-widest block mb-1">{labels.netChange}</span>
                 <span className="text-xs text-[var(--pos)] font-bold uppercase tracking-widest block">{labels.netChangeSub}</span>
               </div>
               <div className="flex items-center gap-6 tabular-nums">
                 {isComparative && prevData.netChange !== 0 && (
                    <div className="text-right">
                       <span className="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{reportText('r.prior-delta', 'Prior Delta')}</span>
                       <span className="font-mono text-sm text-[var(--muted)]">{formatCurrency(prevData.netChange, bookCurrency)}</span>
                    </div>
                 )}
                 <span className={cn("text-3xl font-black font-mono tracking-tighter", currentData.netChange >= 0 ? "text-[var(--pos)]" : "text-[var(--neg)]", "tabular-nums")}>
                    {formatCurrency(currentData.netChange, bookCurrency)}
                 </span>
               </div>
           </div>

           <div className="flex justify-between items-center border-t border-[var(--line)] pt-4 text-sm" data-testid="cf-closing-cash">
              <span className="text-[var(--muted)] font-bold uppercase tracking-wider">{words('cashFlowView.closingCash')}</span>
              <span className="font-mono font-bold tabular-nums text-[var(--text)]">{formatCurrency(currentData.closingCashCents, bookCurrency)}</span>
           </div>
        </div>
      </div>}
    </div>
  );
}
