/**
 * Section F/G financial answers (#1470 G01-G03/G06): the budget explanation uses the same reader
 * as `/budget-vs-actual`, so the report and the explanation can never disagree about the period,
 * currency or variance. It adds the exact source lines, stored dimension allocations, explicit
 * unassigned costs and accounts that have actual activity but no saved budget.
 */
import { labelIn } from '../../lib/canonicalLineDimensions';
import { stableLabelValue } from '../../lib/dimensionUtils';
import { entriesByValueCode, lineLabelShares, UNLABELLED } from '../../lib/labelShares';
import { isPostable, isTransactionInDateRange, lineAmount } from '../../lib/txFilters';
import { monthBoundsISO } from '../../lib/calendarDate';
import type { DimensionNode, Transaction } from '../../types';
import { isIncomeAccount } from '../../lib/accountUtils';
import { computeBudgetActual, ownDirection, type BudgetActualInput, type BudgetActualResult, type BudgetActualSourceLine } from './budgetActual';

export interface BudgetUnbudgetedAccount {
  accountId: string;
  accountName: string;
  type: 'income' | 'expense';
  /** Net for the month, in the account's own direction: a refund lowers it. */
  actualCents: number;
  lines: BudgetActualSourceLine[];
  dimensions?: NonNullable<BudgetActualResult['rows'][number]['dimensions']>;
  unassignedCents?: number;
  note: string;
}

export interface BudgetActualExplanation extends BudgetActualResult {
  filter: { workspaceId?: string; month: string; dimensionId?: string; value?: string };
  completeness: 'activity';
  lines: BudgetActualSourceLine[];
  totalCents: number;
  entries: number;
  missingBudgets: {
    accounts: BudgetUnbudgetedAccount[];
    /** Costs and income are never added together. */
    costCents: number;
    incomeCents: number;
    note: string;
  };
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

/** Split one account's lines by the chosen dimension, allocation by allocation. */
function byDimension(
  baseLines: BudgetActualSourceLine[],
  byId: Map<string, Transaction>,
  dimension: { dimensionId: string; value?: string } | undefined,
  bookCurrency: string,
  direction: 1 | -1,
): { lines: BudgetActualSourceLine[]; dimensions?: NonNullable<BudgetActualResult['rows'][number]['dimensions']>; unassignedCents?: number } {
  if (!dimension) return { lines: baseLines };
  const lines: BudgetActualSourceLine[] = [];
  for (const base of baseLines) {
    const tx = byId.get(base.transactionId);
    const whole = tx?.lines?.[base.lineIndex];
    if (!tx || !whole) { lines.push({ ...base, dimensionValue: UNLABELLED }); continue; }
    const hasSplit = Array.isArray(whole.splitAllocations)
      && whole.splitAllocations.some(allocation => labelIn(allocation?.dimensions, dimension.dimensionId));
    for (const [shareIndex, share] of lineLabelShares(whole, tx, dimension.dimensionId, bookCurrency).entries()) {
      const part = direction * lineAmount(share.line, tx, bookCurrency);
      if (!part) continue;
      lines.push({
        ...base, key: hasSplit ? `${base.transactionId}:${base.lineIndex}:${shareIndex}` : base.key, amountCents: part,
        description: share.line.description || base.description, dimensionValue: share.value, ...(hasSplit ? { splitAllocation: true } : {}),
      });
    }
  }
  const grouped = new Map<string, NonNullable<BudgetActualResult['rows'][number]['dimensions']>[number]>();
  for (const line of lines) {
    const value = line.dimensionValue || UNLABELLED;
    const share = grouped.get(value) || { value, actualCents: 0, lines: [] };
    share.actualCents += line.amountCents;
    share.lines.push(line);
    grouped.set(value, share);
  }
  return {
    lines,
    dimensions: [...grouped.values()].sort((a, b) => a.value === UNLABELLED ? 1 : b.value === UNLABELLED ? -1 : a.value.localeCompare(b.value)),
    unassignedCents: grouped.get(UNLABELLED)?.actualCents || 0,
  };
}

/** `values` are the workspace's label values: a line that names one by its name or another name counts with its code. */
export function explainBudgetActual(asked: BudgetActualInput, values: readonly DimensionNode[] = []): BudgetActualExplanation {
  const by = asked.dimension;
  const input = !by ? asked : {
    ...asked, transactions: entriesByValueCode(asked.transactions, by.dimensionId, values),
    dimension: { ...by, ...(by.value ? { value: stableLabelValue(by.value, by.dimensionId, values) } : {}) },
  };
  const report = computeBudgetActual({ ...input, dimension: undefined });
  const byId = new Map(input.transactions.map(tx => [tx.id, tx]));
  const dimension = input.dimension;
  const rows = report.rows.map(row => {
    const expanded = byDimension(row.lines, byId, dimension, input.bookCurrency, ownDirection(input.accounts.find(a => a.id === row.accountId)));
    return {
      ...row, lines: expanded.lines,
      ...(dimension ? { dimensions: expanded.dimensions || [], unassignedCents: expanded.unassignedCents || 0 } : {}),
    };
  });

  // G03: an account with actual activity but no saved budget is shown as missing a budget. It is
  // never given an invented zero budget or a variance against a budget that does not exist.
  const { startDate, endDate } = monthBounds(input.month);
  const budgetedAccounts = new Set<string>();
  for (const row of report.rows) {
    if (row.accountId) budgetedAccounts.add(row.accountId);
  }
  const unbudgetedLinesByAccount = new Map<string, BudgetActualSourceLine[]>();
  for (const tx of input.transactions) {
    if (!tx.date || !String(tx.date).startsWith(input.month) || !isPostable(tx)
      || !isTransactionInDateRange(tx, startDate, endDate)) continue;
    const doc = documentOf(tx);
    for (const [lineIndex, line] of (tx.lines || []).entries()) {
      const debit = lineAmount(line, tx, input.bookCurrency);
      if (!debit || budgetedAccounts.has(line.accountId)) continue;
      const account = input.accounts.find(a => a.id === line.accountId);
      // Budgets are kept for income and expense accounts; a balance-sheet movement is not a
      // missing budget and must not be reported as one.
      if (!account || (account.type !== 'expense' && account.type !== 'cost_of_goods' && !isIncomeAccount(account))) continue;
      const source: BudgetActualSourceLine = {
        key: `${tx.id}:${lineIndex}`, transactionId: tx.id, lineIndex, date: String(tx.date || '').slice(0, 10),
        description: line.description || tx.description || '', accountId: line.accountId,
        accountName: account.name || line.accountName || line.accountId, amountCents: ownDirection(account) * debit, document: doc,
      };
      unbudgetedLinesByAccount.set(line.accountId, [...(unbudgetedLinesByAccount.get(line.accountId) || []), source]);
    }
  }
  const missingAccounts: BudgetUnbudgetedAccount[] = [...unbudgetedLinesByAccount.entries()]
    .map(([accountId, baseLines]) => {
      const account = input.accounts.find(a => a.id === accountId);
      const type: BudgetUnbudgetedAccount['type'] = account && isIncomeAccount(account) ? 'income' : 'expense';
      const expanded = byDimension(baseLines, byId, dimension, input.bookCurrency, ownDirection(account));
      const actualCents = baseLines.reduce((sum, line) => sum + line.amountCents, 0);
      return {
        accountId,
        accountName: account?.name || baseLines[0]?.accountName || accountId,
        type,
        actualCents,
        lines: expanded.lines,
        ...(dimension ? { dimensions: expanded.dimensions || [], unassignedCents: expanded.unassignedCents || 0 } : {}),
        note: actualCents === 0
          ? 'No budget exists for this account in this month. Its entries cancel out to zero. No variance is calculated.'
          : 'No budget exists for this account in this month. No variance is calculated.',
      };
    })
    .sort((a, b) => a.accountName.localeCompare(b.accountName) || a.accountId.localeCompare(b.accountId));

  const missingTotal = (type: BudgetUnbudgetedAccount['type']) => missingAccounts
    .reduce((sum, account) => account.type === type ? sum + account.actualCents : sum, 0);

  // two budgets on one account show the same entries: each is evidence once
  const once = [...new Map(rows.map(row => [row.accountId, row])).values()];
  const lines = once.flatMap(row => row.lines);
  const scoped = (kind: 'income' | 'cost') => once.filter(row => row.kind === kind)
    .flatMap(row => row.lines).reduce((sum, line) => (line.dimensionValue || UNLABELLED) === dimension?.value ? sum + line.amountCents : sum, 0);
  const dimensionScope = dimension?.value
    ? {
      dimensionId: dimension.dimensionId, value: dimension.value,
      actualCents: scoped('cost'), incomeCents: scoped('income'), lines: lines.filter(line => (line.dimensionValue || UNLABELLED) === dimension.value),
      note: 'The budget is for the account, not for this dimension value. This is the value\'s share of actual costs only; its income is apart.',
    }
    : undefined;
  return {
    ...report, rows,
    ...(dimensionScope ? { dimensionScope } : {}),
    filter: {
      ...(dimension ? { dimensionId: dimension.dimensionId, ...(dimension.value ? { value: dimension.value } : {}) } : {}),
      month: input.month,
    },
    completeness: 'activity',
    lines,
    totalCents: report.totalActual,
    entries: new Set(lines.map(line => line.transactionId)).size,
    missingBudgets: {
      accounts: missingAccounts,
      costCents: missingTotal('expense'),
      incomeCents: missingTotal('income'),
      note: missingAccounts.length
        ? 'Actual activity on these accounts has no saved budget in this month; it is kept separate from budgeted variance. Refunds lower these amounts; income and costs are separate totals.'
        : 'Every account with actual activity in this month has a saved budget.',
    },
  };
}
