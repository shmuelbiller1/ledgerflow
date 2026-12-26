import type { BudgetActualSourceLine } from '../../../server/reports/budgetActual';
import type { explainBudgetActual } from '../../../server/reports/budgetActualExplain';
import { recordHash } from '../../../lib/recordLinks';

/** What `/budget-vs-actual/explain` answers: the full month's totals and rows, and one page of the entries behind them with their links. */
export function budgetExplanationAnswer({ explanation, workspaceId, page, pageSize, entityDimension }: {
  explanation: ReturnType<typeof explainBudgetActual>; workspaceId: string; page: number; pageSize: number;
  /** the label meant by the friendly name `entity`, when that was asked for */
  entityDimension?: string;
}) {
  // Paged evidence covers every reported activity line: budgeted account rows and accounts
  // with activity but no saved budget (their lines are kept out of budgeted rows/variance).
  const allLines = [
    ...explanation.lines,
    ...explanation.missingBudgets.accounts.flatMap(account => account.lines),
  ].sort((a, b) =>
    a.date.localeCompare(b.date) || a.transactionId.localeCompare(b.transactionId)
    || a.lineIndex - b.lineIndex || a.key.localeCompare(b.key));
  const totalLines = allLines.length;
  const totalPages = Math.max(1, Math.ceil(totalLines / pageSize));
  const pageLines = allLines.slice((page - 1) * pageSize, page * pageSize);
  const sourceLinks = pageLines.map((line: BudgetActualSourceLine) => ({
    lineKey: line.key, transactionId: line.transactionId, lineIndex: line.lineIndex,
    ...(line.document ? { document: line.document } : {}),
    openEntries: `#${recordHash({ type: 'transaction', id: line.transactionId })}`,
    ...(line.document ? { openSource: `#${recordHash({ type: line.document.type, id: line.document.id })}` } : {}),
  }));
  const rows = explanation.rows.map(row => ({
    accountId: row.accountId, accountCode: row.accountCode, accountName: row.accountName,
    kind: row.kind, budget: row.budget, actual: row.actual, variance: row.variance, percent: row.percent,
    lineCount: row.lines.length,
    ...(row.dimensions ? {
      dimensions: row.dimensions.map(share => ({ value: share.value, actualCents: share.actualCents, lineCount: share.lines.length })),
      unassignedCents: row.unassignedCents || 0,
    } : {}),
  }));
  const missingBudgets = {
    ...explanation.missingBudgets,
    accounts: explanation.missingBudgets.accounts.map(account => ({
      accountId: account.accountId, accountName: account.accountName, type: account.type, actualCents: account.actualCents,
      lineCount: account.lines.length, note: account.note,
      ...(account.dimensions ? {
        dimensions: account.dimensions.map(share => ({ value: share.value, actualCents: share.actualCents, lineCount: share.lines.length })),
        unassignedCents: account.unassignedCents || 0,
      } : {}),
    })),
  };
  return {
    workspaceId, month: explanation.month,
    period: { month: explanation.month, startDate: explanation.startDate, endDate: explanation.endDate },
    basis: explanation.basis, currency: explanation.currency,
    budget: explanation.totalBudget, actual: explanation.totalActual, variance: explanation.totalVariance,
    totals: {
      budget: explanation.totalBudget, actual: explanation.totalActual, variance: explanation.totalVariance,
      income: explanation.income,
      unbudgetedCosts: explanation.missingBudgets.costCents,
      unbudgetedIncome: explanation.missingBudgets.incomeCents,
    },
    // Same rule as /budget-vs-actual; said here because Flo quotes these figures.
    actualNote: 'Actual is the net for the month: refunds and credits lower it. Budget, actual and variance add up the cost accounts; income is given apart in totals.income.',
    rows, missingBudgets,
    lines: pageLines,
    sourceLinks,
    page: { page, pageSize, totalLines, totalPages, hasMore: page < totalPages },
    filter: { ...explanation.filter, workspaceId, ...(entityDimension ? { entityDimension: true, dimensionId: entityDimension } : {}) },
    completeness: explanation.completeness,
    totalCents: explanation.totalCents, entries: explanation.entries,
    ...(explanation.dimensionScope ? {
      dimensionScope: {
        dimensionId: explanation.dimensionScope.dimensionId, value: explanation.dimensionScope.value,
        actualCents: explanation.dimensionScope.actualCents, incomeCents: explanation.dimensionScope.incomeCents, lineCount: explanation.dimensionScope.lines.length,
        note: explanation.dimensionScope.note,
      },
    } : {}),
  };
}
