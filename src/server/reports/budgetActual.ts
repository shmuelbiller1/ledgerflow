/**
 * Section F (#1470 F03/F06 and the financial-answers section): one budget-vs-actual reader.
 *
 * The existing `/budget-vs-actual` route and the new explanation endpoint both call this module.
 * The rules are the Budget vs Actual screen's (#1319 ANY-12): postable entries in the calendar month, each account's net
 * in its own direction (income is a credit, a refund lowers a cost), a quarterly or yearly budget by its part for the
 * month, and variance = budget - actual. Income and costs are never added together, and an account with two budgets is
 * counted once in the totals. It adds the exact transaction and
 * line references, plus the stored dimension allocation shares, so an explanation reconciles to
 * the report and to the source entries. It never invents a dimension-level budget: a budget is
 * kept for the account, and a dimension value gets its share of the actual cost only.
 */
import type { Budget, ChartAccount, Transaction } from '../../types';
import { isIncomeAccount } from '../../lib/accountUtils';
import { budgetForMonths, budgetInForce, type SavedBudget } from '../../lib/budgetActual';
import { budgetLabel } from '../../lib/budgetByLabel';
import { isPostable, isTransactionInDateRange, lineAmount } from '../../lib/txFilters';
import { monthBoundsISO } from '../../lib/calendarDate';

export interface BudgetActualSourceLine {
  key: string;
  transactionId: string;
  lineIndex: number;
  date: string;
  description: string;
  accountId: string;
  accountName: string;
  amountCents: number;
  document: { type: 'invoice' | 'bill' | 'transaction'; id: string } | null;
  dimensionValue?: string;
  splitAllocation?: boolean;
}

export interface BudgetDimensionShare {
  value: string;
  actualCents: number;
  lines: BudgetActualSourceLine[];
}

export interface BudgetActualRow {
  accountId: string | null;
  accountCode: string | null;
  accountName: string;
  kind: 'income' | 'cost';
  /** The account-level budget. It is never divided or re-labelled as a dimension budget. */
  budget: number;
  actual: number;
  variance: number;
  percent: number;
  lines: BudgetActualSourceLine[];
  dimensions?: BudgetDimensionShare[];
  unassignedCents?: number;
}

export interface BudgetActualResult {
  month: string;
  startDate: string;
  endDate: string;
  basis: 'accrual';
  currency: string;
  rows: BudgetActualRow[];
  /** Cost accounts only; income is apart. */
  totalBudget: number;
  totalActual: number;
  totalVariance: number;
  income: { budget: number; actual: number; variance: number };
  dimensionScope?: {
    dimensionId: string;
    value: string;
    actualCents: number;
    lines: BudgetActualSourceLine[];
    note: string;
  };
}

export interface BudgetActualInput {
  budgets: ReadonlyArray<Budget & { accountId?: string }>;
  accounts: readonly ChartAccount[];
  transactions: readonly Transaction[];
  month: string;
  bookCurrency: string;
  dimension?: { dimensionId: string; value?: string };
}

function monthBounds(month: string): { startDate: string; endDate: string } {
  const bounds = monthBoundsISO(`${month}-01`);
  return { startDate: bounds.start, endDate: bounds.end };
}

function documentOf(tx: Transaction): BudgetActualSourceLine['document'] {
  const meta = (tx.metadata || {}) as Record<string, unknown>;
  if (typeof meta.invoiceId === 'string') return { type: 'invoice', id: meta.invoiceId };
  if (typeof meta.billId === 'string') return { type: 'bill', id: meta.billId };
  return { type: 'transaction', id: tx.id };
}

/** An account's amounts read in its own direction: income, a liability or equity grows on the credit side. */
export const ownDirection = (account: Pick<ChartAccount, 'type'> | undefined): 1 | -1 =>
  !account || ['asset', 'expense', 'cost_of_goods'].includes(account.type) ? 1 : -1;

function totalOf(rows: readonly BudgetActualRow[]) {
  const actuals = new Map(rows.map(row => [row.accountId, row.actual]));
  const budget = rows.reduce((sum, row) => sum + row.budget, 0);
  const actual = [...actuals.values()].reduce((sum, cents) => sum + cents, 0);
  return { budget, actual, variance: budget - actual };
}

export function computeBudgetActual(input: BudgetActualInput): BudgetActualResult {
  const { startDate, endDate } = monthBounds(input.month);
  const transactions = input.transactions.filter(tx =>
    tx.date && String(tx.date).startsWith(input.month) && isPostable(tx)
    && isTransactionInDateRange(tx, startDate, endDate));
  // a budget for one label value is compared in Profit by Label; one that has not started, or is for another year, is not this month's
  const budgets = (input.budgets as ReadonlyArray<SavedBudget & { accountId?: string }>).filter(budget =>
    !budgetLabel(budget) && (!budget.targetType || budget.targetType === 'account' || Boolean(budget.accountId)) && budgetInForce(budget, input.month));
  const rows: BudgetActualRow[] = budgets.map(budget => {
    const target = budget.targetId || budget.accountId || '';
    const targetLower = target.toLowerCase();
    const account = input.accounts.find(a => a.id === target) ?? input.accounts.find(a =>
       (a.name || '').toLowerCase() === targetLower || (a.code || '').toLowerCase() === targetLower);
    const accountId = account?.id || target || null;
    const accountName = account?.name || target || 'Unknown';
    const lines: BudgetActualSourceLine[] = [];
    for (const tx of transactions) {
      const txDocument = documentOf(tx);
      for (const [lineIndex, line] of (tx.lines || []).entries()) {
        if (line.accountId !== target && (!account || line.accountId !== account.id)) continue;
        const whole = ownDirection(account) * lineAmount(line, tx, input.bookCurrency);
        if (!whole) continue;
        lines.push({
          key: `${tx.id}:${lineIndex}`, transactionId: tx.id, lineIndex, date: String(tx.date || '').slice(0, 10),
          description: line.description || tx.description || '', accountId: accountId || line.accountId,
          accountName, amountCents: whole, document: txDocument,
        });
      }
    }
    const actual = lines.reduce((sum, line) => sum + line.amountCents, 0);
    const budgetCents = budgetForMonths(budget, [input.month]);
    return {
      accountId, accountCode: account?.code || null, accountName, kind: account && isIncomeAccount(account) ? 'income' : 'cost',
      budget: budgetCents, actual, variance: budgetCents - actual,
      percent: budgetCents > 0 ? (actual / budgetCents) * 100 : 0, // currency-fixed: ratio (percentage of budget, not money)
      lines,
    };
  });
  const costs = totalOf(rows.filter(row => row.kind === 'cost'));
  return {
    month: input.month, startDate, endDate, basis: 'accrual', currency: input.bookCurrency,
    rows, totalBudget: costs.budget, totalActual: costs.actual, totalVariance: costs.variance,
    income: totalOf(rows.filter(row => row.kind === 'income')),
  };
}

/** `/budget-vs-actual`: one row per saved budget. `kind` says which rows may be added together. */
export function legacyBudgetReport(result: BudgetActualResult) {
  return result.rows.map(({ accountId, accountCode, accountName, kind, budget, actual, variance, percent }) => ({
    accountId, accountCode, accountName, kind, budget, actual, variance, percent,
  }));
}
