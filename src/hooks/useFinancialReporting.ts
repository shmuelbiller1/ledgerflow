import { useState, useCallback } from 'react';
import { runCommand, ServerCommandError } from '../lib/runCommand';
import { useAuthStore } from '../stores/useAuthStore';

export interface ServerPLData {
  income: { total: number; accounts: Record<string, { name: string; code?: string; balance: number; parentId?: string }> };
  cogs: { total: number; accounts: Record<string, { name: string; code?: string; balance: number; parentId?: string }> };
  expense: { total: number; accounts: Record<string, { name: string; code?: string; balance: number; parentId?: string }> };
  grossProfit: number;
  netIncome: number;
}

export interface ServerBalanceSheetData {
  assets: Record<string, number>;
  liabilities: Record<string, number>;
  equity: Record<string, number>;
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
  netIncome: number;
  /**
   * TB-6 (#2086): the profit of the years before this one, kept in equity as Retained Earnings, and the profit of
   * the fiscal year that holds the date — the figure the profit and loss of that year shows. Together they are
   * `netIncome`. Absent when the answer could not tell the two apart (cash basis, or a one-day read).
   */
  retainedEarnings?: number;
  netIncomeThisYear?: number;
  /** TB-6: the first day of the fiscal year the line between the two was drawn at */
  fiscalYearStart?: string;
  totalClaims: number;
  isBalanced: boolean;
  orphanedLines?: Array<{ accountId: string; transactionId?: string; date?: string; amountCents: number }>;
  /** N-08: on the cash-basis answer, entries left out and payments not yet applied (with the liabilities) */
  basis?: 'cash';
  leftOut?: number;
  notApplied?: number;
}

export interface ServerTrialBalanceData {
  accounts: Array<{ id: string; name: string; code?: string; type: string; debit: number; credit: number; netSigned: number }>;
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
}

export interface ServerCashFlowLine {
  transactionId: string;
  date: string;
  description: string;
  amount: number;
  section: 'operating' | 'investing' | 'financing';
  category: 'fixed-asset-purchases' | 'fixed-asset-sales' | 'other-investing' | 'owner-contributions' | 'owner-drawings' | 'loan-received' | 'loan-repayments' | 'dividends' | 'operating';
  labelKey: string;
  accountName?: string;
  unplaced?: boolean;
  unplacedReason?: 'no-counterpart' | 'unknown-account' | 'residual';
}
export interface ServerCashFlowCategoryLine {
  key: ServerCashFlowLine['category'];
  labelKey: string;
  amount: number;
  lines: ServerCashFlowLine[];
}
export interface ServerCashFlowSection {
  total: number; inflow: number; outflow: number; items: Array<{ name: string; amount: number }>;
  lines?: ServerCashFlowLine[]; categories?: ServerCashFlowCategoryLine[];
}

export interface ServerCashFlowData {
  operating: ServerCashFlowSection;
  investing: ServerCashFlowSection;
  financing: ServerCashFlowSection;
  unexplained?: { name: string; total: number; inflow: number; outflow: number; items: Array<{ name: string; amount: number }> };
  unexplainedCashCents?: number;
  netChange: number;
  unplaced?: { count: number; amount: number };
}

export interface ReportLoadingStates {
  pl: boolean;
  bs: boolean;
  tb: boolean;
  cf: boolean;
  profitAndLoss: boolean;
  balanceSheet: boolean;
  trialBalance: boolean;
  cashFlow: boolean;
}


/**
 * RCC-1 (Codex P1 on #1349): the server refused the label filter (LABEL_UNKNOWN, LABEL_AMBIGUOUS…). Thrown, not
 * returned as null: null means "not reached", and a screen keeps its own figures then; a refusal is the answer, with a
 * reason to show and no figure to put in its place.
 */
export class ReportLabelRefusal extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'ReportLabelRefusal';
  }
}

type ReportKind = 'pl' | 'bs' | 'tb' | 'cf';
const LONG_NAME = { pl: 'profitAndLoss', bs: 'balanceSheet', tb: 'trialBalance', cf: 'cashFlow' } as const;
const PATH = { pl: 'profit-and-loss', bs: 'balance-sheet', tb: 'trial-balance', cf: 'cash-flow' } as const;

/**
 * The four statements from the server (/api/v1/reports/*). Each fetch returns the report, or null
 * when it fails (the screens then keep what they computed locally), and throws ReportLabelRefusal when the
 * server refuses its label filter. It used to also keep a P&L of the whole ledger, recomputed on every
 * change and read by no screen.
 */
export function useFinancialReporting() {
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const [loadingStates, setLoadingStates] = useState<ReportLoadingStates>({
    pl: false,
    bs: false,
    tb: false,
    cf: false,
    profitAndLoss: false,
    balanceSheet: false,
    trialBalance: false,
    cashFlow: false,
  });

  const fetchReport = useCallback(async <T,>(kind: ReportKind, params: Record<string, string | undefined>): Promise<T | null> => {
    if (!currentWorkspaceId) return null;
    const setBusy = (busy: boolean) => setLoadingStates(prev => ({ ...prev, [kind]: busy, [LONG_NAME[kind]]: busy }));
    setBusy(true);
    try {
      const query = new URLSearchParams({ workspaceId: currentWorkspaceId });
      for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
      const data = await runCommand<{ data?: T } & T>({ path: `/api/v1/reports/${PATH[kind]}?${query}` });
      return (data.data || data) as T;
    } catch (e) {
      const code = e instanceof ServerCommandError && e.status === 400 ? (e.body as { code?: unknown } | undefined)?.code : undefined;
      if (typeof code === 'string' && code.startsWith('LABEL_')) throw new ReportLabelRefusal(code, e instanceof Error ? e.message : code);
      console.warn(`${PATH[kind]} server fetch fallback:`, e);
      return null;
    } finally {
      setBusy(false);
    }
  }, [currentWorkspaceId]);

  // N-08: basis 'cash' counts invoices and bills when paid (the server's cashBasis.ts)
  // RCC-1: `labels` is the label filter's text form (src/lib/labelExpression.ts); the server applies it or refuses it
  const fetchPL = useCallback((startDate?: string, endDate?: string, basis?: 'cash', labels?: string) =>
    fetchReport<ServerPLData>('pl', { startDate, endDate, basis, labels }), [fetchReport]);
  // TB-6: `splitEarnings` asks the server to say how much of the profit is this fiscal year's (the profit and loss of
  // that year) and how much earlier years left as Retained Earnings; without it the answer is the sheet as it was
  const fetchBalanceSheet = useCallback((endDate?: string, basis?: 'cash') =>
    fetchReport<ServerBalanceSheetData>('bs', { endDate, basis, splitEarnings: '1' }), [fetchReport]);
  const fetchTrialBalance = useCallback((asOfDate?: string) =>
    fetchReport<ServerTrialBalanceData>('tb', { asOfDate }), [fetchReport]);
  const fetchCashFlow = useCallback((startDate?: string, endDate?: string) =>
    fetchReport<ServerCashFlowData>('cf', { startDate, endDate }), [fetchReport]);

  return { loadingStates, fetchPL, fetchBalanceSheet, fetchTrialBalance, fetchCashFlow };
}
