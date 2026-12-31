import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import { isDebitNatureType } from '../../lib/accountUtils';
import { ChartAccount } from '../../types';
import { format } from 'date-fns/format';
import { subMonths } from 'date-fns/subMonths';
import { endOfMonth } from 'date-fns/endOfMonth';
import { endOfQuarter } from 'date-fns/endOfQuarter';
import { subQuarters } from 'date-fns/subQuarters';
import { subYears } from 'date-fns/subYears';
import { endOfYear } from 'date-fns/endOfYear';
import { 
  Scale, CheckCircle2, AlertCircle, Activity, 
  ArrowUpDown, ArrowUp, ArrowDown, Download, 
  Calendar, FileSpreadsheet, Printer
} from 'lucide-react';
import { cn, formatDate } from '../../lib/utils';
import { currentReportExportContext, exportToExcel, reportTitleRows } from '../../lib/excelExport';
import { motion } from 'motion/react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { isPostable, lineAmount, isTransactionInDateRange } from '../../lib/txFilters';
import { useFinancialReporting, ServerTrialBalanceData } from '../../hooks/useFinancialReporting';
import MonthNavigator from '../ui/MonthNavigator';
import { useReportMoney } from '../../hooks/useReportMoney';
import { csvMoneyForBook, downloadCsv } from '../../lib/csvExport';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { ACCOUNT_GROUP_INDENT_PX, accountGroupLayout, groupSubtotals, toggleAccountGroup, visibleGroupRows } from '../../lib/accountGroups';
import { AccountGroupToggle } from './AccountGroupControls';
import { ReportProvenanceNote } from '../reporting/ReportProvenanceNote';
import { STATEMENT_COLLECTIONS, useBrowserProvenance } from '../../hooks/useBrowserProvenance';
import { provenanceFromResponse } from '../../lib/reportProvenance';
import ReportEmptyState from '../reporting/ReportEmptyState';
import ReportPeriodHeading from '../reporting/ReportPeriodHeading';
import { useBalanceEntries } from '../../hooks/useBalanceEntries';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import PrintLayoutControl from '../reporting/PrintLayoutControl';
import { RowTable } from '../ui/RowTable';
import { useReportText, fill } from '../reporting/useReportText';
import { statementsWords } from '../../locales/areas/statements';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { stateWord } from '../../lib/stateWord';

/** the trial balance worked out here also reads the journal entries */
const TB_COLLECTIONS = [...STATEMENT_COLLECTIONS, 'journalEntries'] as const;

interface TrialBalanceViewProps {
  asOfDate?: string;
  accounts: ChartAccount[];
  formatCurrency: (val: number, currency: string) => string;
  /**
   * N-12: with the account's figure, so the drill-down explains it from the server.
   * C-95: a total sends every account it adds up (`accountIds`) and a name; no expected figure,
   * because a balanced trial balance's lines net to zero while its debit and credit totals do not.
   */
  onDrillDown: (accountId: string, figure?: { asOfDate: string; expectedCents?: number; sign?: 1 | -1; accountIds?: string[]; label?: string }) => void;
}

type SortField = 'code' | 'name' | 'type' | 'debit' | 'credit';
type SortDir = 'asc' | 'desc';

export default function TrialBalanceView({ accounts, formatCurrency, onDrillDown, asOfDate: pageAsOfDate }: TrialBalanceViewProps) {
  const t = useArea(statementsWords);
  const bookCurrency = useBookCurrency();
  const reportText = useReportText();
  const transactions = useLedgerStore(s => s.transactions || []);
  const journalEntries = useLedgerStore(s => s.journalEntries || []);
  const baseCurrency = useLedgerStore(s => s.baseCurrency);
  // A-235: the trial balance reads the chart of accounts, the entries and the journal entries
  const dataHealth = useScreenDataHealth(['accounts', 'transactions', 'journalEntries']);
  
  const [asOfDate, setAsOfDate] = usePageSyncedState(pageAsOfDate || '', pageAsOfDate, () => format(new Date(), 'yyyy-MM-dd'));
  useReportMoney({ asOf: asOfDate });
  // L-123 step 3c: the browser-side sum reads the server's balances through the oldest loaded day
  const { entries: balanceTx, serverAsOf } = useBalanceEntries(transactions, asOfDate);
  const [sortField, setSortField] = useState<SortField>('code');
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  const { fetchTrialBalance, loadingStates } = useFinancialReporting();
  const [serverData, setServerData] = useState<ServerTrialBalanceData | null>(null);
  const [isServerAuthoritative, setIsServerAuthoritative] = useState(false);
  const [serverFailed, setServerFailed] = useState(false);
  const browserFigures = useBrowserProvenance(TB_COLLECTIONS, serverFailed);
  const reportGen = useRef(0);

  const loadServerReport = useCallback(async () => {
    try {
      const gen = ++reportGen.current;
      const res = await fetchTrialBalance(asOfDate);
      // BUG-02: a failed or late answer never leaves another period's figures on screen
      if (gen !== reportGen.current) return;
      setServerData(res || null);
      setIsServerAuthoritative(Boolean(res));
      setServerFailed(!res);
    } catch {
      setIsServerAuthoritative(false);
      setServerFailed(true);
    }
  }, [fetchTrialBalance, asOfDate]);

  useEffect(() => {
    void Promise.resolve().then(loadServerReport);
  }, [loadServerReport]);

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };

  const setPresetDate = (preset: 'today' | 'last_month' | 'last_quarter' | 'last_year') => {
    const now = new Date();
    if (preset === 'today') {
      setAsOfDate(format(now, 'yyyy-MM-dd'));
    } else if (preset === 'last_month') {
      setAsOfDate(format(endOfMonth(subMonths(now, 1)), 'yyyy-MM-dd'));
    } else if (preset === 'last_quarter') {
      setAsOfDate(format(endOfQuarter(subQuarters(now, 1)), 'yyyy-MM-dd'));
    } else if (preset === 'last_year') {
      setAsOfDate(format(endOfYear(subYears(now, 1)), 'yyyy-MM-dd'));
    }
  };

  // Compute live, accurate balances as of the chosen asOfDate
  const localTrialBalance = useMemo(() => {
    // 1. Build map of accounts for O(1) lookups
    const accountById = new Map(accounts.map(a => [a.id, a]));
    const accountByName = new Map(accounts.map(a => [a.name, a]));

    // 2. Calculate running balances per account up to asOfDate
    const accountTotals: Record<string, { debitCents: number; creditCents: number; netSigned: number }> = {};
    
    // Initialize with opening balances
    accounts.forEach(acc => {
      const isDebitNature = ['asset', 'expense', 'cost_of_goods'].includes(acc.type);
      const opening = acc.openingBalanceCents || 0;
      accountTotals[acc.id] = {
        debitCents: isDebitNature && opening > 0 ? opening : (!isDebitNature && opening < 0 ? Math.abs(opening) : 0),
        creditCents: !isDebitNature && opening > 0 ? opening : (isDebitNature && opening < 0 ? Math.abs(opening) : 0),
        netSigned: opening
      };
    });

    // Accumulate standard transactions (with the server's sums through the oldest loaded day folded in)
    balanceTx.forEach(tx => {
      if (!isPostable(tx) || !isTransactionInDateRange(tx, undefined, asOfDate)) return;
      tx.lines?.forEach(line => {
        const acc = accountById.get(line.accountId) || accountByName.get(line.accountName || '');
        if (!acc) return;
        
        if (!accountTotals[acc.id]) {
          accountTotals[acc.id] = { debitCents: 0, creditCents: 0, netSigned: 0 };
        }
        
        const isDebitNature = ['asset', 'expense', 'cost_of_goods'].includes(acc.type);
        const amount = lineAmount(line, tx, baseCurrency);
        
        // In standard double-entry journal/tx lines:
        // Positive is debit, negative is credit (or vice versa depending on nature)
        if (amount > 0) {
          accountTotals[acc.id].debitCents += amount;
        } else {
          accountTotals[acc.id].creditCents += Math.abs(amount);
        }
        accountTotals[acc.id].netSigned += (isDebitNature ? amount : -amount);
      });
    });

    // 4. Accumulate manual journal entries
    journalEntries.forEach(je => {
      if (je.deletedAt || !isTransactionInDateRange(je, undefined, asOfDate)) return;
      // Skip JEs that are auto-generated from transactions (already handled in step 3)
      if ((je as typeof je & { transactionId?: string; parentEventId?: string }).transactionId || (je as typeof je & { transactionId?: string; parentEventId?: string }).parentEventId) return;

      je.lines?.forEach(line => {
        const acc = accountById.get(line.accountId) || accountByName.get(line.accountName || '');
        if (!acc) return;
        
        if (!accountTotals[acc.id]) {
          accountTotals[acc.id] = { debitCents: 0, creditCents: 0, netSigned: 0 };
        }
        
        const isDebitNature = ['asset', 'expense', 'cost_of_goods'].includes(acc.type);
        const debit = line.debit || 0;
        const credit = line.credit || 0;
        
        accountTotals[acc.id].debitCents += debit;
        accountTotals[acc.id].creditCents += credit;
        accountTotals[acc.id].netSigned += (isDebitNature ? (debit - credit) : (credit - debit));
      });
    });

    const lines = accounts.map(acc => {
      const isDebitNature = ['asset', 'expense', 'cost_of_goods'].includes(acc.type);
      const totals = accountTotals[acc.id];
      
      let debit = 0;
      let credit = 0;

      if (totals) {
        // Compute net column placement
        const net = totals.debitCents - totals.creditCents;
        if (isDebitNature) {
          if (net >= 0) debit = net;
          else credit = Math.abs(net);
        } else {
          const netCredit = totals.creditCents - totals.debitCents;
          if (netCredit >= 0) credit = netCredit;
          else debit = Math.abs(netCredit);
        }
      } else {
        // Fallback to stored/computed balanceCents if no transaction lines matched
        const bal = acc.balanceCents || 0;
        if (isDebitNature) {
          if (bal >= 0) debit = bal;
          else credit = Math.abs(bal);
        } else {
          if (bal >= 0) credit = bal;
          else debit = Math.abs(bal);
        }
      }

      return {
        ...acc,
        debit,
        credit,
        netBalance: isDebitNature ? (debit - credit) : (credit - debit)
      };
    });

    const totalDebits = lines.reduce((sum, l) => sum + l.debit, 0);
    const totalCredits = lines.reduce((sum, l) => sum + l.credit, 0);

    // Apply Sorting
    lines.sort((a, b) => {
      let comp = 0;
      if (sortField === 'code') comp = (a.code || '').localeCompare(b.code || '');
      else if (sortField === 'name') comp = (a.name || '').localeCompare(b.name || '');
      else if (sortField === 'type') comp = (a.type || '').localeCompare(b.type || '');
      else if (sortField === 'debit') comp = a.debit - b.debit;
      else if (sortField === 'credit') comp = a.credit - b.credit;

      return sortDir === 'asc' ? comp : -comp;
    });

    const isBalanced = totalDebits === totalCredits;

    return { lines, totalDebits, totalCredits, isBalanced };
  }, [accounts, balanceTx, journalEntries, asOfDate, sortField, sortDir, baseCurrency]);

  const trialBalance = useMemo(() => {
    if (isServerAuthoritative && serverData) {
      const lines = serverData.accounts.map(acc => ({
        id: acc.id,
        code: acc.code || '',
        name: acc.name,
        type: acc.type as string,
        debit: acc.debit,
        credit: acc.credit,
        netBalance: acc.netSigned
      }));

      lines.sort((a, b) => {
        let comp = 0;
        if (sortField === 'code') comp = (a.code || '').localeCompare(b.code || '');
        else if (sortField === 'name') comp = (a.name || '').localeCompare(b.name || '');
        else if (sortField === 'type') comp = (a.type || '').localeCompare(b.type || '');
        else if (sortField === 'debit') comp = a.debit - b.debit;
        else if (sortField === 'credit') comp = a.credit - b.credit;
        return sortDir === 'asc' ? comp : -comp;
      });

      return {
        lines,
        totalDebits: serverData.totalDebit,
        totalCredits: serverData.totalCredit,
        isBalanced: serverData.isBalanced
      };
    }
    return localTrialBalance;
  }, [isServerAuthoritative, serverData, localTrialBalance, sortField, sortDir]);

  // Account groups (K-14): the same lines, a group's children indented under their parent with a
  // subtotal under them. The footer total stays the trial balance's own; a subtotal is only the
  // lines inside it added up, so debits and credits still agree.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const chartById = useMemo(() => new Map(accounts.map(account => [account.id, account])), [accounts]);
  const groupedLines = useMemo(() => {
    const members = trialBalance.lines.map(line => ({
      ...line,
      // a server line carries no parent of its own, so it is read from the loaded chart
      parentId: (line as { parentId?: string }).parentId ?? chartById.get(line.id)?.parentId,
    }));
    const compare = (a: (typeof members)[number], b: (typeof members)[number]) => {
      let comp = 0;
      if (sortField === 'code') comp = (a.code || '').localeCompare(b.code || '');
      else if (sortField === 'name') comp = (a.name || '').localeCompare(b.name || '');
      else if (sortField === 'type') comp = (a.type || '').localeCompare(b.type || '');
      else if (sortField === 'debit') comp = a.debit - b.debit;
      else if (sortField === 'credit') comp = a.credit - b.credit;
      return sortDir === 'asc' ? comp : -comp;
    };
    return {
      rows: visibleGroupRows(accountGroupLayout(members, compare), collapsedGroups),
      subtotals: groupSubtotals(members, line => ({ debit: line.debit, credit: line.credit })),
    };
  }, [trialBalance.lines, chartById, sortField, sortDir, collapsedGroups]);

  // The export keeps the trial balance's own lines: a group's subtotal would count those lines twice,
  // and the file's debits and credits would no longer agree (K-14).
  const handleExportCSV = () => {
    const money = csvMoneyForBook(baseCurrency);
    downloadCsv(`trial_balance_as_of_${asOfDate}.csv`,
      ['Account Code', 'Account Name', 'Classification', 'Debit', 'Credit'],
      [
        ...trialBalance.lines.map(line => [line.code || '', line.name || '', line.type || '', money(line.debit), money(line.credit)]),
        ['TOTAL', '', '', money(trialBalance.totalDebits), money(trialBalance.totalCredits)],
      ]);
  };

  const handleExportExcel = async () => {
    const columns = [
      { header: t('trialBalanceView.accountCode'), key: 'code', width: 15 },
      { header: t('balanceSheetView.accountName'), key: 'name', width: 35 },
      { header: t('trialBalanceView.classification'), key: 'type', width: 18 },
      { header: t('trialBalanceView.debit', { currency: baseCurrency }), key: 'debit', width: 16 },
      { header: t('trialBalanceView.credit', { currency: baseCurrency }), key: 'credit', width: 16 },
    ];

    const rows = trialBalance.lines.map(line => ({
      code: line.code || '',
      name: line.name || '',
      type: line.type || '',
      debit: minorToMajor(line.debit, baseCurrency),
      credit: minorToMajor(line.credit, baseCurrency)
    }));

    rows.push({
      code: 'TOTAL',
      name: '',
      type: '',
      debit: minorToMajor(trialBalance.totalDebits, baseCurrency),
      credit: minorToMajor(trialBalance.totalCredits, baseCurrency)
    });

    await exportToExcel(columns, rows, {
      sheetName: 'Trial Balance',
      fileName: `trial_balance_as_of_${asOfDate}.xlsx`,
      titleRows: reportTitleRows(currentReportExportContext('Trial Balance', `As of ${asOfDate}`, 'Accrual posted entries'))
    });
  };

  // AUD-10: the server's answer, or the figures worked out here
  const provenance = isServerAuthoritative && serverData ? provenanceFromResponse(serverData)
    : serverFailed || browserFigures.completeness !== 'complete' ? browserFigures : null;

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) return <ArrowUpDown aria-hidden="true" size={11} className="opacity-40" />;
    return sortDir === 'asc' ? <ArrowUp aria-hidden="true" size={11} className="text-[var(--pos)]" /> : <ArrowDown aria-hidden="true" size={11} className="text-[var(--pos)]" />;
  };

  return (
    // A-277: the trial balance is its own print root, so printing from the Ledger tab prints the
    // trial balance alone (the shared print stylesheet hides the app shell around it).
    <div className="space-y-4" data-print-root>
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={reportText('r.this-report', 'this report')} />
      {/* AUD-10: where these figures come from */}
      <ReportProvenanceNote id="tb-statement-provenance" provenance={provenance} onRefresh={loadServerReport} busy={loadingStates.trialBalance} />
      {!(isServerAuthoritative && serverData) && serverAsOf && (
        <p data-testid="tb-balances-source" className="text-xs text-[var(--muted)]">{reportText('r.balances-include-every-entry-through', 'Balances include every entry through')} {formatDate(serverAsOf)} {reportText('r.as-summed-by-the-server-plus-the-loaded-entries', 'as summed by the server, plus the loaded entries after it.')}</p>
      )}


      <div className="bg-[var(--surface)] rounded-xl border border-[var(--line)]/80 shadow-3xs overflow-hidden relative group">
        <div className="absolute technical-grid inset-0 opacity-[0.015] pointer-events-none" />
        
        {/* Header & Controls */}
        <div className="p-5 border-b border-[var(--line)] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--muted)] uppercase tracking-widest truncate mb-1">
               <Scale aria-hidden="true" size={12} className="shrink-0" />
               {reportText('r.double-entry-stability-protocol', 'Double-Entry Stability Protocol')}
            </div>
            <h2 className="text-xl font-bold text-[var(--text)] tracking-tight">{reportText('r.trial-balance', 'Trial Balance')}</h2>
            {/* A-220: the as-of date in the reader's own date style */}
            <ReportPeriodHeading
              asOf
              className="text-sm font-medium text-[var(--muted)] tabular-nums"
              startDate={asOfDate}
              endDate={asOfDate}
            />
            {/* A-277: the date controls stay on screen; the paper carries the title, the as-of line and the table */}
            <div data-print-hide className="flex flex-wrap items-center gap-2 mt-2">
              <MonthNavigator
                currentDate={asOfDate}
                onMonthChange={({ end }) => setAsOfDate(end)}
              />
              <div className="flex items-center gap-1.5 bg-[var(--ink)] px-2.5 py-1 rounded-lg border border-[var(--line)]">
                <Calendar aria-hidden="true" size={13} className="text-[var(--muted)]" />
                <span className="text-xs font-bold text-[var(--muted)] uppercase">{reportText('r.as-of', 'As of:')}</span>
                <input aria-label={reportText('r.as-of-date', 'As of date')}
                  type="date"
                  value={asOfDate}
                  onChange={(e) => setAsOfDate(e.target.value)}
                  className="input-field min-h-11 bg-transparent text-xs font-mono font-bold text-[var(--text)] focus:outline-none cursor-pointer"
                />
              </div>
            
            {/* Quick Presets */}
            <div className="flex items-center gap-1 text-xs font-bold uppercase">
              <button 
                onClick={() => setPresetDate('today')}
                className="min-h-11 px-3 py-1 bg-[var(--ink)] hover:bg-[var(--line)] text-[var(--muted)] hover:text-[var(--text)] rounded border border-[var(--line)] transition-colors"
              >
                {reportText('r.today', 'Today')}
              </button>
              <button 
                onClick={() => setPresetDate('last_month')}
                className="min-h-11 px-3 py-1 bg-[var(--ink)] hover:bg-[var(--line)] text-[var(--muted)] hover:text-[var(--text)] rounded border border-[var(--line)] transition-colors"
              >
                {reportText('r.last-month', 'Last Month')}
              </button>
              <button 
                onClick={() => setPresetDate('last_quarter')}
                className="min-h-11 px-3 py-1 bg-[var(--ink)] hover:bg-[var(--line)] text-[var(--muted)] hover:text-[var(--text)] rounded border border-[var(--line)] transition-colors"
              >
                {reportText('r.last-qtr', 'Last Qtr')}
              </button>
              <button 
                onClick={() => setPresetDate('last_year')}
                className="min-h-11 px-3 py-1 bg-[var(--ink)] hover:bg-[var(--line)] text-[var(--muted)] hover:text-[var(--text)] rounded border border-[var(--line)] transition-colors"
              >
                {reportText('r.last-year', 'Last Year')}
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-6">
          <div className="text-start sm:text-right">
            <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider mb-0.5">{reportText('r.total-debits', 'Total Debits')}</p>
            <p className="text-base font-bold font-mono text-[var(--text)] tabular-nums"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(trialBalance.totalDebits, bookCurrency)}</bdi></p>
          </div>
          <div className="text-start sm:text-right">
            <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider mb-0.5">{reportText('r.total-credits', 'Total Credits')}</p>
            <p className="text-base font-bold font-mono text-[var(--text)] tabular-nums"><bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(trialBalance.totalCredits, bookCurrency)}</bdi></p>
          </div>
          <motion.div 
            animate={trialBalance.isBalanced ? {} : { x: [0, -4, 4, -4, 4, 0] }}
            className={cn(
              "px-3 py-1.5 rounded-lg flex items-center gap-2 font-bold text-xs uppercase tracking-wider border shadow-3xs transition-all w-full sm:w-auto",
              trialBalance.isBalanced 
                ? "bg-[var(--pos)]/10 text-[var(--pos)] dark:text-[var(--pos)] border-[var(--pos)]/30/30" 
                : "bg-[var(--neg)] text-[var(--on-neg)] border-[var(--neg)]/30"
            )}
          >
            {trialBalance.isBalanced ? <CheckCircle2 aria-hidden="true" size={12} className="shrink-0 text-[var(--pos)]" /> : <AlertCircle aria-hidden="true" size={12} className="shrink-0" />}
            {trialBalance.isBalanced ? reportText('r.balanced-double-entry', 'Balanced Double-Entry') : reportText('r.system-imbalance', 'System Imbalance')}
          </motion.div>
        </div>
      </div>

      {/* Action Toolbar */}
      <div className="px-5 py-2.5 bg-[var(--ink)]/40 border-b border-[var(--line)] flex items-center justify-between gap-4">
        <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">
          {trialBalance.lines.length} {reportText('r.active-ledger-accounts', 'Active Ledger Accounts')}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {/* A-277: the paper choice and Print, like the Reports page (both stay off the paper) */}
          <PrintLayoutControl columnCount={4} />
          <button
            type="button"
            onClick={() => window.print()}
            className="min-h-11 flex items-center gap-1.5 px-3 py-1 bg-[var(--surface)] text-[var(--muted)] border border-[var(--line)] rounded-lg text-xs font-bold uppercase tracking-wider hover:text-[var(--text)] transition-all cursor-pointer"
            aria-label={`${reportText('r.print', 'Print')} — ${reportText('r.print-trial-balance', 'Print trial balance')}`}>
            <Printer aria-hidden="true" size={11} /> {reportText('r.print', 'Print')}
          </button>
          <button 
            onClick={handleExportCSV}
            className="min-h-11 flex items-center gap-1.5 px-3 py-1 bg-[var(--surface)] text-[var(--muted)] border border-[var(--line)] rounded-lg text-xs font-bold uppercase tracking-wider hover:text-[var(--text)] transition-all cursor-pointer"
           aria-label={`${reportText('r.download-csv', 'Download CSV')} — ${reportText('r.trial-balance', 'Trial Balance')}`}>
            <Download aria-hidden="true" size={11} /> {reportText('r.csv', 'CSV')}
          </button>
          <button 
            onClick={handleExportExcel}
            className="min-h-11 flex items-center gap-1.5 px-3 py-1 bg-[var(--pos)]/10 text-[var(--pos)] dark:text-[var(--pos)] border border-[var(--pos)]/30/30 rounded-lg text-xs font-bold uppercase tracking-wider hover:bg-[var(--pos)]/20 transition-all cursor-pointer"
           aria-label={`${reportText('r.export-to-excel', 'Export to Excel')} — ${reportText('r.trial-balance', 'Trial Balance')}`}>
            <FileSpreadsheet aria-hidden="true" size={11} /> {reportText('r.excel', 'Excel')}
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto relative z-10 custom-scrollbar" role="region" aria-label={reportText('r.trial-balance-table', 'Trial balance table')} tabIndex={0}>{/* NOSONAR: S6845 — focusable scroll region lets keyboard users pan the wide table on narrow screens */}
        <RowTable
          caption={reportText('r.trial-balance', 'Trial Balance')}
          tableClassName="w-full text-start min-w-[700px] text-xs"
          headerRowClassName="bg-[var(--contrast-bg)] text-[var(--contrast-fg)] whitespace-nowrap select-none"
          bodyClassName="divide-y divide-[var(--line)]"
          rows={groupedLines.rows}
          rowKey={row => row.key}
          rowHeaderClassName=""
          rowClassName={row => row.kind === 'subtotal' ? 'bg-[var(--ink)]/40' : 'group/row cursor-pointer transition-colors'}
          rowProps={row => row.kind === 'subtotal' ? {} : { onClick: () => onDrillDown(row.member.id, { asOfDate, expectedCents: row.member.netBalance, sign: isDebitNatureType(row.member.type) ? 1 : -1 }) }}
          emptyRow={<tr>
                <td colSpan={4} className="py-12 text-center text-[var(--muted)] text-xs">
                  <ReportEmptyState title={reportText('r.no-accounts-found', 'No accounts found')} description={reportText('r.set-up-the-chart-of-accounts-then-add-an-entry-o', 'Set up the chart of accounts, then add an entry or choose another date.')} />
                </td>
              </tr>}
          footerClassName="border-t border-[var(--line)]"
          footer={<tr className="bg-[var(--ink)]/50 whitespace-nowrap">
              <td colSpan={2} className="px-5 py-3.5">
                <div className="flex items-center gap-2">
                  <Activity aria-hidden="true" size={14} className="text-[var(--muted)] shrink-0" />
                  <span className="text-sm font-bold text-[var(--text)] uppercase">{reportText('r.total-trial-balance', 'Total Trial Balance')}</span>
                </div>
              </td>
              <td className="px-5 py-3.5 text-right font-mono text-sm font-bold text-[var(--text)] tabular-nums">
                <button
                  type="button"
                  onClick={() => onDrillDown('Total trial balance', {
                    asOfDate,
                    accountIds: trialBalance.lines.map(line => line.id),
                    // the footer totals gross debits and gross credits; the lines behind them are the
                    // same posted lines, and they net to zero because every entry balances. No expected
                    // figure is sent, so the modal does not warn about a "mismatch" that is arithmetic.
                    label: fill(reportText('r.total-debit-column-at', 'Total debit column at {date} · every posted line. This column totals the period’s gross debits; the lines net to zero because each entry balances.'), { date: formatDate(asOfDate) }),
                  })}
                  title={reportText('r.open-every-posted-line-behind-the-total-debit-co', 'Open every posted line behind the total debit column')}
                  className="min-h-11 underline decoration-dotted underline-offset-2 hover:text-[var(--brass-text)] focus-visible:text-[var(--focus)]"
                >{formatCurrency(trialBalance.totalDebits, bookCurrency)}<span className="sr-only"> {reportText('r.see-the-posted-lines-behind-the-total-debit-colu', '— see the posted lines behind the total debit column')}</span></button>
                {/* Codex #600 P2: the print stylesheet hides buttons, so the paper carries the total as text */}
                <span data-testid="tb-total-debits-print" className="hidden print:inline">{formatCurrency(trialBalance.totalDebits, bookCurrency)}</span>
              </td>
              <td className="px-5 py-3.5 text-right font-mono text-sm font-bold text-[var(--text)] tabular-nums">
                <button
                  type="button"
                  onClick={() => onDrillDown('Total trial balance', {
                    asOfDate,
                    accountIds: trialBalance.lines.map(line => line.id),
                    label: fill(reportText('r.total-credit-column-at', 'Total credit column at {date} · every posted line. This column totals the period’s gross credits; the lines net to zero because each entry balances.'), { date: formatDate(asOfDate) }),
                  })}
                  title={reportText('r.open-every-posted-line-behind-the-total-credit-c', 'Open every posted line behind the total credit column')}
                  className="min-h-11 underline decoration-dotted underline-offset-2 hover:text-[var(--brass-text)] focus-visible:text-[var(--focus)]"
                >{formatCurrency(trialBalance.totalCredits, bookCurrency)}<span className="sr-only"> {reportText('r.see-the-posted-lines-behind-the-total-credit-col', '— see the posted lines behind the total credit column')}</span></button>
                {/* Codex #600 P2: the print stylesheet hides buttons, so the paper carries the total as text */}
                <span data-testid="tb-total-credits-print" className="hidden print:inline">{formatCurrency(trialBalance.totalCredits, bookCurrency)}</span>
              </td>
            </tr>}
          columns={[
            {
              header: <><button type="button" className="min-h-11" onClick={() => handleSort('code')}><div className="flex items-center gap-2"><span>{reportText('r.account-code', 'Account Code')}</span>{renderSortIcon('code')}</div></button>{' '}<span className="hidden print:inline">{reportText('r.account-code', 'Account Code')}</span></>,
              headClassName: "px-5 py-3 text-xs font-bold uppercase tracking-wider cursor-pointer hover:bg-[var(--surface)] transition-colors",
              cellProps: row => ({ className: row.kind === 'subtotal' ? 'px-5 py-2' : 'px-5 py-3 font-mono' }),
              cell: row => row.kind === 'subtotal' ? '' : <span className="font-mono text-xs font-bold text-[var(--muted)] bg-[var(--ink)] px-2 py-0.5 rounded border border-[var(--line)]">{row.member.code || '—'}</span>,
            },
            {
              rowHeader: true,
              header: <><button type="button" className="min-h-11" onClick={() => handleSort('name')}><div className="flex items-center gap-2"><span>{reportText('r.account-name-classification', 'Account Name & Classification')}</span>{renderSortIcon('name')}</div></button>{' '}<span className="hidden print:inline">{reportText('r.account-name-classification', 'Account Name & Classification')}</span></>,
              headClassName: "px-5 py-3 text-xs font-bold uppercase tracking-wider cursor-pointer hover:bg-[var(--surface)] transition-colors",
              cellProps: row => ({ className: row.kind === 'subtotal' ? 'px-5 py-2 text-start text-xs font-bold uppercase tracking-wider text-[var(--muted)]' : 'px-5 py-3 text-start' }),
              cell: row => {
                if (row.kind === 'subtotal') return <span style={{ paddingInlineStart: `${row.depth * ACCOUNT_GROUP_INDENT_PX}px` }}>{row.label}</span>;
                return (
                  <div className="flex items-start gap-1" style={{ paddingInlineStart: `${row.depth * ACCOUNT_GROUP_INDENT_PX}px` }}>
                    {row.hasChildren && (
                      <AccountGroupToggle label={row.member.name} expanded={!collapsedGroups.has(row.member.id)}
                        onToggle={(event) => {
                          event.stopPropagation();
                          setCollapsedGroups(collapsed => toggleAccountGroup(collapsed, row.member.id));
                        }} />
                    )}
                    <div>
                      <p className="text-xs font-bold text-[var(--text)] group-hover/row:text-[var(--brass-text)] transition-colors uppercase">
                        {row.member.name}
                      </p>
                      <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">
                        {stateWord(row.member.type)} {reportText('r.classification', 'Classification •')} {((row.member as typeof row.member & { category?: string }).category) || reportText('r.standard', 'Standard')}
                      </p>
                    </div>
                  </div>
                );
              },
            },
            {
              header: <><button type="button" className="min-h-11" onClick={() => handleSort('debit')}><div className="flex items-center justify-end gap-2"><span>{reportText('r.debit-balance', 'Debit Balance')}</span>{renderSortIcon('debit')}</div></button>{' '}<span className="hidden print:inline">{reportText('r.debit-balance', 'Debit Balance')}</span></>,
              headClassName: "px-5 py-3 text-xs font-bold uppercase tracking-wider text-right cursor-pointer hover:bg-[var(--surface)] transition-colors",
              cellProps: row => ({ className: row.kind === 'subtotal' ? 'px-5 py-2 text-right font-mono text-xs font-bold text-[var(--text)] tabular-nums' : 'px-5 py-3 text-right font-mono text-[var(--text)] font-bold tabular-nums' }),
              cell: row => {
                const debit = row.kind === 'subtotal' ? groupedLines.subtotals.get(row.member.id)?.debit || 0 : row.member.debit;
                return row.kind === 'subtotal'
                  ? debit > 0 ? <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(debit, bookCurrency)}</bdi> : '—'
                  : debit > 0 ? formatCurrency(debit, bookCurrency) : '—';
              },
            },
            {
              header: <><button type="button" className="min-h-11" onClick={() => handleSort('credit')}><div className="flex items-center justify-end gap-2"><span>{reportText('r.credit-balance', 'Credit Balance')}</span>{renderSortIcon('credit')}</div></button>{' '}<span className="hidden print:inline">{reportText('r.credit-balance', 'Credit Balance')}</span></>,
              headClassName: "px-5 py-3 text-xs font-bold uppercase tracking-wider text-right cursor-pointer hover:bg-[var(--surface)] transition-colors",
              cellProps: row => ({ className: row.kind === 'subtotal' ? 'px-5 py-2 text-right font-mono text-xs font-bold text-[var(--text)] tabular-nums' : 'px-5 py-3 text-right font-mono text-[var(--text)] font-bold tabular-nums' }),
              cell: row => {
                const credit = row.kind === 'subtotal' ? groupedLines.subtotals.get(row.member.id)?.credit || 0 : row.member.credit;
                return row.kind === 'subtotal'
                  ? credit > 0 ? <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(credit, bookCurrency)}</bdi> : '—'
                  : credit > 0 ? formatCurrency(credit, bookCurrency) : '—';
              },
            },
          ]}
        />
      </div>
    </div>
  </div>
);
}
