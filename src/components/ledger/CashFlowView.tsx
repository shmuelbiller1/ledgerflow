import { useReportText } from '../reporting/useReportText';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import React, { useId, useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { getComparePeriod } from '../../lib/fiscalCalendar';
import { cn, getLocalDateISO, monthBoundsISO } from '../../lib/utils';
import { useReportMoney } from '../../hooks/useReportMoney';
import { currentReportExportContext, exportToExcel } from '../../lib/excelExport';
import { computeCashFlow, scopeCashFlowToLabels, type CashFlowLine, type CashFlowLineCategory, type CashFlowSectionKey } from '../../server/reports/computeReports';
import { LabelExpressionError, resolveLabelExpression, singleLabelExpression } from '../../lib/labelExpression';
import { isTransactionInDateRange } from '../../lib/txFilters';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { printElementById } from '../../lib/printRoot';
import { useDialog } from '../../hooks/useDialog';
import { Calendar, FileSpreadsheet, Waves, SplitSquareHorizontal, Printer, X, ExternalLink } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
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
import { useReportDates } from '../reporting/useReportDates';
import { RowTable } from '../ui/RowTable';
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
  const reportDates = useReportDates();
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
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const { filter: labelFilter, control: labelControl, dimensions: labelDimensions, nodes } = useReportLabelFilter({ several: true });
  const effectiveFilter = capped ? null : labelFilter;
  const worldDimensionId = useMemo(() => labelDimensions.find(d => d.isWorld === true || d.id === 'world')?.id, [labelDimensions]);
  const companyNodes = useMemo(() => worldDimensionId ? dimensionNodes.filter(n => n.dimensionId === worldDimensionId && n.status !== 'archived') : [], [dimensionNodes, worldDimensionId]);
  const [companyId, setCompanyId] = useState('');
  const selectedCompany = capped ? '' : (companyNodes.some(n => n.id === companyId) ? companyId : '');
  const hasLabelFilter = Boolean(effectiveFilter) || Boolean(selectedCompany);
  const [drill, setDrill] = useState<{ title: string; section: CashFlowSectionKey; lines: CashFlowLine[] } | null>(null);
  const [showAllOperating, setShowAllOperating] = useState(false);
  const [printingAll, setPrintingAll] = useState(false);
  const OPERATING_PREVIEW = 50;
  // The screen keeps the first 50 operating lines; the printed statement still carries every line.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const before = () => flushSync(() => setPrintingAll(true));
    const after = () => setPrintingAll(false);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after); };
  }, []);
  const viewRecordsLabel = words('cashFlowView.viewRecords');
  const drillDialog = useDialog(() => setDrill(null), drill !== null);
  const drillRow = (title: string, section: CashFlowSectionKey, lines: CashFlowLine[]) => ({
    role: 'button' as const,
    tabIndex: 0,
    onClick: () => setDrill({ title, section, lines }),
    onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        setDrill({ title, section, lines });
      }
    },
  });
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

  // RCC-1: the server's rule (computeReports.ts scopeCashFlowToLabels), so the screen, the routes and Flo agree. A
  // receipt whose unlabelled bank line serves lines inside and outside the label cannot be split: the rest is shown
  // and that cash goes on its own Unexplained cash line. An unknown value is still said, not shown as 0.
  // Codex P2 on #1349: only the entries of the periods on screen (and the comparison's) are checked — the screen shows
  // their activity and no opening cash, so an unattributable receipt in another month cannot make this one unanswerable
  // the books' currency, for the server's cash rule (foreign lines without stored home amounts round at its unit)
  const booksCurrency = useAuthStore(s => s.getCurrentWorkspace()?.currency);
  const labelScope = useMemo((): { transactions: typeof transactions; description?: string; refusal?: string } => {
    const labelExpr = singleLabelExpression(effectiveFilter);
    const norm = (v: string) => String(v || '').normalize('NFC').toLowerCase().trim();
    const selectedNode = companyNodes.find(n => n.id === selectedCompany);
    const selectedNames = new Set([selectedCompany, selectedNode?.description, ...(selectedNode?.aliases || [])].filter(Boolean).map(v => norm(String(v))));
    // F-26 P2: the company selector and the label filter can name the same company. They are one company,
    // so they must make one clause; two positive clauses on the same label would refuse the whole statement.
    const labelHasSelectedCompany = Boolean(selectedCompany && worldDimensionId && labelExpr?.clauses.some(c =>
      !c.exclude && norm(c.dimensionId) === norm(worldDimensionId) && c.values.some(v => selectedNames.has(norm(v)))));
    const clauses = [
      ...(selectedCompany && worldDimensionId && !labelHasSelectedCompany ? [{ dimensionId: worldDimensionId, values: [selectedCompany] }] : []),
      ...(labelExpr?.clauses ?? []),
    ];
    if (!clauses.length) return { transactions };
    const prev = isComparative ? getPrevPeriod(dateRange.start, dateRange.end) : null;
    const shown = transactions.filter(t => isTransactionInDateRange(t, dateRange.start, dateRange.end) || (prev !== null && isTransactionInDateRange(t, prev.start, prev.end)));
    try {
      const resolved = resolveLabelExpression({ clauses }, { dimensions: labelDimensions, nodes, homeCurrency: booksCurrency });
      return { transactions: scopeCashFlowToLabels(accounts, shown, resolved, booksCurrency), description: resolved.description };
    } catch (err) {
      if (err instanceof LabelExpressionError) return { transactions: [], refusal: serverAnswer(err.message) };
      throw err;
    }
  }, [transactions, effectiveFilter, selectedCompany, companyNodes, worldDimensionId, labelDimensions, nodes, accounts, isComparative, getPrevPeriod, dateRange.start, dateRange.end, booksCurrency]);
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
    const calcPeriod = (start: string, end: string) => {
      const { operating, investing, financing, unexplained, netChange } = computeCashFlow(accounts, scopedTransactions, start, end, homeCurrency);
      const section = (s: { total: number; inflow: number; outflow: number; lines?: typeof operating.lines; categories?: typeof operating.categories }) => (
        { total: s.total, inflow: s.inflow, outflow: s.outflow, lines: s.lines ?? [], categories: s.categories ?? [] });
      return { operating: section(operating), investing: section(investing), financing: section(financing), unexplained: section(unexplained), netChange };
    };

    const currentData = calcPeriod(dateRange.start, dateRange.end);
    let prevData = {
        operating: { total: 0, inflow: 0, outflow: 0 },
        investing: { total: 0, inflow: 0, outflow: 0 },
        financing: { total: 0, inflow: 0, outflow: 0 },
        unexplained: { total: 0, inflow: 0, outflow: 0 },
        netChange: 0,
    };

    if (isComparative) {
      const prev = getPrevPeriod(dateRange.start, dateRange.end);
      prevData = calcPeriod(prev.start, prev.end);
    }

    return { currentData, prevData };
  }, [scopedTransactions, accounts, dateRange, isComparative, getPrevPeriod, currentWorkspace?.currency]);

  const currentData = useMemo(() => {
    // EU-E4: the server's statement has no label in it — while a label is chosen, the scoped browser figures are the report
    if (isServerAuthoritative && !hasLabelFilter && serverData) {
      return {
        operating: { total: serverData.operating.total, inflow: serverData.operating.inflow, outflow: serverData.operating.outflow, lines: serverData.operating.lines ?? [], categories: serverData.operating.categories ?? [] },
        investing: { total: serverData.investing.total, inflow: serverData.investing.inflow, outflow: serverData.investing.outflow, lines: serverData.investing.lines ?? [], categories: serverData.investing.categories ?? [] },
        financing: { total: serverData.financing.total, inflow: serverData.financing.inflow, outflow: serverData.financing.outflow, lines: serverData.financing.lines ?? [], categories: serverData.financing.categories ?? [] },
        unexplained: { total: serverData.unexplained?.total ?? 0, inflow: serverData.unexplained?.inflow ?? 0, outflow: serverData.unexplained?.outflow ?? 0, lines: [], categories: [] },
        netChange: serverData.netChange,
      };
    }
    return localCalculation.currentData;
  }, [isServerAuthoritative, hasLabelFilter, serverData, localCalculation]);

  // AUD-10: the server's answer, or the figures worked out here (a label filter is always worked out here)
  const provenance = isServerAuthoritative && !hasLabelFilter && serverData ? provenanceFromResponse(serverData)
    : serverFailed || browserFigures.completeness !== 'complete' ? browserFigures : null;
  // Only a whole-period answer can establish that the period has no cash movement; a label filter scopes the
  // browser's own complete ledger the same way
  const historyComplete = hasLabelFilter ? !serverFailed && browserFigures.completeness === 'complete'
    : isServerAuthoritative && Boolean(serverData) && !serverFailed
    && provenance?.completeness === 'complete';
  const noCashMovement = !labelRefusal && !loadingStates.cf && [currentData.operating, currentData.investing, currentData.financing, currentData.unexplained]
    .every(section => section.inflow === 0 && section.outflow === 0 && section.total === 0);

  const prevData = useMemo(() => {
    if (isServerAuthoritative && !hasLabelFilter && serverPrevData) {
      return {
        operating: { total: serverPrevData.operating.total, inflow: serverPrevData.operating.inflow, outflow: serverPrevData.operating.outflow },
        investing: { total: serverPrevData.investing.total, inflow: serverPrevData.investing.inflow, outflow: serverPrevData.investing.outflow },
        financing: { total: serverPrevData.financing.total, inflow: serverPrevData.financing.inflow, outflow: serverPrevData.financing.outflow },
        unexplained: { total: serverPrevData.unexplained?.total ?? 0, inflow: serverPrevData.unexplained?.inflow ?? 0, outflow: serverPrevData.unexplained?.outflow ?? 0 },
        netChange: serverPrevData.netChange,
      };
    }
    return localCalculation.prevData;
  }, [isServerAuthoritative, hasLabelFilter, serverPrevData, localCalculation]);

  const categoryLabel = useCallback((key: CashFlowLineCategory): string => {
    switch (key) {
      case 'fixed-asset-purchases': return words('cashFlowView.lineFixedAssetPurchases');
      case 'fixed-asset-sales': return words('cashFlowView.lineFixedAssetSales');
      case 'other-investing': return words('cashFlowView.lineOtherInvesting');
      case 'owner-contributions': return words('cashFlowView.lineOwnerContributions');
      case 'owner-drawings': return words('cashFlowView.lineOwnerDrawings');
      case 'loan-received': return words('cashFlowView.lineLoanReceived');
      case 'loan-repayments': return words('cashFlowView.lineLoanRepayments');
      case 'dividends': return words('cashFlowView.lineDividends');
      default: return words('cashFlowView.operatingActivities');
    }
  }, [words]);

  const openRecord = useUIStore(s => s.openRecord);
  // F-26 P2: the new category amounts and detail rows are report money, so a reader's chosen reading currency applies.
  const signedLineAmount = (amount: number) => {
    const formatted = formatCurrency(Math.abs(amount), bookCurrency);
    return amount > 0 ? `+${formatted}` : amount < 0 ? `\u2212${formatted}` : formatted;
  };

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
    const exportedSections = [
      { label: labels.operating, data: currentData.operating, prev: prevData.operating },
      { label: labels.investing, data: currentData.investing, prev: prevData.investing },
      { label: labels.financing, data: currentData.financing, prev: prevData.financing },
    ];
    const rows: Array<{ metric: string; amount: number; prior: number | null } | never[]> = [];
    for (const section of exportedSections) {
      rows.push({
        metric: `CASH FLOWS FROM ${section.label.toUpperCase()}`,
        amount: major(section.data.total),
        prior: isComp ? major(section.prev.total) : null,
      });
      for (const line of section.data.lines ?? []) {
        rows.push({
          metric: `  ${section.label} | ${categoryLabel(line.category)} | ${reportDates.dateText(line.date)} | ${line.description || line.transactionId}`,
          amount: major(line.amount),
          prior: null,
        });
      }
    }
    if (currentData.unexplained.total !== 0 || currentData.unexplained.inflow !== 0 || currentData.unexplained.outflow !== 0) {
      rows.push({
        metric: 'UNEXPLAINED CASH',
        amount: major(currentData.unexplained.total),
        prior: isComp ? major(prevData.unexplained.total) : null,
      });
    }
    rows.push([], {
      metric: labels.netChange.toUpperCase(),
      amount: major(currentData.netChange),
      prior: isComp ? major(prevData.netChange) : null,
    });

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
          description={`${reportText('r.choose-another-period-or-record-a-posted-receipt', 'Choose another period, or record a posted receipt or payment on a cash or bank account. This statement reads posted cash movements only.')}${labelScope.description ? ` Only ${labelScope.description}.` : ''}`} />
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
          {!capped && companyNodes.length > 1 && (
            <div className="flex flex-col gap-1 text-xs font-bold text-[var(--text)]">
              <label htmlFor={`${formId}-company`}>{words('cashFlowView.company')}</label>
              <select
                id={`${formId}-company`}
                aria-label={words('cashFlowView.company')}
                value={selectedCompany}
                onChange={(e) => setCompanyId(e.target.value)}
                className="input-field bg-[var(--ink)] min-h-11 min-w-0 border border-[var(--line)] text-xs font-semibold px-2 py-1 rounded-md focus-visible:ring-2 focus-visible:ring-[var(--focus)] outline-none text-[var(--text)]"
              >
                <option value="">{words('cashFlowView.allCompanies')}</option>
                {companyNodes.map(node => <option key={node.id} value={node.id}>{node.description || node.id}</option>)}
              </select>
            </div>
          )}
          {!capped && labelControl}
        </div>
        <div className="flex flex-col sm:flex-row items-stretch gap-2 w-full lg:w-auto">
          <button
            onClick={exportCashFlow}
            disabled={Boolean(labelRefusal)}
            className="flex items-center justify-center gap-2 px-4 py-2 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-lg font-bold uppercase text-xs tracking-wider hover:brightness-95 transition-all shadow-sm active:scale-95 group/btn w-full lg:w-auto cursor-pointer"
          >
            <FileSpreadsheet aria-hidden="true" size={13} className="text-[var(--pos)] group-hover/btn:text-[var(--pos)] transition-colors shrink-0" />
            <span>{reportText('r.export-to-excel', 'Export to Excel')}</span>
          </button>
          <button
            type="button"
            onClick={() => printElementById('cf-statement-print')}
            disabled={Boolean(labelRefusal)}
            className="btn-tonal w-full lg:w-auto"
          >
            <Printer aria-hidden="true" size={13} />
            <span>{reportText('r.print-statement', 'Print Statement')}</span>
          </button>
        </div>
      </div>

      {labelRefusal && (
        <div role="alert" data-testid="cf-label-refusal" className="rounded-xl border border-[var(--warn-line)] bg-[var(--warn-soft)] p-4 text-sm text-[var(--warn)] dark:border-[var(--warn-line)] dark:text-[var(--warn)]">
          <p className="font-bold">{reportText('r.this-label-cannot-be-shown-on-the-cash-flow', 'This label filter cannot be shown on the cash flow')}</p>
          <p>{labelRefusal}</p>
        </div>
      )}
      {!labelRefusal && <div id="cf-statement-print" data-print-root className="bg-[var(--surface)] rounded-xl border border-[var(--line)]/80 shadow-3xs overflow-hidden relative p-4 md:p-8">
        <div className="absolute top-0 right-0 p-4 md:p-8 opacity-[0.02] pointer-events-none">
          <Waves aria-hidden="true" size={160} />
        </div>
        
        <div className="relative z-10 max-w-4xl mx-auto space-y-12">
           <div className="border-b border-[var(--line)] pb-4 flex items-end justify-between">
              <div>
                <h2 className="text-xl font-bold text-[var(--text)] tracking-tight uppercase italic">{labels.title}</h2>
                <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{reportText('r.for-period-ending', 'For period ending ')}{reportDates.dateText(dateRange.end)}</p>
              </div>
              <Waves aria-hidden="true" size={24} className="text-[var(--faint)]" />
           </div>

           <div className="space-y-8">
              {[
                  { id: 'operating' as const, label: labels.operating, desc: labels.operatingSub, data: currentData.operating, prev: prevData.operating },
                  { id: 'investing' as const, label: labels.investing, desc: labels.investingSub, data: currentData.investing, prev: prevData.investing },
                  { id: 'financing' as const, label: labels.financing, desc: labels.financingSub, data: currentData.financing, prev: prevData.financing },
                  ...(currentData.unexplained.total !== 0 || currentData.unexplained.inflow !== 0 || currentData.unexplained.outflow !== 0
                    ? [{ id: 'unexplained' as const, label: reportText('r.unexplained-cash', 'Unexplained cash'), desc: reportText('r.cash-that-cannot-be-attributed-to-this-label', 'Cash that cannot be attributed to this label'), data: currentData.unexplained, prev: prevData.unexplained }]
                    : [])
              ].map(section => {
                  const lines = section.data.lines ?? [];
                  const showEveryOperatingLine = showAllOperating || printingAll;
                  const shownLines = section.id === 'operating' && !showEveryOperatingLine ? lines.slice(0, OPERATING_PREVIEW) : lines;
                  const categories = section.data.categories ?? [];
                  const isFlowSection = section.id === 'investing' || section.id === 'financing';
                  const noActivity = section.id === 'investing' ? words('cashFlowView.noInvestingActivity') : words('cashFlowView.noFinancingActivity');
                  return (
                  <div key={section.id} className="space-y-4">
                     <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[var(--line)] pb-2">
                        <h3 className="text-xs font-bold bg-[var(--contrast-bg)] text-[var(--contrast-fg)] px-3 py-1 rounded inline-flex uppercase tracking-wider">{section.label}</h3>
                        <span className="text-xs font-semibold text-[var(--faint)] uppercase tracking-wider text-[var(--muted)]">{section.desc}</span>
                     </div>
                     
                     <div className="pl-4 space-y-3">
                        {isFlowSection && categories.length > 0 && (
                          <div className="space-y-1.5" data-testid={`cf-categories-${section.id}`}>
                            {categories.map(category => {
                              const catLabel = categoryLabel(category.key);
                              return (
                                <div
                                  key={category.key}
                                  data-testid={`cf-category-${section.id}-${category.key}`}
                                  {...drillRow(`${catLabel} — ${section.label}`, section.id, category.lines)}
                                  className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-3 rounded-lg border border-[var(--line)]/60 px-3 py-2 text-start hover:bg-[var(--ink)] transition-colors cursor-pointer"
                                >
                                  <span className="text-sm font-medium text-[var(--text)] break-words"><bdi>{catLabel}</bdi></span>
                                  <span className="flex items-center gap-3 shrink-0">
                                    <span className={cn("font-mono tabular-nums text-sm", category.amount >= 0 ? 'text-[var(--pos)]' : 'text-[var(--neg)]')}>{signedLineAmount(category.amount)}</span>
                                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--muted)] underline">
                                      <ExternalLink aria-hidden="true" size={12} />{viewRecordsLabel}
                                    </span>
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                        {isFlowSection && lines.length === 0 && (
                          <p data-testid={`cf-section-empty-${section.id}`} className="rounded-lg border border-[var(--line)]/60 bg-[var(--ink)] px-3 py-2 text-sm text-[var(--muted)]">
                            {noActivity}
                          </p>
                        )}
                        <div className="flex justify-between items-center text-sm">
                           <span className="text-[var(--muted)] font-medium">{reportText('r.cash-inflows', 'Cash Inflows')}</span>
                           <span className="font-mono tabular-nums">{formatCurrency(section.data.inflow, bookCurrency)}</span>
                        </div>
                        <div className="flex justify-between items-center text-sm">
                           <span className="text-[var(--muted)] font-medium">{reportText('r.cash-outflows', 'Cash Outflows')}</span>
                           <span className="font-mono tabular-nums text-[var(--neg)]/80">({formatCurrency(section.data.outflow, bookCurrency)})</span>
                        </div>
                        <div
                          data-testid={`cf-section-total-${section.id}`}
                          {...(section.id !== 'unexplained' ? drillRow(`${reportText('r.entries', 'Entries')} — ${section.label}`, section.id, lines) : {})}
                          className="w-full flex justify-between items-center border-t border-[var(--line)] pt-2 font-bold hover:bg-[var(--ink)] p-1 -mx-1 px-1 rounded transition-colors group text-start cursor-pointer"
                        >
                           <span className="text-[var(--text)] text-sm">{labels.netSectionLabel(section.label)}</span>
                           <div className="flex items-center gap-4">
                             {isComparative && section.prev.total !== 0 && (
                                <span className={cn("text-xs opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity", section.data.total >= section.prev.total ? "text-[var(--pos)]" : "text-[var(--neg)]")}>
                                   {(percentOf(section.data.total - section.prev.total, Math.abs(section.prev.total))).toFixed(1)}{reportText('r.vs-prior', '% vs Prior')}
                                </span>
                             )}
                             <span className="font-mono tabular-nums text-[var(--text)]">{formatCurrency(section.data.total, bookCurrency)}</span>
                             {section.id !== 'unexplained' && (
                               <span data-testid={`cf-section-drill-${section.id}`} className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--muted)] underline">
                                 <ExternalLink aria-hidden="true" size={12} />{viewRecordsLabel}
                               </span>
                             )}
                           </div>
                        </div>
                        {section.id === 'operating' && lines.length > 0 && (
                          <div className="space-y-1 pt-1">
                            {lines.some(line => line.unplaced) && (
                              <p data-testid="cf-unplaced-note" className="rounded-lg border border-[var(--warn-line)] bg-[var(--warn-soft)] px-3 py-2 text-xs text-[var(--warn)]">
                                {reportText('r.cash-flow-unclassified-note', 'A cash line that cannot be placed is shown under operating and marked as not placed.')}
                              </p>
                            )}
                            {shownLines.map((line, idx) => (
                              <div
                                key={`${line.transactionId}-${line.section}`}
                                data-testid={`cf-line-operating-${idx}`}
                                {...drillRow(line.description || line.transactionId, 'operating', [line])}
                                className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-3 rounded-lg border border-[var(--line)]/60 px-3 py-2 text-start hover:bg-[var(--ink)] transition-colors cursor-pointer"
                              >
                                <span className="min-w-0">
                                  <span className="block text-sm font-medium text-[var(--text)] break-words"><bdi>{line.description || line.transactionId}</bdi></span>
                                  <span className="block text-xs text-[var(--muted)] break-words">
                                    {line.date ? reportDates.dateText(line.date) : ''}
                                    {line.unplaced ? ` · ${reportText('r.cash-flow-unclassified', 'Not placed — shown under operating')}` : ''}
                                    {line.accountName ? ` · ${line.accountName}` : ''}
                                  </span>
                                </span>
                                <span className="flex items-center gap-3 shrink-0">
                                  <span className={cn("font-mono tabular-nums text-sm shrink-0", line.amount >= 0 ? 'text-[var(--pos)]' : 'text-[var(--neg)]')}>{signedLineAmount(line.amount)}</span>
                                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--muted)] underline">
                                    <ExternalLink aria-hidden="true" size={12} />{viewRecordsLabel}
                                  </span>
                                </span>
                              </div>
                            ))}
                            {!printingAll && !showAllOperating && lines.length > OPERATING_PREVIEW && (
                              <button
                                type="button"
                                data-testid="cf-show-all-operating"
                                onClick={() => setShowAllOperating(true)}
                                className="btn-tonal min-h-11 px-3 py-2 text-xs font-semibold"
                              >
                                {words('cashFlowView.showAllLines', { count: lines.length })}
                              </button>
                            )}
                          </div>
                        )}
                     </div>
                  </div>
                  );
              })}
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
        </div>
      </div>}
      {drill && (
        <div {...drillDialog.dialogProps} className="fixed inset-0 z-[700] flex items-center justify-center p-3 sm:p-4">
          <div onClick={() => setDrill(null)} className="absolute inset-0 bg-black/40 backdrop-blur-sm" aria-hidden="true" />
          <div className="relative w-full max-w-3xl max-h-[85dvh] rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-2xl flex flex-col overflow-hidden">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--line)] p-4 md:p-6">
              <div className="min-w-0">
                <h2 id={drillDialog.titleId} className="text-lg font-bold text-[var(--text)] break-words"><bdi>{drill.title}</bdi></h2>
                <p className="text-xs text-[var(--muted)] break-words">
                  {reportText('r.cash-flow-drilldown-description', 'Posted entries in this period, with the same label filter as the statement.')}
                  {' '}{reportDates.periodText(dateRange.start, dateRange.end)}
                  {labelScope.description ? ` · ${labelScope.description}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrill(null)}
                aria-label={reportText('r.cash-flow-close', 'Close')}
                className="btn-quiet btn-icon shrink-0"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="overflow-auto p-4 md:p-6">
              {drill.lines.length === 0 ? (
                <p className="text-sm text-[var(--muted)]">{reportText('r.cash-flow-no-lines', 'No detail lines in this section.')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <RowTable
                    caption={drill.title}
                    captionClassName="sr-only"
                    tableClassName="w-full text-sm"
                    headRowClassName=""
                    headerRowClassName="border-b border-[var(--line)] text-xs uppercase tracking-wider text-[var(--muted)]"
                    bodyClassName=""
                    rowClassName="border-b border-[var(--line)]/60"
                    rowHeaderColumn={false}
                    rows={drill.lines}
                    rowKey={line => `${line.transactionId}-${line.section}`}
                    columns={[
                      {
                        header: reportText('r.cash-flow-date', 'Date'),
                        headClassName: 'py-2 pe-3 text-start font-semibold',
                        className: 'py-2 pe-3 font-mono text-xs',
                        cell: line => line.date ? reportDates.dateText(line.date) : '—',
                      },
                      {
                        header: reportText('r.description', 'Description'),
                        headClassName: 'py-2 pe-3 text-start font-semibold',
                        className: 'py-2 pe-3 break-words',
                        cell: line => line.transactionId ? (
                          <button
                            type="button"
                            onClick={() => openRecord({ type: 'transaction', id: line.transactionId })}
                            aria-label={`${reportText('r.open-entry', 'Open entry')}: ${line.description || line.transactionId}`}
                            className="text-start underline text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance"
                          >
                            <bdi>{line.description || line.transactionId}</bdi>
                          </button>
                        ) : <bdi>{line.description || line.transactionId}</bdi>,
                      },
                      {
                        header: reportText('r.cash-flow-section', 'Section'),
                        headClassName: 'py-2 pe-3 text-start font-semibold',
                        className: 'py-2 pe-3 text-xs text-[var(--muted)]',
                        cell: line => <>{categoryLabel(line.category)}{line.unplaced ? ` · ${reportText('r.cash-flow-unclassified', 'Not placed — shown under operating')}` : ''}</>,
                      },
                      {
                        header: reportText('r.amount', 'Amount'),
                        headClassName: 'py-2 text-end font-semibold',
                        cellProps: line => ({ className: cn('py-2 text-end font-mono tabular-nums', line.amount >= 0 ? 'text-[var(--pos)]' : 'text-[var(--neg)]') }),
                        cell: line => signedLineAmount(line.amount),
                      },
                    ]}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
