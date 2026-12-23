import { fill, useReportText } from '../reporting/useReportText';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import type { Transaction } from '../../types';
import React, { useId, useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { TrendingUp, TrendingDown, FileSpreadsheet, Activity, Target, Zap, ArrowUp, ArrowDown } from 'lucide-react';
import { motion } from 'motion/react';
import { cn, getLocalDateISO, monthBoundsISO, formatCurrency } from '../../lib/utils';
import { toast } from 'sonner';
import { exportPlToExcel } from '../../lib/plExport';
import { isPostable, lineAmount, calculateNetIncome, isTransactionInDateRange } from '../../lib/txFilters';
import { resolveAccountRole } from '../../lib/accountUtils';
import { budgetPL } from '../../lib/budgetStatement';
import ReportNote from '../reporting/ReportNote';
import type { SavedBudget } from '../../lib/budgetActual';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { ReportLabelRefusal, useFinancialReporting } from '../../hooks/useFinancialReporting';
import { getComparePeriod } from '../../lib/fiscalCalendar';
import MonthNavigator from '../ui/MonthNavigator';
import { StatementColumns } from './StatementColumns';
import type { ReportColumnMode } from '../../lib/reportColumns';
import DrillDownModal, { type ExplainRequest } from '../layout/DrillDownModal';
import { accountGroupLayout, groupSubtotals, hasAccountGroups, toggleAccountGroup, visibleGroupRows } from '../../lib/accountGroups';
import { ProfitAndLossAccountRows } from './ProfitAndLossAccountRows';
import { scopeTransactionsToLabel, sharedLabelRefusal } from '../../lib/reportLabelScope';
import { formatLabelExpression, singleLabelExpression } from '../../lib/labelExpression';
import { ReportProvenanceNote } from '../reporting/ReportProvenanceNote';
import { STATEMENT_COLLECTIONS, useBrowserProvenance } from '../../hooks/useBrowserProvenance';
import { provenanceFromResponse } from '../../lib/reportProvenance';
import ReportEmptyState from '../reporting/ReportEmptyState';
import ReportPeriodHeading from '../reporting/ReportPeriodHeading';
import { GroupViewLink } from '../reporting/GroupViewLink';
import { statementTotalDrill, type StatementTotal } from '../../lib/statementDrill';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { BudgetComparisonNotice } from './BudgetComparisonNotice';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { buildStatementChange } from '../../lib/statementChange';
import StatementChangePanel from '../reporting/StatementChangePanel';
import ProfitAndLossTrend from './ProfitAndLossTrend';
import { plExtraLabelKinds, plLabelFilterFromParams, withPlLabelParams } from '../../lib/labelBreakdown';
import { statementsWords } from '../../locales/areas/statements';
import { useArea } from '../../locales/useArea';

/** A P&L line as the report holds it; `parentId` is only for account groups (K-14). */
interface PLAccount { name: string; code?: string; balance: number; parentId?: string }
/** A P&L line with its own id, the shape the account-group helpers want. */
interface PLRow { id: string; name: string; code?: string; type: string; parentId?: string; balance: number }
interface PLData {
  income: { total: number; accounts: Record<string, PLAccount> };
  cogs: { total: number; accounts: Record<string, PLAccount> };
  expense: { total: number; accounts: Record<string, PLAccount> };
  grossProfit: number;
  netIncome: number;
  orphanedLines?: Array<{ accountId: string; transactionId?: string; date?: string; amountCents: number }>;
  /** N-08: present on the server's cash-basis answer */
  basis?: 'cash';
  /** entries on receivables or payables without cash, left out on cash basis */
  leftOut?: number;
  /** RCC-1: present when the server applied a label filter: the filter in words, and what kind of figure it is */
  labelScope?: { expression: string; description: string; completeness: string; note: string };
}

interface ProfitAndLossViewProps {
  workspaceId?: string;
  /** Period and comparison chosen on the Reports page; the view follows them when given. */
  startDate?: string;
  endDate?: string;
  compareStartDate?: string;
  compareEndDate?: string;
}

/** Writes the P&L's label filter into the address (or removes it), keeping every other parameter. */
function replacePlLabelParams(filter: { dimensionId: string; value: string } | null): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  const query = withPlLabelParams(url.searchParams, filter).toString();
  const next = `${url.pathname}${query ? `?${query}` : ''}${url.hash}`;
  if (next !== `${url.pathname}${url.search}${url.hash}`) window.history.replaceState(window.history.state, '', next);
}

const ProfitAndLossView: React.FC<ProfitAndLossViewProps> = ({ startDate, endDate, compareStartDate, compareEndDate }) => {
  const words = useArea(statementsWords);
  const reportText = useReportText();
  // A-235: the P&L reads the entries and the chart of accounts
  const dataHealth = useScreenDataHealth(['transactions', 'accounts']);
  const formId = useId();
  const [columnMode, setColumnMode] = useState<ReportColumnMode>('total');
  const [showPercent, setShowPercent] = useState(false);
  const allTransactions = useLedgerStore(s => s.transactions);
  // AU-2: an optional label (e.g. location = Tel Aviv); only the lines carrying it count
  // D-56: a link from the label breakdown chart opens the P&L already filtered to one value
  const [linkedLabel] = useState(() => (typeof window === 'undefined' ? null : plLabelFilterFromParams(new URLSearchParams(window.location.search))));
  const [labelDimension, setLabelDimension] = useState(linkedLabel?.dimensionId || '');
  const [labelValue, setLabelValue] = useState(linkedLabel?.value || '');
  const labelFilter = useMemo(() => (labelDimension && labelValue.trim() ? { dimensionId: labelDimension, value: labelValue.trim() } : null), [labelDimension, labelValue]);
  // the address follows the filter, so a reload or a shared link shows the statement on screen (Codex on #1170); the
  // keys go when the P&L closes, as a filter set here never outlived the page before
  useEffect(() => { replacePlLabelParams(labelFilter); }, [labelFilter]);
  // RCC-1: the server computes the labelled statement too (on both bases), so the screen, the export, Flo and
  // the API give one figure; the browser's own labelled figures are only a fallback when the server is not reached
  const labelsText = useMemo(() => {
    const expr = singleLabelExpression(labelFilter);
    return expr ? formatLabelExpression(expr) : '';
  }, [labelFilter]);
  useEffect(() => () => replacePlLabelParams(null), []);
  // the workspace's own label kinds beside the four built in, and a linked kind that is neither (labelBreakdown.ts)
  const workspaceDimensions = useAuthStore(state => state.getCurrentWorkspace()?.dimensions);
  const extraLabelKinds = useMemo(() => plExtraLabelKinds(workspaceDimensions, labelDimension), [workspaceDimensions, labelDimension]);
  // EU-E4: the same scoping every report with a label filter uses (src/lib/reportLabelScope.ts)
  // the workspace's label values, so a name and its aliases are one value here as on the label breakdown chart (Codex on #1170)
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const workspaceCurrency = useAuthStore(state => state.getCurrentWorkspace()?.currency);
  const transactions = useMemo(() => (!labelFilter || !Array.isArray(allTransactions) ? allTransactions : scopeTransactionsToLabel(allTransactions, labelFilter, dimensionNodes || [], workspaceCurrency)), [allTransactions, labelFilter, dimensionNodes, workspaceCurrency]);
  const accounts = useLedgerStore(s => s.accounts);
  useLedgerCollections('budgets'); // R-2: "compare to budget"
  const budgets = useLedgerStore(s => s.budgets);
  const [compareTo, setCompareTo] = useState<'previous' | 'budget'>('previous');
  const [dateRange, setDateRange] = usePageSyncedState(
    JSON.stringify([startDate, endDate]), startDate && endDate ? { start: startDate, end: endDate } : undefined,
    () => ({ start: monthBoundsISO(getLocalDateISO()).start, end: getLocalDateISO() }));
  const [isComparative, setIsComparative] = usePageSyncedState(
    JSON.stringify([startDate, compareStartDate]), startDate ? Boolean(compareStartDate) : undefined, false);
  const columnsActive = columnMode !== 'total' || showPercent || isComparative;
  const [sortBy, setSortBy] = useState<'code' | 'name' | 'balance'>('balance');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [drillDownTarget, setDrillDownTarget] = useState<{ accountName: string; transactions: Transaction[]; explain?: ExplainRequest } | null>(null);
  // N-08: accrual (as posted) or cash (invoices and bills when paid, from the server only)
  const [basis, setBasis] = useState<'accrual' | 'cash'>('accrual');
  // R-7: "why did net profit change?" — the accounts behind the difference, and their entries
  const [showChange, setShowChange] = useState(false);

  const { fetchPL, loadingStates } = useFinancialReporting();
  const [serverData, setServerData] = useState<PLData | null>(null);
  const [serverPrevData, setServerPrevData] = useState<PLData | null>(null);
  const [isServerAuthoritative, setIsServerAuthoritative] = useState(false);
  /** the label filter the server's answer on screen was computed with ('' for none) */
  const [serverLabels, setServerLabels] = useState<string | null>(null);
  const [serverFailed, setServerFailed] = useState(false);
  /** RCC-1 (Codex P1 on #1349): the server's reason for refusing a label filter, and the filter it refused */
  const [refusal, setRefusal] = useState<{ labels: string; message: string } | null>(null);
  const browserFigures = useBrowserProvenance(STATEMENT_COLLECTIONS, serverFailed);
  const reportGen = useRef(0);

  // Follow the Reports page period and comparison

  // Comparison period: the page's choice, else the calendar period just before (the month before
  // March is February, not the same number of days)
  const prevRange = useMemo(() => {
    if (compareStartDate && compareEndDate) return { start: compareStartDate, end: compareEndDate };
    const prev = getComparePeriod(dateRange.start, dateRange.end, 'previous');
    return { start: prev?.startDate || dateRange.start, end: prev?.endDate || dateRange.end };
  }, [compareStartDate, compareEndDate, dateRange.start, dateRange.end]);
  // the offline check reads only the periods shown (and the comparison): an entry outside them cannot change this P&L
  const localRefusal = useMemo(() => sharedLabelRefusal(allTransactions || [], labelFilter, dimensionNodes || [], isComparative ? [dateRange, prevRange] : [dateRange]), [allTransactions, labelFilter, dimensionNodes, isComparative, dateRange, prevRange]);

  const loadServerReport = useCallback(async () => {
    const gen = ++reportGen.current;
    try {
      const cashBasis = basis === 'cash' ? 'cash' as const : undefined;
      // RCC-1 (Codex on #1349): the period and its comparison are asked together and published together, so a slow
      // comparison never leaves the previous filter's figures beside this filter's (a failed comparison is none)
      const [res, prevRes] = await Promise.all([
        fetchPL(dateRange.start, dateRange.end, cashBasis, labelsText || undefined),
        isComparative ? fetchPL(prevRange.start, prevRange.end, cashBasis, labelsText || undefined).catch(e => { if (e instanceof ReportLabelRefusal) throw e; return null; }) : Promise.resolve(null),
      ]);
      // BUG-02: a failed or late answer never leaves another period's figures on screen
      if (gen !== reportGen.current) return;
      setServerData(res || null);
      setServerPrevData(prevRes || null);
      setServerLabels(res ? labelsText : null);
      setIsServerAuthoritative(Boolean(res));
      setServerFailed(!res);
      setRefusal(null);
    } catch (e) {
      // an older request's failure or refusal changes nothing (Codex P1 on #1349: it unset a newer answer); a refused
      // filter is the answer: its reason is shown, and no figure from here takes its place
      if (gen !== reportGen.current) return;
      if (e instanceof ReportLabelRefusal) { setServerData(null); setServerPrevData(null); setRefusal({ labels: labelsText, message: e.message }); }
      setIsServerAuthoritative(false);
      setServerFailed(!(e instanceof ReportLabelRefusal));
    }
  }, [fetchPL, dateRange.start, dateRange.end, isComparative, prevRange, basis, labelsText]);

  useEffect(() => {
    void Promise.resolve().then(loadServerReport);
  }, [loadServerReport]);

  const toggleSort = (field: 'code' | 'name' | 'balance') => {
    if (sortBy === field) {
      setSortDir(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(field);
      setSortDir('desc');
    }
  };

  const workspaces = useAuthStore(s => s.workspaces);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const currentWorkspace = workspaces.find(w => w.id === currentWorkspaceId);
  const businessType = currentWorkspace?.businessType || 'generic';

  const labels = useMemo(() => {
    if (businessType === 'personal') {
      return {
        title: reportText('r.income-expenditures-household', 'Income & Expenditures (Household)'),
        inflowLabel: words('profitAndLossView.householdInflows'),
        inflowSub: words('profitAndLossView.generatingIncome'),
        outflowLabel: words('profitAndLossView.livingExpenditures'),
        outflowSub: words('profitAndLossView.householdCostAbsorption'),
        netLabel: words('profitAndLossView.householdNetSavings'),
        netSub: words('profitAndLossView.netPerformanceSummary'),
        revenueStreams: words('profitAndLossView.inflowCategories'),
        expenseClusters: words('profitAndLossView.outflowCategories'),
        netChangeTitle: words('profitAndLossView.householdSavingsPotential'),
        exportName: "Household_Income_Statement"
      };
    } else if (businessType === 'nonprofit') {
      return {
        title: reportText('r.statement-of-activities', 'Statement of Activities'),
        inflowLabel: words('profitAndLossView.fundraisingProgramRevenues'),
        inflowSub: words('profitAndLossView.publicContributionInflows'),
        outflowLabel: words('ownerLens.operatingExpenditures'),
        outflowSub: words('profitAndLossView.programServicesAbsorption'),
        netLabel: words('profitAndLossView.changeNetAssets'),
        netSub: words('profitAndLossView.netSurplusSummary'),
        revenueStreams: words('profitAndLossView.publicRevenuesGrants'),
        expenseClusters: words('profitAndLossView.functionalProgramExpenditures'),
        netChangeTitle: words('profitAndLossView.netReserveSurplus'),
        exportName: "Statement_of_Activities"
      };
    } else {
      return {
        title: reportText('r.profit-loss-statement', 'Profit & Loss Statement'),
        inflowLabel: words('profitAndLossView.income'),
        inflowSub: words('profitAndLossView.totalIncome'),
        outflowLabel: words('profitAndLossView.expenses'),
        outflowSub: words('profitAndLossView.totalExpenses'),
        netLabel: words('profitAndLossView.netProfit'),
        netSub: words('profitAndLossView.incomeLessExpenses'),
        revenueStreams: words('profitAndLossView.income'),
        expenseClusters: words('profitAndLossView.expenses'),
        netChangeTitle: words('profitAndLossView.netProfit'),
        exportName: "Profit_and_Loss_Statement"
      };
    }
  }, [businessType, reportText, words]);

  const localCalculation = useMemo(() => {
    const defaultData: PLData = {
      income: { total: 0, accounts: {} },
      cogs: { total: 0, accounts: {} },
      expense: { total: 0, accounts: {} },
      grossProfit: 0,
      netIncome: 0
    };
    if (!Array.isArray(transactions) || !Array.isArray(accounts)) return { data: defaultData, prevData: defaultData };

    const calculatePeriod = (start: string, end: string) => {
      const pl: PLData = {
        income: { total: 0, accounts: {} },
        cogs: { total: 0, accounts: {} },
        expense: { total: 0, accounts: {} },
        grossProfit: 0,
        netIncome: 0
      };

      const accountMap = new Map();
      for (let i = 0; i < accounts.length; i++) accountMap.set(accounts[i].id, accounts[i]);

      const filtered = transactions.filter(t => isPostable(t) && isTransactionInDateRange(t, start, end));

      for (let i = 0; i < filtered.length; i++) {
        const t = filtered[i];
        const lines = t.lines || [];
        for (let j = 0; j < lines.length; j++) {
          const l = lines[j];
          const amt = lineAmount(l, t, workspaceCurrency);
          const acc = accountMap.get(l.accountId);
          if (!acc) {
            pl.orphanedLines = pl.orphanedLines || [];
            pl.orphanedLines.push({ accountId: l.accountId, transactionId: t.id, date: t.date, amountCents: amt });
            continue;
          }

          const isCogs = acc.type === 'cost_of_goods' || acc.category === 'COGS' || acc.category === 'Direct Costs' || resolveAccountRole(acc) === 'cogs';

          if (acc.type === 'income' || acc.type === 'revenue') {
            const amount = -amt;
            pl.income.total += amount;
            if (!pl.income.accounts[acc.id]) {
              pl.income.accounts[acc.id] = { name: acc.name, code: acc.code, balance: 0, parentId: acc.parentId };
            }
            pl.income.accounts[acc.id].balance += amount;
          } else if (isCogs) {
            const amount = amt;
            pl.cogs.total += amount;
            if (!pl.cogs.accounts[acc.id]) {
              pl.cogs.accounts[acc.id] = { name: acc.name, code: acc.code, balance: 0, parentId: acc.parentId };
            }
            pl.cogs.accounts[acc.id].balance += amount;
          } else if (acc.type === 'expense') {
            const amount = amt;
            pl.expense.total += amount;
            if (!pl.expense.accounts[acc.id]) {
              pl.expense.accounts[acc.id] = { name: acc.name, code: acc.code, balance: 0, parentId: acc.parentId };
            }
            pl.expense.accounts[acc.id].balance += amount;
          }
        }
      }

      const totals = calculateNetIncome(transactions, accounts, start, end, workspaceCurrency);
      pl.grossProfit = totals.grossProfit;
      pl.netIncome = totals.netIncome;
      pl.income.total = totals.income;
      pl.cogs.total = totals.cogs;
      pl.expense.total = totals.expense;
      return pl;
    };

    const currentPl = calculatePeriod(dateRange.start, dateRange.end);
    let prevPl = defaultData;
    
    if (isComparative) {
      prevPl = calculatePeriod(prevRange.start, prevRange.end);
    }

    return { data: currentPl, prevData: prevPl };
  }, [transactions, accounts, dateRange, isComparative, prevRange, workspaceCurrency]);

  // on cash basis only the server's figures are shown (never the accrual figures computed here)
  // RCC-1: only an answer computed with the label filter on screen is shown (never the whole company under a label)
  const serverMatches = isServerAuthoritative && serverLabels === labelsText && (labelsText === '') === !serverData?.labelScope;
  const cashReady = basis === 'cash' && serverMatches && serverData?.basis === 'cash';
  const emptyPl: PLData = { income: { total: 0, accounts: {} }, cogs: { total: 0, accounts: {} }, expense: { total: 0, accounts: {} }, grossProfit: 0, netIncome: 0 };
  const useServer = serverMatches;
  const refused = labelsText ? (refusal?.labels === labelsText ? refusal.message : useServer ? null : localRefusal) : null;
  const data = refused ? emptyPl : basis === 'cash' ? (cashReady ? serverData! : emptyPl) : useServer && serverData ? serverData : localCalculation.data;
  // AUD-10: the server's answer, or the figures worked out here; cash basis shows only the server's
  const provenance = refused ? null : basis === 'cash'
    ? (cashReady ? provenanceFromResponse(serverData) : null)
    : useServer && serverData ? provenanceFromResponse(serverData)
    : serverFailed || browserFigures.completeness !== 'complete' ? browserFigures : null;
  const vsBudget = isComparative && compareTo === 'budget' && basis === 'accrual';
  const budgetData = useMemo(() => budgetPL(budgets as SavedBudget[], accounts, dateRange.start, dateRange.end), [budgets, accounts, dateRange.start, dateRange.end]);
  // the comparison's own answer must carry the same filter as the period's (never the whole company beside a label)
  const prevMatches = Boolean(serverPrevData) && (labelsText === '') === !serverPrevData?.labelScope;
  const prevData = refused ? emptyPl : vsBudget ? budgetData : basis === 'cash' ? (cashReady && prevMatches && serverPrevData?.basis === 'cash' ? serverPrevData : emptyPl) : useServer && prevMatches && serverPrevData ? serverPrevData : localCalculation.prevData;
  // R-7: what moved net profit, from the report's own account figures — nothing is recalculated here.
  // Cash basis keeps only one total from the server, so the change is not offered there.
  const netProfitChange = useMemo(() => buildStatementChange(
    { income: data.income?.accounts, cogs: data.cogs?.accounts, expense: data.expense?.accounts },
    { income: prevData.income?.accounts, cogs: prevData.cogs?.accounts, expense: prevData.expense?.accounts },
    { signs: { income: 1, cogs: -1, expense: -1 } },
  ), [data, prevData]);
  const chooseBasis = (next: 'accrual' | 'cash') => {
    setBasis(next);
    setServerData(null);
    setServerPrevData(null);
    setIsServerAuthoritative(false);
    setServerFailed(false);
    // the period columns are read from the entries as posted: on cash basis the one total is shown
    if (next === 'cash') { setColumnMode('total'); setShowPercent(false); setIsComparative(false); }
  };
  /** the entries behind a figure are those as posted, so on cash basis they are not listed */
  const drill = (target: { accountName: string; transactions: Transaction[]; explain?: ExplainRequest }) => {
    if (basis === 'cash') { toast.info(words('balanceSheetView.cashBasisEntriesBehindFigure')); return; }
    setDrillDownTarget(target);
  };

  // C-95: every total opens the entries it is made of — the same posted entries the figure covers,
  // explained by the server, with the figure on screen passed through so a partial list is said so.
  const drillTotal = (total: StatementTotal) => {
    const target = statementTotalDrill(total, transactions);
    if (target) drill(target);
  };
  const sectionIds = (section?: { accounts?: Record<string, unknown> }) => Object.keys(section?.accounts || {});
  const totalCell = "mt-3 self-start min-h-11 px-1 text-xs font-bold uppercase tracking-wider underline decoration-dotted underline-offset-2 hover:text-[var(--brass-text)] focus-visible:text-[var(--focus)]";

  // Account groups (K-14): the same P&L lines, a group's children indented under their parent with
  // a subtotal under them. A group starts open and no figure here is the report's own total.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const groupedSection = (entries: Record<string, PLAccount> | undefined, type: string) => {
    const members: PLRow[] = Object.entries(entries || {}).map(([id, account]) => ({
      id, name: account.name, code: account.code, type, parentId: account.parentId, balance: account.balance || 0,
    }));
    const compare = (a: PLRow, b: PLRow) => {
      const comp = sortBy === 'code' ? (a.code || '').localeCompare(b.code || '')
        : sortBy === 'name' ? (a.name || '').localeCompare(b.name || '')
        : (a.balance || 0) - (b.balance || 0);
      return sortDir === 'asc' ? comp : -comp;
    };
    return {
      rows: visibleGroupRows(accountGroupLayout(members, compare), collapsedGroups),
      subtotals: groupSubtotals(members, member => ({ amount: member.balance })),
      // a hierarchy needs one column, so the two-column cards stay for a chart without groups
      grouped: hasAccountGroups(members),
    };
  };
  const incomeGroups = groupedSection(data?.income?.accounts, 'income');
  const expenseGroups = groupedSection(data?.expense?.accounts, 'expense');

  // RCC-1: the file names the label filter its figures carry
  const labelScopeWords = useServer ? serverData?.labelScope?.description : labelFilter ? words('profitAndLossView.is', { dimensionId: labelFilter.dimensionId, value: labelFilter.value }) : undefined;
  const exportToExcel = () => exportPlToExcel({ data, prevData, isComparative, compareLabel: vsBudget ? 'Budget' : undefined, labels, start: dateRange.start, end: dateRange.end, cash: basis === 'cash', ...(labelScopeWords ? { labelScope: labelScopeWords } : {}) });

  if (!data) return null;

  return (
    <div className="space-y-6">
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={reportText('r.this-report-lower', 'this report')} />
      {/* AUD-10: where these figures come from */}
      <ReportProvenanceNote id="pl-statement-provenance" provenance={provenance} onRefresh={loadServerReport} busy={loadingStates.pl} />

      {/* Period navigation/actions and aligned report filters. */}
      {/* A-220: the period these figures cover, written the way the reader's locale writes dates */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ReportPeriodHeading
          className="text-sm font-medium text-[var(--muted)] tabular-nums"
          startDate={dateRange.start}
          endDate={dateRange.end}
        />
        {/* Z-20: the same period across a group of books */}
        <GroupViewLink startDate={dateRange.start} endDate={dateRange.end} basis={basis} labelFiltered={Boolean(labelFilter)} />
      </div>

      <div data-testid="report-controls" role="region" aria-label={reportText('r.report-filters', 'Report filters')} className="p-4 sm:p-5 bg-[var(--surface)] border border-[var(--line)]/80 rounded-xl shadow-3xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <MonthNavigator 
            className="[&_button]:min-h-11 [&_button]:min-w-11 [&_button]:text-[var(--text)]"
            currentDate={dateRange.start} 
            onMonthChange={({ start, end }) => setDateRange({ start, end })} 
          />
          {(basis === 'cash' || !columnsActive) && !refused && <button data-report-primary-action
          onClick={exportToExcel}
          className="flex min-h-11 items-center justify-center gap-2 px-4 py-2 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-lg font-bold uppercase text-xs tracking-wider hover:brightness-95 transition-all shadow-sm active:scale-95 group/btn w-full sm:w-auto cursor-pointer"
         aria-label={reportText('r.export-to-excel', 'Export to Excel')}>
          <FileSpreadsheet aria-hidden="true" size={13} className="text-[var(--pos)] group-hover/btn:text-[var(--pos)] transition-colors shrink-0" />
          <span>{reportText('r.export-to-excel', 'Export to Excel')}</span>
        </button>}
        </div>
        <div data-testid="report-filter-grid" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(276px,2fr)_minmax(104px,1fr)_minmax(146px,1.2fr)_minmax(126px,1fr)] gap-2 items-start">
          <div data-filter-group className="flex min-w-0 flex-col gap-1 text-xs font-bold text-[var(--text)]">
            <span>{reportText('r.period', 'Period')}</span>
            <div className="grid grid-cols-2 gap-2">
              <input aria-label={reportText('r.reporting-period-start-date', 'Reporting period start date')} type="date" value={dateRange.start} onChange={(e) => setDateRange(prev => ({ ...prev, start: e.target.value }))} className="input-field bg-[var(--ink)] min-h-11 min-w-0 w-full border border-[var(--line)] text-xs font-semibold px-2 py-1 rounded-md focus-visible:ring-2 focus-visible:ring-[var(--focus)] outline-none text-[var(--text)] normal-case tracking-normal" />
              <input aria-label={reportText('r.reporting-period-end-date', 'Reporting period end date')} type="date" value={dateRange.end} onChange={(e) => setDateRange(prev => ({ ...prev, end: e.target.value }))} className="input-field bg-[var(--ink)] min-h-11 min-w-0 w-full border border-[var(--line)] text-xs font-semibold px-2 py-1 rounded-md focus-visible:ring-2 focus-visible:ring-[var(--focus)] outline-none text-[var(--text)] normal-case tracking-normal" />
            </div>
          </div>
          <div data-filter-group className="flex min-w-0 flex-col gap-1 text-xs font-bold text-[var(--text)]">
            <label htmlFor={`${formId}-label-kind`}>{reportText('r.label', 'Label')}</label>
            <select id={`${formId}-label-kind`} aria-label={reportText('r.label-kind', 'Label kind')} value={labelDimension} onChange={e => setLabelDimension(e.target.value)} className="input-field bg-[var(--ink)] min-h-11 min-w-0 w-full border border-[var(--line)] text-xs font-semibold px-2 py-1 rounded-md focus-visible:ring-2 focus-visible:ring-[var(--focus)] outline-none text-[var(--text)] normal-case tracking-normal">
              <option value="">{reportText('r.all', 'All')}</option><option value="location">{reportText('r.location', 'Location')}</option><option value="class">{reportText('r.class', 'Class')}</option><option value="project">{reportText('r.project', 'Project')}</option><option value="department">{reportText('r.department', 'Department')}</option>{extraLabelKinds.map(kind => <option key={kind.id} value={kind.id}>{kind.name}</option>)}
            </select>
            {labelDimension && <><label htmlFor={`${formId}-label-value`}>{reportText('r.label-value', 'Label value')}</label><input id={`${formId}-label-value`} aria-label={reportText('r.label-value', 'Label value')} value={labelValue} onChange={e => setLabelValue(e.target.value)} placeholder={reportText('r.e-g-tel-aviv', 'e.g. Tel Aviv')} className="input-field bg-[var(--ink)] min-h-11 min-w-0 w-full border border-[var(--line)] text-xs font-semibold px-2 py-1 rounded-md focus-visible:ring-2 focus-visible:ring-[var(--focus)] outline-none text-[var(--text)] normal-case tracking-normal" /></>}
          </div>
          <label data-filter-group className="flex min-w-0 flex-col gap-1 text-xs font-bold text-[var(--text)]">{reportText('r.basis', 'Basis')}
            <select aria-label={reportText('r.basis', 'Basis')} value={basis} onChange={e => chooseBasis(e.target.value === 'cash' ? 'cash' : 'accrual')} className="input-field bg-[var(--ink)] min-h-11 min-w-0 w-full border border-[var(--line)] text-xs font-semibold px-2 py-1 rounded-md focus-visible:ring-2 focus-visible:ring-[var(--focus)] outline-none text-[var(--text)] normal-case tracking-normal">
              <option value="accrual">{reportText('r.accrual-as-posted', 'Accrual (as posted)')}</option><option value="cash">{reportText('r.cash-when-paid', 'Cash (when paid)')}</option>
            </select>
          </label>
          <div data-filter-group className="flex min-w-0 flex-col gap-1 text-xs font-bold text-[var(--text)]">
            <span>{reportText('r.comparison', 'Comparison')}</span>
            <label htmlFor={`${formId}-comparative`} aria-label={reportText('r.comparative-mode-sp', 'Comparative Mode')} className="flex min-h-11 items-center gap-2 cursor-pointer rounded focus-within:outline focus-within:outline-2 focus-within:outline-[var(--focus)]">
              <input id={`${formId}-comparative`} type="checkbox" className="sr-only" checked={isComparative} disabled={basis === 'cash'} onChange={(e) => setIsComparative(e.target.checked)} />
              <span aria-hidden="true" className={cn("w-8 h-4 shrink-0 rounded-full flex items-center p-0.5", isComparative ? "bg-[var(--brass)]" : "bg-[var(--elevated)]")}>
                <span className={cn("w-3 h-3 bg-[var(--surface)] rounded-full shadow-sm", isComparative ? "translate-x-4 rtl:-translate-x-4" : "translate-x-0")} />
              </span>
              <span className="text-xs text-[var(--text)]">{compareTo === 'budget' ? reportText('r.budget', 'Budget') : reportText('r.prior-period-b', 'Prior period')}</span>
            </label>
            {isComparative && basis === 'accrual' && (
              <select aria-label={reportText('r.compare-to', 'Compare to')} value={compareTo} onChange={e => setCompareTo(e.target.value === 'budget' ? 'budget' : 'previous')} className="input-field bg-[var(--ink)] min-h-11 min-w-0 w-full border border-[var(--line)] text-xs font-semibold px-2 py-1 rounded-md focus-visible:ring-2 focus-visible:ring-[var(--focus)] outline-none text-[var(--text)] normal-case tracking-normal">
                <option value="previous">{reportText('r.previous-period', 'Previous period')}</option><option value="budget">{reportText('r.budget', 'Budget')}</option>
              </select>
            )}
            {isComparative && basis === 'accrual' && compareTo === 'previous' && (
              <button
                type="button"
                onClick={() => setShowChange(v => !v)}
                aria-expanded={showChange}
                className="min-h-11 rounded-lg border border-[var(--line)] px-3 text-xs font-bold text-[var(--text)] underline decoration-dotted underline-offset-2 hover:text-[var(--brass-text)]"
              >
                {reportText('r.why-did-net-profit-change', 'Why did net profit change?')}
              </button>
            )}
          </div>
        </div>
      </div>

      {incomeGroups.rows.length === 0 && expenseGroups.rows.length === 0 && Object.keys(data.cogs?.accounts || {}).length === 0 && (
        <ReportEmptyState title={reportText('r.no-report-rows-in-this-period', 'No report rows in this period')} description={reportText('r.add-an-entry-clear-any-label-filter-or-choose-an', 'Add an entry, clear any label filter, or choose another period.')} />
      )}

      {/* KPI Matrix */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <motion.div 
          initial={{ y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-[var(--surface)] p-5 rounded-xl border border-[var(--line)]/80 shadow-3xs relative overflow-hidden group hover:border-[var(--line)] transition-all flex flex-col justify-between"
        >
           <div className="absolute -top-3 -right-3 p-3 opacity-[0.015] group-hover:rotate-6 transition-transform text-[var(--text)]">
             <TrendingUp aria-hidden="true" size={80} />
           </div>
          <div>
            <p className="text-xs font-bold text-[var(--muted)] mb-2 uppercase tracking-wider">{labels.inflowLabel}</p>
            <p className="text-xl font-black text-[var(--text)] leading-none mb-3 tabular-nums font-mono"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(data.income?.total || 0)}</bdi></p>
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex items-center gap-1 text-[var(--pos)] bg-[var(--pos)]/10 px-2.5 py-0.5 rounded-lg text-xs font-bold uppercase tracking-wider w-fit">
              <Activity aria-hidden="true" size={10} className="animate-pulse" />
              {labels.inflowSub}
            </div>
            {isComparative && prevData.income?.total !== 0 && (
               <span className={cn(
                 "text-xs font-bold", 
                 (data.income?.total || 0) >= prevData.income?.total ? "text-[var(--pos)]" : "text-[var(--neg)]"
               )}>
                 {(((data.income?.total || 0) - prevData.income.total) / Math.abs(prevData.income.total) * 100).toFixed(1)}{reportText('r.vs', '% vs ')}{vsBudget ? reportText('r.budget', 'Budget') : reportText('r.prior', 'Prior')}
               </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => drillTotal({ name: labels.inflowLabel, accountIds: sectionIds(data.income), expectedCents: data.income?.total || 0, sign: -1, startDate: dateRange.start, endDate: dateRange.end, ...(labelFilter ? { labelFilter } : {}) })}
            aria-label={fill(reportText('r.see-entries-behind', 'See the entries behind {what}'), { what: labels.inflowLabel })}
            className={totalCell}
          >{reportText('r.entries', 'Entries')}</button>
        </motion.div>

        <motion.div 
          initial={{ y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.05 }}
          className="bg-[var(--surface)] p-5 rounded-xl border border-[var(--line)]/80 shadow-3xs relative overflow-hidden group hover:border-[var(--line)] transition-all flex flex-col justify-between"
        >
          <div className="absolute -top-3 -right-3 p-3 opacity-[0.015] group-hover:-rotate-6 transition-transform text-[var(--text)]">
              <TrendingDown aria-hidden="true" size={80} />
           </div>
          <div>
            <p className="text-xs font-bold text-[var(--muted)] mb-2 uppercase tracking-wider">{labels.outflowLabel}</p>
            <p className="text-xl font-black text-[var(--text)] leading-none mb-3 tabular-nums font-mono"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(data.expense?.total || 0)}</bdi></p>
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex items-center gap-1 text-[var(--neg)] bg-[var(--neg)]/10 px-2.5 py-0.5 rounded-lg text-xs font-bold uppercase tracking-wider w-fit">
              <Zap aria-hidden="true" size={10} />
              {labels.outflowSub}
            </div>
            {isComparative && prevData.expense?.total !== 0 && (
               <span className={cn(
                 "text-xs font-bold", 
                 (data.expense?.total || 0) <= prevData.expense?.total ? "text-[var(--pos)]" : "text-[var(--neg)]"
               )}>
                 {(((data.expense?.total || 0) - prevData.expense.total) / Math.abs(prevData.expense.total) * 100).toFixed(1)}{reportText('r.vs', '% vs ')}{vsBudget ? reportText('r.budget', 'Budget') : reportText('r.prior', 'Prior')}
               </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => drillTotal({ name: labels.outflowLabel, accountIds: sectionIds(data.expense), expectedCents: data.expense?.total || 0, sign: 1, startDate: dateRange.start, endDate: dateRange.end, ...(labelFilter ? { labelFilter } : {}) })}
            aria-label={fill(reportText('r.see-entries-behind', 'See the entries behind {what}'), { what: labels.outflowLabel })}
            className={cn(totalCell, 'self-start mt-0 pt-1')}
          >{reportText('r.entries', 'Entries')}</button>
        </motion.div>

        <motion.div 
          initial={{ y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className={cn(
            "p-5 rounded-xl border shadow-3xs relative overflow-hidden transition-all flex flex-col justify-between",
            (data.netIncome || 0) >= 0 ? "bg-[var(--contrast-bg)] text-[var(--contrast-fg)] border-[var(--line)]" : "bg-[var(--neg)] text-[var(--on-neg)] border-[var(--neg)]/30"
          )}
        >
          <div className="absolute -top-3 -right-3 p-3 opacity-[0.05] group-hover:scale-105 transition-transform text-[var(--contrast-fg)]">
              <Target aria-hidden="true" size={80} />
           </div>
          <div>
            <p className={cn("text-xs font-bold mb-2 uppercase tracking-wider", (data.netIncome || 0) >= 0 ? "text-[var(--muted)]" : "text-[var(--neg)]")}>{labels.netLabel}</p>
            <p className="text-xl font-black italic tracking-tight font-mono leading-none mb-3 tabular-nums">
              <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(data.netIncome || 0)}</bdi>
            </p>
          </div>
          <div className="flex items-center gap-2 mt-auto">
            <p className="text-xs font-bold uppercase tracking-wider text-[var(--contrast-fg)]/60">
              {(data.netIncome || 0) >= 0 ? reportText('r.profit', 'Profit') : reportText('r.loss', 'Loss')}
            </p>
            <button
              type="button"
              onClick={() => drillTotal({ name: labels.netLabel, accountIds: [...sectionIds(data.income), ...sectionIds(data.cogs), ...sectionIds(data.expense)], expectedCents: data.netIncome || 0, sign: -1, startDate: dateRange.start, endDate: dateRange.end, ...(labelFilter ? { labelFilter } : {}) })}
              aria-label={fill(reportText('r.see-entries-behind', 'See the entries behind {what}'), { what: labels.netLabel })}
              className="min-h-11 px-1 text-xs font-bold uppercase tracking-wider underline decoration-dotted underline-offset-2 text-[var(--contrast-fg)]/70 hover:text-[var(--contrast-fg)] focus-visible:text-[var(--contrast-fg)]"
            >{reportText('r.entries', 'Entries')}</button>
            {isComparative && prevData.netIncome !== 0 && (
               <span className={cn(
                 "text-xs font-bold ms-auto px-1.5 py-0.5 rounded", 
                 (data.netIncome || 0) >= prevData.netIncome ? "bg-[var(--pos)] text-[var(--on-pos)]" : "bg-[var(--neg)] text-[var(--on-neg)]"
               )}>
                 {(((data.netIncome || 0) - prevData.netIncome) / Math.abs(prevData.netIncome) * 100).toFixed(1)}{reportText('r.vs', '% vs ')}{vsBudget ? reportText('r.budget', 'Budget') : reportText('r.prior', 'Prior')}
               </span>
            )}
          </div>
        </motion.div>
      </div>

      {showChange && !refused && isComparative && basis === 'accrual' && compareTo === 'previous' && (
        <StatementChangePanel
          title={reportText('r.what-changed-in-net-profit', 'What changed in net profit')}
          summary={fill(
            reportText('r.net-profit-summary-with-change', 'Net profit is {now} for this period and {before} for the period before ({change}): the accounts that made the difference, biggest share first.'),
            {
              now: formatCurrency(netProfitChange.currentTotalCents),
              before: formatCurrency(netProfitChange.priorTotalCents),
              change: formatCurrency(netProfitChange.changeCents),
            },
          )}
          change={netProfitChange}
          source={{ kind: 'flow', current: { start: dateRange.start, end: dateRange.end }, prior: { start: prevRange.start, end: prevRange.end } }}
          sign={-1}
          formatCurrency={formatCurrency}
          onClose={() => setShowChange(false)}
          {...(labelFilter ? { labelFilter } : {})}
        />
      )}

      {/* RCC-1: the label filter the figures carry, said by the server that applied it */}
      {useServer && serverData?.labelScope && (
        <p role="status" data-testid="pl-label-scope" className="text-xs text-[var(--muted)]">{serverData.labelScope.note}</p>
      )}
      {refused && <p role="alert" data-testid="pl-label-refusal" className="text-sm font-semibold text-[var(--text)]">{refused}</p>}
      {basis === 'cash' && !refused && (
        <p role="status" className="text-xs text-[var(--muted)]">
          {cashReady
            ? <>{reportText('r.cash-basis-invoices-count-when-they-are-paid-and', 'Cash basis: invoices count when they are paid and bills when they are paid, in proportion to what was paid, on the payment\'s date; other entries count as posted.')}{serverData?.leftOut ? ' ' + fill(serverData.leftOut === 1 ? reportText('r.left-out-one', '{n} entry on receivables or payables without cash (credit notes, write-offs) is left out.') : reportText('r.left-out-many', '{n} entries on receivables or payables without cash (credit notes, write-offs) are left out.'), { n: serverData.leftOut }) : ''} {reportText('r.payments-not-yet-applied-to-an-invoice-or-bill-a', 'Payments not yet applied to an invoice or bill are not counted.')}</>
            : loadingStates.pl ? reportText('r.calculating-on-cash-basis', 'Calculating on cash basis…') : reportText('r.cash-basis-is-calculated-by-the-server-and-it-co', 'Cash basis is calculated by the server, and it could not be reached: try again in a moment.')}
        </p>
      )}
      {/* R-4: the note for the dates on screen */}<ReportNote key={`pnl|${dateRange.start}|${dateRange.end}`} report="pnl" startDate={dateRange.start} endDate={dateRange.end} />
      {vsBudget && <BudgetComparisonNotice labelFiltered={Boolean(labelFilter)} />}
      {vsBudget && columnMode !== 'total' && <p role="status" className="text-sm">{reportText('r.the-budget-comparison-is-shown-for-the-whole-per', 'The budget comparison is shown for the whole period: choose Columns → Total to see it beside the actual figures.')}</p>}
      {basis === 'accrual' && !refused && <StatementColumns kind="pl" title={labels.title} accounts={accounts} transactions={transactions}
        startDate={dateRange.start} endDate={dateRange.end} compare={isComparative && (!vsBudget || columnMode === 'total')} compareLabel={vsBudget ? words('profitAndLossView.budget') : undefined} comparesBudget={vsBudget}
        compareStartDate={prevRange.start} compareEndDate={prevRange.end} labelFilter={labelFilter ?? undefined}
        mode={columnMode} onModeChange={setColumnMode} showPercent={showPercent} onPercentChange={setShowPercent}
        totalData={data} previousTotalData={prevData} totalAuthoritative={useServer}
        formatMoney={formatCurrency} sortBy={sortBy} sortDir={sortDir} onSort={toggleSort}
        onDrillDown={(accountName, selectedTransactions) => drill({ accountName, transactions: selectedTransactions })} />}
      {/* D-53: the month trend, accrual and unfiltered only (its month columns carry no label filter) */}
      {basis === 'accrual' && !labelFilter && <ProfitAndLossTrend accounts={accounts} transactions={transactions} endDate={dateRange.end}
        currency={workspaceCurrency} onPeriodChange={setDateRange} />}
      {/* Detail Core */}
      {(!columnsActive || basis === 'cash') && !refused && (
      <div className="bg-[var(--surface)] rounded-xl border border-[var(--line)]/80 shadow-3xs overflow-hidden relative">
        <div className="absolute technical-grid inset-0 opacity-[0.01] pointer-events-none" />
        <div className="p-4 border-b border-[var(--line)] bg-[var(--ink)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider">{labels.title}</h2>
            <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider mt-0.5">{reportText('r.income-and-expenses-for-the-period', 'Income and expenses for the period')}</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{reportText('r.sort-by', 'Sort By:')}</span>
            <div className="flex items-center gap-1 bg-[var(--surface)] border border-[var(--line)] rounded-lg p-0.5">
              {(['balance', 'name', 'code'] as const).map(field => (
                <button
                  key={field}
                  onClick={() => toggleSort(field)}
                  className={cn(
                    "px-2 py-1 text-xs font-bold uppercase tracking-wider rounded transition-colors flex items-center gap-1 cursor-pointer",
                    sortBy === field ? "bg-[var(--contrast-bg)] text-[var(--contrast-fg)]" : "text-[var(--muted)] dark:text-[var(--muted)] hover:text-[var(--text)]"
                  )}
                >
                  <span>{field}</span>
                  {sortBy === field && (
                    sortDir === 'asc' ? <ArrowUp aria-hidden="true" size={9} /> : <ArrowDown aria-hidden="true" size={9} />
                  )}
                </button>
              ))}
            </div>
            <div className="w-1.5 h-1.5 rounded-full bg-[var(--pos)] animate-pulse shrink-0 ms-2" />
          </div>
        </div>
        
        <div className="p-5 space-y-8">
          {/* Income Section */}
          <section className="space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--line)]">
              <div className="flex items-center gap-2">
                 <div className="w-1 h-3.5 bg-[var(--pos)] rounded-full shrink-0" />
                 <h3 className="font-bold text-[var(--text)] uppercase tracking-wider text-xs">{labels.revenueStreams}</h3>
              </div>
              <div className="flex flex-col items-end">
                <span className="font-mono text-base font-black text-[var(--pos)] dark:text-[var(--muted)] tabular-nums"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(data.income?.total || 0)}</bdi></span>
                {isComparative && prevData.income?.total !== 0 && (
                  <div className="flex items-center gap-1.5 mt-0.5">
                     <span className="font-mono text-xs text-[var(--muted)] font-medium tabular-nums">{reportText('r.prev', 'prev: ')}<bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(prevData.income?.total)}</bdi></span>
                     <span className={cn(
                       "text-xs font-bold", 
                       (data.income?.total || 0) >= prevData.income?.total ? "text-[var(--pos)]" : "text-[var(--neg)]"
                     )}>
                       {(((data.income?.total || 0) - prevData.income.total) / Math.abs(prevData.income.total) * 100).toFixed(1)}%
                     </span>
                  </div>
                )}
              </div>
            </div>
            <div className={cn("grid gap-4", incomeGroups.grouped ? "grid-cols-1" : "grid-cols-1 md:grid-cols-2")}>
              <ProfitAndLossAccountRows
                rows={incomeGroups.rows} subtotals={incomeGroups.subtotals}
                priorAccounts={prevData.income?.accounts} isComparative={isComparative} greenWhen="up" drillSign={-1}
                formatCurrency={formatCurrency} collapsedGroups={collapsedGroups}
                onToggleGroup={(accountId) => setCollapsedGroups(collapsed => toggleAccountGroup(collapsed, accountId))}
                onDrillDown={drill} transactions={transactions}
                startDate={dateRange.start} endDate={dateRange.end} labelFilter={labelFilter} />
            </div>
          </section>

          {/* Expense Section */}
          <section className="space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--line)]">
               <div className="flex items-center gap-2">
                  <div className="w-1 h-3.5 bg-[var(--neg)] rounded-full shrink-0" />
                  <h3 className="font-bold text-[var(--text)] uppercase tracking-wider text-xs">{labels.expenseClusters}</h3>
               </div>
               <div className="flex flex-col items-end">
                 <span className="font-mono text-base font-black text-[var(--neg)] tabular-nums"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(data.expense?.total || 0)}</bdi></span>
                 {isComparative && prevData.expense?.total !== 0 && (
                   <div className="flex items-center gap-1.5 mt-0.5">
                      <span className="font-mono text-xs text-[var(--muted)] font-medium tabular-nums">{reportText('r.prev', 'prev: ')}<bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(prevData.expense?.total)}</bdi></span>
                      <span className={cn(
                        "text-xs font-bold", 
                        (data.expense?.total || 0) <= prevData.expense?.total ? "text-[var(--pos)]" : "text-[var(--neg)]"
                      )}>
                        {(((data.expense?.total || 0) - prevData.expense.total) / Math.abs(prevData.expense.total) * 100).toFixed(1)}%
                      </span>
                   </div>
                 )}
               </div>
            </div>
            <div className={cn("grid gap-4", expenseGroups.grouped ? "grid-cols-1" : "grid-cols-1 md:grid-cols-2")}>
              <ProfitAndLossAccountRows
                rows={expenseGroups.rows} subtotals={expenseGroups.subtotals}
                priorAccounts={prevData.expense?.accounts} isComparative={isComparative} greenWhen="down" drillSign={1}
                formatCurrency={formatCurrency} collapsedGroups={collapsedGroups}
                onToggleGroup={(accountId) => setCollapsedGroups(collapsed => toggleAccountGroup(collapsed, accountId))}
                onDrillDown={drill} transactions={transactions}
                startDate={dateRange.start} endDate={dateRange.end} labelFilter={labelFilter} />
            </div>
          </section>

          {/* Net Income Cluster */}
          <div className="mt-6 p-4 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-lg border border-[var(--line)] flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex flex-col self-start sm:self-auto">
              <h3 className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{labels.netChangeTitle}</h3>
              <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{labels.netSub}</p>
            </div>
            <div className="flex flex-col items-end sm:items-center sm:flex-row gap-4 text-right tabular-nums">
              {isComparative && prevData.netIncome !== 0 && (
                <div className="flex flex-col sm:items-end items-end me-4">
                  <span className="text-xs font-bold text-[var(--muted)] font-medium tracking-wider mb-1">{reportText('r.prior-period', 'PRIOR PERIOD')}</span>
                  <span className="font-mono text-sm text-[var(--faint)] line-through opacity-70">
                    <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(prevData.netIncome)}</bdi>
                  </span>
                  <span className={cn(
                    "text-xs font-bold mt-0.5 px-1.5 py-0.5 rounded", 
                    (data.netIncome || 0) >= prevData.netIncome ? "bg-[var(--pos)] text-[var(--on-pos)]" : "bg-[var(--neg)] text-[var(--on-neg)]"
                  )}>
                    {(((data.netIncome || 0) - prevData.netIncome) / Math.abs(prevData.netIncome) * 100).toFixed(1)}{reportText('r.vs', '% vs ')}{vsBudget ? reportText('r.budget', 'Budget') : reportText('r.prior', 'Prior')}
                  </span>
                </div>
              )}
              <span className={cn(
                "text-lg font-mono font-bold tracking-tight",
                (data.netIncome || 0) >= 0 ? "text-[var(--contrast-fg)]" : "text-[var(--neg)]"
              )}>
                <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(data.netIncome || 0)}</bdi>
              </span>
            </div>
          </div>
        </div>
      </div>

      )}

      {/* Drill-Down Modal */}

      {drillDownTarget && (
        <DrillDownModal
          isOpen={!!drillDownTarget}
          onClose={() => setDrillDownTarget(null)}
          accountName={drillDownTarget.accountName}
          from={words('profitAndLossView.profitLoss')}
          transactions={drillDownTarget.transactions}
          formatCurrency={formatCurrency}
          explain={drillDownTarget.explain}
        />
      )}
    </div>
  );
};

export default ProfitAndLossView;
