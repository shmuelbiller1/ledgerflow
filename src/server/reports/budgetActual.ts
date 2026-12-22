/**
 * Section F (#1470 F03/F06 and the financial-answers section): one budget-vs-actual reader.
 *
 * The existing `/budget-vs-actual` route and the new explanation endpoint both call this module.
 * It keeps the route's accounting rules exactly: postable entries in the calendar month, each
 * matching line's positive debit amount in the workspace currency, the budget matched to its
 * account by id, name or code, and variance = budget - actual. It adds the exact transaction and
 * line references, plus the stored dimension allocation shares, so an explanation reconciles to
 * the report and to the source entries. It never invents a dimension-level budget: a budget is
 * kept for the account, and a dimension value gets its share of the actual cost only.
 */
import type { Budget, ChartAccount, Transaction } from '../../types';
import { isPostable, isTransactionInDateRange, lineAmount } from '../../lib/txFilters';
import { lineLabelShares, UNLABELLED } from '../../lib/labelShares';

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
  totalBudget: number;
  totalActual: number;
  totalVariance: number;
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
  const [year, rawMonth] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, rawMonth, 0)).getUTCDate();
  return { startDate: `${month}-01`, endDate: `${month}-${String(lastDay).padStart(2, '0')}` };
}

function documentOf(tx: Transaction): BudgetActualSourceLine['document'] {
  const meta = (tx.metadata || {}) as Record<string, unknown>;
  if (typeof meta.invoiceId === 'string') return { type: 'invoice', id: meta.invoiceId };
  if (typeof meta.billId === 'string') return { type: 'bill', id: meta.billId };
  return { type: 'transaction', id: tx.id };
}

export function computeBudgetActual(input: BudgetActualInput): BudgetActualResult {
  const { startDate, endDate } = monthBounds(input.month);
  const transactions = input.transactions.filter(tx =>
    tx.date && String(tx.date).startsWith(input.month) && isPostable(tx)
    && isTransactionInDateRange(tx, startDate, endDate));
  const rows: BudgetActualRow[] = input.budgets.map(budget => {
    const target = budget.targetId || budget.accountId || '';
    const targetLower = target.toLowerCase();
    const account = input.accounts.find(a =>
      a.id === target || (a.name || '').toLowerCase() === targetLower || (a.code || '').toLowerCase() === targetLower);
    const accountId = account?.id || target || null;
    const accountName = account?.name || target || 'Unknown';
    const lines: BudgetActualSourceLine[] = [];
    for (const tx of transactions) {
      const txDocument = documentOf(tx);
      for (const [lineIndex, line] of (tx.lines || []).entries()) {
        if (line.accountId !== target && (!account || line.accountId !== account.id)) continue;
        const whole = Math.max(0, lineAmount(line, tx, input.bookCurrency));
        if (!whole) continue;
        if (!input.dimension) {
          lines.push({
            key: `${tx.id}:${lineIndex}`, transactionId: tx.id, lineIndex, date: String(tx.date || '').slice(0, 10),
            description: line.description || tx.description || '', accountId: accountId || line.accountId,
            accountName, amountCents: whole, document: txDocument,
          });
          continue;
        }
        const hasSplit = Array.isArray(line.splitAllocations)
          && line.splitAllocations.some(allocation => allocation?.dimensions?.[input.dimension!.dimensionId]);
        const shares = lineLabelShares(line, tx, input.dimension.dimensionId, input.bookCurrency);
        for (const [shareIndex, share] of shares.entries()) {
          const part = Math.max(0, lineAmount(share.line, tx, input.bookCurrency));
          if (!part) continue;
          lines.push({
            key: hasSplit ? `${tx.id}:${lineIndex}:${shareIndex}` : `${tx.id}:${lineIndex}`, transactionId: tx.id,
            lineIndex, date: String(tx.date || '').slice(0, 10), description: share.line.description || tx.description || '',
            accountId: accountId || share.line.accountId, accountName, amountCents: part, document: txDocument,
            dimensionValue: share.value, ...(hasSplit ? { splitAllocation: true } : {}),
          });
        }
      }
    }
    const actual = lines.reduce((sum, line) => sum + line.amountCents, 0);
    const row: BudgetActualRow = {
      accountId, accountCode: account?.code || null, accountName,
      budget: budget.amountCents, actual, variance: budget.amountCents - actual,
      percent: budget.amountCents > 0 ? (actual / budget.amountCents) * 100 : 0,
      lines,
    };
    if (input.dimension) {
      const byValue = new Map<string, BudgetDimensionShare>();
      for (const line of lines) {
        const value = line.dimensionValue || UNLABELLED;
        const share = byValue.get(value) || { value, actualCents: 0, lines: [] };
        share.actualCents += line.amountCents;
        share.lines.push(line);
        byValue.set(value, share);
      }
      row.dimensions = [...byValue.values()].sort((a, b) => a.value === UNLABELLED ? 1 : b.value === UNLABELLED ? -1 : a.value.localeCompare(b.value));
      row.unassignedCents = byValue.get(UNLABELLED)?.actualCents || 0;
    }
    return row;
  });
  const totalBudget = rows.reduce((sum, row) => sum + row.budget, 0);
  const totalActual = rows.reduce((sum, row) => sum + row.actual, 0);
  let dimensionScope: BudgetActualResult['dimensionScope'];
  if (input.dimension?.value) {
    const lines = rows.flatMap(row => row.lines).filter(line => (line.dimensionValue || UNLABELLED) === input.dimension!.value);
    dimensionScope = {
      dimensionId: input.dimension.dimensionId,
      value: input.dimension.value,
      actualCents: lines.reduce((sum, line) => sum + line.amountCents, 0),
      lines,
      note: 'The budget is for the account, not for this dimension value. This is the value\'s share of actual costs only.',
    };
  }
  return {
    month: input.month, startDate, endDate, basis: 'accrual', currency: input.bookCurrency,
    rows, totalBudget, totalActual, totalVariance: totalBudget - totalActual,
    ...(dimensionScope ? { dimensionScope } : {}),
  };
}

/** `/budget-vs-actual` has returned these fields since before Section F; keep the exact shape. */
export function legacyBudgetReport(result: BudgetActualResult) {
  return result.rows.map(({ accountId, accountCode, accountName, budget, actual, variance, percent }) => ({
    accountId, accountCode, accountName, budget, actual, variance, percent,
  }));
}
