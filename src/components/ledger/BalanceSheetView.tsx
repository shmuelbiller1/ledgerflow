import { useReportText } from '../reporting/useReportText';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import type { ExplainRequest } from '../layout/DrillDownModal';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useId, useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { ChartAccount, Transaction } from '../../types';
import { useReportMoney } from '../../hooks/useReportMoney';
import { getLocalDateISO, addToDateISO } from '../../lib/utils';
import { currentReportExportContext, exportToExcel, reportTitleRows } from '../../lib/excelExport';
import { isPostable, isTransactionInDateRange, lineAmount, calculateNetIncome } from '../../lib/txFilters';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { useAuthStore } from '../../stores/useAuthStore';
import { useFinancialReporting, ServerBalanceSheetData } from '../../hooks/useFinancialReporting';
import { toast } from 'sonner';
import { BalanceSheetReport } from './BalanceSheetReport';
import type { ReportColumnMode } from '../../lib/reportColumns';
import { getFiscalYearBounds } from '../../lib/fiscalCalendar';
import { balanceSheetEarningsRows, balanceSheetEarningsTotal } from '../../areas/reports/domain/balanceSheetEarnings';
import { STATEMENT_COLLECTIONS, useBrowserProvenance } from '../../hooks/useBrowserProvenance';
import { provenanceFromResponse } from '../../lib/reportProvenance';
import { balanceEntries, opensFromServer, SERVER_OPENING_ENTRY_ID } from '../../lib/serverBalances';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { statementsWords } from '../../locales/areas/statements';
import { useArea } from '../../locales/useArea';

/**
 * One account's row in the exported sheet: its balance, and — when the report is comparative — the
 * prior balance, the variance and that variance as a percentage of the prior figure. The section
 * helper in the export uses this for assets, liabilities and equity alike.
 */
function accountExportRow(acc: ChartAccount, curBal: number, prvBal: number, isComparative: boolean, currency?: string): Record<string, string | number | null> {
  const variance = curBal - prvBal;
  return {
    name: acc.name,
    code: acc.code,
    balance: minorToMajor(curBal, currency),
    prior: isComparative ? minorToMajor(prvBal, currency) : null,
    variance: isComparative ? minorToMajor(variance, currency) : null,
    variancePct: isComparative && prvBal !== 0 ? ((variance / Math.abs(prvBal)) * 100).toFixed(1) + '%' : null
  };
}

interface BalanceSheetViewProps {
  accounts: ChartAccount[];
  formatCurrency: (val: number, currency: string) => string;
  /** As-of date and comparison chosen on the Reports page; the view follows them when given. */
  asOfDate?: string;
  compareEndDate?: string;
  startDate?: string;
  compareStartDate?: string;
}

function useBalanceSheetModel({ accounts = [], formatCurrency, asOfDate: pageAsOfDate, compareEndDate, startDate: pageStartDate, compareStartDate }: BalanceSheetViewProps) {
  const t = useArea(statementsWords);
  const formId = useId();
  const [columnMode, setColumnMode] = useState<ReportColumnMode>('total');
  const [showPercent, setShowPercent] = useState(false);
  const transactions = useLedgerStore(state => state.transactions || []);
  const baseCurrency = useLedgerStore(state => state.baseCurrency);
  
  const [asOfDate, setAsOfDate] = usePageSyncedState(pageAsOfDate || '', pageAsOfDate || undefined, getLocalDateISO);
  useReportMoney({ asOf: asOfDate });
  const [isComparative, setIsComparative] = usePageSyncedState(JSON.stringify([pageAsOfDate, compareEndDate]), pageAsOfDate ? Boolean(compareEndDate) : undefined, false);
  const [priorDate, setPriorDate] = usePageSyncedState(
    JSON.stringify([pageAsOfDate, compareEndDate]), pageAsOfDate && compareEndDate ? compareEndDate : undefined,
    () => addToDateISO(getLocalDateISO(), { years: -1 })
  );
  const [sortBy, setSortBy] = useState<'code' | 'name' | 'balance'>('code');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [drillDownTarget, setDrillDownTarget] = useState<{ accountName: string; transactions: Transaction[]; explain?: ExplainRequest } | null>(null);

  const { fetchBalanceSheet, loadingStates } = useFinancialReporting();
  const [serverData, setServerData] = useState<ServerBalanceSheetData | null>(null);
  const [serverPrevData, setServerPrevData] = useState<ServerBalanceSheetData | null>(null);
  const [isServerAuthoritative, setIsServerAuthoritative] = useState(false);
  const [serverFailed, setServerFailed] = useState(false);
  const browserFigures = useBrowserProvenance(STATEMENT_COLLECTIONS, serverFailed);
  const reportGen = useRef(0);

  // N-08: accrual (as posted) or cash (without trade receivables and payables; from the server only)
  const [basis, setBasis] = useState<'accrual' | 'cash'>('accrual');
  const loadServerReport = useCallback(async () => {
    try {
      const gen = ++reportGen.current;
      const res = await fetchBalanceSheet(asOfDate, basis === 'cash' ? 'cash' : undefined);
      // BUG-02: a failed or late answer never leaves another period's figures on screen
      if (gen !== reportGen.current) return;
      setServerData(res || null);
      setIsServerAuthoritative(Boolean(res));
      setServerFailed(!res);
      if (isComparative) {
        const prevRes = await fetchBalanceSheet(priorDate, basis === 'cash' ? 'cash' : undefined);
        if (gen !== reportGen.current) return;
        setServerPrevData(prevRes || null);
      }
    } catch {
      setIsServerAuthoritative(false);
      setServerFailed(true);
    }
  }, [fetchBalanceSheet, asOfDate, priorDate, isComparative, basis]);

  useEffect(() => {
    void Promise.resolve().then(loadServerReport);
  }, [loadServerReport]);

  const toggleSort = (field: 'code' | 'name' | 'balance') => {
    if (sortBy === field) {
      setSortDir(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(field);
      setSortDir('asc');
    }
  };

  const workspaces = useAuthStore(s => s.workspaces);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const currentWorkspace = workspaces.find(w => w.id === currentWorkspaceId);
  const businessType = currentWorkspace?.businessType || 'generic';
  const fiscalStart = currentWorkspace?.fiscalYearStartMonth || 1;
  // the day of the month the fiscal year starts on (1 for most books), as the reports route reads it
  const fiscalStartDay = currentWorkspace?.fiscalYearStartDay || 1;
  const columnStartDate = pageStartDate && pageStartDate <= asOfDate ? pageStartDate : getFiscalYearBounds(asOfDate, fiscalStart, fiscalStartDay).startDate;
  const columnCompareStartDate = compareStartDate && compareStartDate <= priorDate ? compareStartDate : getFiscalYearBounds(priorDate, fiscalStart, fiscalStartDay).startDate;


  const labels = useMemo(() => {
    if (businessType === 'personal') {
      return {
        assetsLabel: t('balanceSheetView.personalWealthAssets'),
        assetsSub: t('balanceSheetView.grossLiquidInvestedPortfolio'),
        liabilitiesLabel: t('balanceSheetView.personalDebtsLiabilities'),
        liabilitiesSub: t('balanceSheetView.aggregatedHouseholdCreditDebt'),
        equityLabel: t('balanceSheetView.personalNetWorth'),
        equitySub: t('balanceSheetView.ownerCumulativeFinancialCapital'),
        retainedEarningsLabel: t('balanceSheetView.householdYtdNetSavings'),
        retainedEarningsSub: t('balanceSheetView.calculatedPeriodicSavingsDelta'),
        totalClaimsLabel: t('balanceSheetView.totalLiabilitiesNetWorth'),
        totalClaimsSub: t('balanceSheetView.combinedClaimsDynamicSum'),
        isBalancedSuccess: t('balanceSheetView.equilibriumConfirmed'),
        isBalancedDrift: t('balanceSheetView.discrepancyDetected')
      };
    } else if (businessType === 'nonprofit') {
      return {
        assetsLabel: t('balanceSheetView.charitableTrustFundAssets'),
        assetsSub: t('balanceSheetView.restrictedUnrestrictedResources'),
        liabilitiesLabel: t('balanceSheetView.institutionalDeferredLiabilities'),
        liabilitiesSub: t('balanceSheetView.operationalCommitmentsGrantsPayable'),
        equityLabel: t('balanceSheetView.charitableNetAssets'),
        equitySub: t('balanceSheetView.donorReservesAccumulatedFunds'),
        retainedEarningsLabel: t('balanceSheetView.ytdOperatingSurplusDeficit'),
        retainedEarningsSub: t('balanceSheetView.periodicPerformanceChange'),
        totalClaimsLabel: t('balanceSheetView.totalLiabilitiesNetAssets'),
        totalClaimsSub: t('balanceSheetView.aggregateClaimsAccountBalance'),
        isBalancedSuccess: t('balanceSheetView.fundBalanced'),
        isBalancedDrift: t('balanceSheetReport.balanceDriftDetected')
      };
    } else {
      return {
        assetsLabel: t('balanceSheetView.assets'),
        assetsSub: t('balanceSheetView.whatBusinessOwns'),
        liabilitiesLabel: t('balanceSheetView.liabilities'),
        liabilitiesSub: t('balanceSheetView.whatBusinessOwes'),
        equityLabel: t('balanceSheetView.ownerEquityCapital'),
        equitySub: t('balanceSheetView.capitalRetainedEarnings'),
        retainedEarningsLabel: t('balanceSheetView.retainedEarningsYtdNet'),
        retainedEarningsSub: t('balanceSheetView.profitDate'),
        totalClaimsLabel: t('balanceSheetView.totalEquityLiabilities'),
        totalClaimsSub: t('balanceSheetView.mustEqualTotalAssets'),
        isBalancedSuccess: t('balanceSheetView.balanced'),
        isBalancedDrift: t('balanceSheetReport.balanceDriftDetected')
      };
    }
  }, [businessType, t]);

  // L-123 step 3c: balances as of a day on or after the oldest loaded day read the server's sums through that day
  const serverOpening = useLedgerStore(state => state.serverOpening);
  const getPeriodBalances = useCallback((dateCutoff: string) => {
    const entries = balanceEntries(transactions, serverOpening, dateCutoff);
    const assets: { [id: string]: number } = {};
    const liabilities: { [id: string]: number } = {};
    const equity: { [id: string]: number } = {};
    const income: { [id: string]: number } = {};
    const expense: { [id: string]: number } = {};

    const accountMap = new Map<string, ChartAccount>();
    accounts.forEach(acc => {
      accountMap.set(acc.id, acc);
      accountMap.set(acc.name, acc);
    });
    
    // Initialize with account opening balances
    accounts.forEach(acc => {
      const initVal = acc.openingBalanceCents || 0;
      if (acc.type === 'asset') assets[acc.id] = initVal;
      else if (acc.type === 'liability') liabilities[acc.id] = initVal;
      else if (acc.type === 'equity') equity[acc.id] = initVal;
      else if (acc.type === 'income' || acc.type === 'revenue') income[acc.id] = initVal;
      else if (acc.type === 'expense' || acc.type === 'cost_of_goods') expense[acc.id] = initVal;
    });

    const orphanedLines: Array<{ accountId: string; transactionId?: string; date?: string; amountCents: number }> = [];

    // Sum transactions before or on cutoff date
    entries.forEach(tx => {
      if (!isPostable(tx) || !isTransactionInDateRange(tx, undefined, dateCutoff)) return;
      tx.lines?.forEach(line => {
        const id = line.accountId;
        const acc = accountMap.get(id) || (line.accountName ? accountMap.get(line.accountName) : undefined);
        if (!acc) {
          // the server's sum for an account not in the loaded chart is no entry to open
          if (tx.id === SERVER_OPENING_ENTRY_ID) return;
          orphanedLines.push({
            accountId: id || line.accountName || 'unknown',
            transactionId: tx.id,
            date: tx.date,
            amountCents: lineAmount(line, tx, baseCurrency)
          });
          return;
        }
        const accId = acc.id;
        
        const amt = lineAmount(line, tx, baseCurrency);
        const isDebitNature = acc.type === 'asset' || acc.type === 'expense' || acc.type === 'cost_of_goods';
        const delta = isDebitNature ? amt : -amt;

        if (acc.type === 'asset') assets[accId] = (assets[accId] || 0) + delta;
        else if (acc.type === 'liability') liabilities[accId] = (liabilities[accId] || 0) + delta;
        else if (acc.type === 'equity') equity[accId] = (equity[accId] || 0) + delta;
        else if (acc.type === 'income' || acc.type === 'revenue') income[accId] = (income[accId] || 0) + delta;
        else if (acc.type === 'expense' || acc.type === 'cost_of_goods') expense[accId] = (expense[accId] || 0) + delta;
      });
    });

    const totalAssets = Object.values(assets).reduce((sum, v) => sum + v, 0);
    const totalLiabilities = Object.values(liabilities).reduce((sum, v) => sum + v, 0);
    const totalEquity = Object.values(equity).reduce((sum, v) => sum + v, 0);
    const { netIncome } = calculateNetIncome(entries, accounts, "1970-01-01", dateCutoff, baseCurrency);

    const totalClaims = totalLiabilities + totalEquity + netIncome;

    // TB-6 (#2086): the profit of the fiscal year that holds the date is this year's Net Income; the rest of the
    // all-time figure is Retained Earnings. Said only when the entries reach back past the year's first day: a
    // server opening dated inside the year hides the part of it made before that day.
    const yearStart = getFiscalYearBounds(dateCutoff, fiscalStart, fiscalStartDay).startDate;
    const yearKnown = !serverOpening || serverOpening.asOf < yearStart;
    const thisYear = yearKnown ? calculateNetIncome(entries, accounts, yearStart, dateCutoff, baseCurrency).netIncome : undefined;

    return {
      assets,
      liabilities,
      equity,
      totalAssets,
      totalLiabilities,
      totalEquity,
      netIncome,
      ...(thisYear === undefined ? {} : { retainedEarnings: netIncome - thisYear, netIncomeThisYear: thisYear, fiscalYearStart: yearStart }),
      totalClaims,
      isBalanced: totalAssets === totalClaims,
      orphanedLines
    };
  }, [transactions, accounts, serverOpening, baseCurrency, fiscalStart, fiscalStartDay]);

  const localCalculation = useMemo(() => {
    const current = getPeriodBalances(asOfDate);
    const prev = isComparative ? getPeriodBalances(priorDate) : current;
    return { currentData: current, prevData: prev };
  }, [getPeriodBalances, asOfDate, priorDate, isComparative]);

  // on cash basis only the server's figures are shown (never the accrual figures computed here)
  const cashReady = basis === 'cash' && isServerAuthoritative && serverData?.basis === 'cash';
  const emptyBs: ServerBalanceSheetData = { assets: {}, liabilities: {}, equity: {}, totalAssets: 0, totalLiabilities: 0, totalEquity: 0, netIncome: 0, totalClaims: 0, isBalanced: true };
  const currentData: ServerBalanceSheetData = basis === 'cash' ? (cashReady ? serverData! : emptyBs) : isServerAuthoritative && serverData ? serverData : localCalculation.currentData;
  const prevData: ServerBalanceSheetData = basis === 'cash' ? currentData : isServerAuthoritative && serverPrevData ? serverPrevData : localCalculation.prevData;
  // AUD-10: the server's answer, or the figures worked out here; cash basis shows only the server's
  const provenance = basis === 'cash' ? (cashReady ? provenanceFromResponse(serverData) : null)
    : isServerAuthoritative && serverData ? provenanceFromResponse(serverData)
    : serverFailed || browserFigures.completeness !== 'complete' ? browserFigures : null;
  const chooseBasis = (next: 'accrual' | 'cash') => {
    setBasis(next);
    setServerData(null);
    setServerPrevData(null);
    setIsServerAuthoritative(false);
    setServerFailed(false);
    if (next === 'cash') { setColumnMode('total'); setShowPercent(false); setIsComparative(false); }
  };
  /** the entries behind a figure are those as posted, so on cash basis they are not listed */
  const openDrill = (target: { accountName: string; transactions: Transaction[]; explain?: ExplainRequest } | null) => {
    if (target && basis === 'cash') { toast.info(t('balanceSheetView.cashBasisEntriesBehindFigure')); return; }
    setDrillDownTarget(target);
  };

  const exportBalanceSheet = async () => {
    const columns = [
      { header: t('balanceSheetView.accountName'), key: 'name', width: 30 },
      { header: t('balanceSheetView.code'), key: 'code', width: 10 },
      { header: t('balanceSheetView.currentBalance'), key: 'balance', width: 20 },
      { header: isComparative ? t('balanceSheetView.priorBalance') : '', key: 'prior', width: 20 },
      { header: isComparative ? t('balanceSheetView.variance') : '', key: 'variance', width: 20 },
      { header: isComparative ? t('balanceSheetView.variance2') : '', key: 'variancePct', width: 15 },
    ];

    const titleRows = reportTitleRows(currentReportExportContext(
      'Balance Sheet Statement',
      `As of ${asOfDate}${isComparative ? ` · prior reference ${priorDate}` : ''}`,
      basis === 'cash' ? 'Cash' : 'Accrual',
    ));

    const rows: (Record<string, string | number | null> | string[])[] = [];
    const major = (cents: number) => minorToMajor(cents, baseCurrency);

    const pushSection = (title: string, type: 'asset' | 'liability' | 'equity', current: Record<string, number>, previous: Record<string, number>) => {
      rows.push([title.toUpperCase()]);
      accounts.filter(a => a.type === type).forEach(acc => rows.push(accountExportRow(
        acc,
        current[acc.id] || 0,
        isComparative ? previous[acc.id] || 0 : 0,
        isComparative,
        baseCurrency,
      )));
    };

    pushSection(labels.assetsLabel, 'asset', currentData.assets, prevData.assets);
    rows.push({
      name: t('balanceSheetReport.total', { assetsLabel: labels.assetsLabel }),
      balance: major(currentData.totalAssets),
      prior: isComparative ? major(prevData.totalAssets) : null
    });
    rows.push([]);

    pushSection(labels.liabilitiesLabel, 'liability', currentData.liabilities, prevData.liabilities);
    rows.push({
      name: t('balanceSheetView.total', { liabilitiesLabel: labels.liabilitiesLabel }),
      balance: major(currentData.totalLiabilities),
      prior: isComparative ? major(prevData.totalLiabilities) : null
    });
    rows.push([]);

    pushSection(labels.equityLabel, 'equity', currentData.equity, prevData.equity);

    // TB-6: Retained Earnings (earlier years) and this year's Net Income as two lines, as the screen shows them
    const earningsLines = balanceSheetEarningsRows({ current: currentData, prior: prevData, labels, words: t, asOfDate, comparative: isComparative })
      .map(row => ({ name: row.label, now: row.amount, before: row.prior }));
    for (const line of earningsLines) {
      const curRetEarn = line.now;
      const prvRetEarn = isComparative ? line.before : 0;
      const reVariance = curRetEarn - prvRetEarn;
      const reVariancePct = prvRetEarn !== 0 ? (reVariance / Math.abs(prvRetEarn)) * 100 : 0;
      rows.push({
        name: line.name,
        code: 'INC',
        balance: major(curRetEarn),
        prior: isComparative ? major(prvRetEarn) : null,
        variance: isComparative ? major(reVariance) : null,
        variancePct: isComparative && prvRetEarn !== 0 ? reVariancePct.toFixed(1) + '%' : null
      });
    }

    const earningsTotal = balanceSheetEarningsTotal(currentData);
    const priorEarningsTotal = isComparative ? earningsLines.reduce((sum, line) => sum + line.before, 0) : 0;
    rows.push({
      name: t('balanceSheetView.total2', { equityLabel: labels.equityLabel }),
      balance: major(currentData.totalEquity + earningsTotal),
      prior: isComparative ? major(prevData.totalEquity + priorEarningsTotal) : null
    });
    rows.push([]);
    rows.push({
      name: labels.totalClaimsLabel,
      balance: major(currentData.totalClaims),
      prior: isComparative ? major(prevData.totalClaims) : null
    });

    await exportToExcel(columns, rows, {
      sheetName: 'Balance Sheet',
      fileName: `Balance_Sheet_As_Of_${asOfDate}.xlsx`,
      titleRows
    });
  };

  const getVarianceAndPct = (curVal: number, prVal: number) => {
    const diff = curVal - prVal;
    const pct = prVal !== 0 ? (diff / Math.abs(prVal)) * 100 : null;
    return { diff, pct };
  };

  const folds = useMemo(() => opensFromServer(transactions, serverOpening, asOfDate), [transactions, serverOpening, asOfDate]);
  const serverAsOf = folds && basis === 'accrual' && !(isServerAuthoritative && serverData) ? serverOpening?.asOf || '' : '';
  return { serverAsOf, columnMode, setColumnMode, showPercent, setShowPercent, columnStartDate, columnCompareStartDate, accounts, formatCurrency, formId, transactions, asOfDate, setAsOfDate, isComparative, setIsComparative, priorDate, setPriorDate, sortBy, sortDir, drillDownTarget, setDrillDownTarget: openDrill, basis, chooseBasis, cashReady, provenance, loadingStates, isServerAuthoritative, loadServerReport, toggleSort, labels, currentData, prevData, exportBalanceSheet, getVarianceAndPct };
}

export type BalanceSheetModel = ReturnType<typeof useBalanceSheetModel>;

export default function BalanceSheetView(props: BalanceSheetViewProps) {
  const reportText = useReportText();
  const model = useBalanceSheetModel(props);
  // A-235: the balance sheet reads the entries and the chart of accounts
  const dataHealth = useScreenDataHealth(['transactions', 'accounts']);
  return (
    <>
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={reportText('r.this-report-lower', 'this report')} />
      <BalanceSheetReport {...model} />
    </>
  );
}
