/**
 * Section F financial answers: the budget explanation uses the same reader as `/budget-vs-actual`,
 * so the report and the explanation can never disagree about the period, currency or variance.
 * It stays in its own module until a route exposes it.
 */
import { lineLabelShares, UNLABELLED } from '../../lib/labelShares';
import { lineAmount } from '../../lib/txFilters';
import { computeBudgetActual, type BudgetActualInput, type BudgetActualResult } from './budgetActual';

export function explainBudgetActual(input: BudgetActualInput):
  BudgetActualResult & { filter: { workspaceId?: string; month: string; dimensionId?: string; value?: string }; completeness: 'activity'; lines: BudgetActualResult['rows'][number]['lines']; totalCents: number; entries: number } {
  const report = computeBudgetActual({ ...input, dimension: undefined });
  const byId = new Map(input.transactions.map(tx => [tx.id, tx]));
  const dimension = input.dimension;
  const rows = report.rows.map(row => {
    if (!dimension) return row;
    const lines: BudgetActualResult['rows'][number]['lines'] = [];
    for (const base of row.lines) {
      const tx = byId.get(base.transactionId);
      const whole = tx?.lines?.[base.lineIndex];
      if (!tx || !whole) { lines.push({ ...base, dimensionValue: UNLABELLED }); continue; }
      const hasSplit = Array.isArray(whole.splitAllocations)
        && whole.splitAllocations.some(allocation => allocation?.dimensions?.[dimension.dimensionId]);
      for (const [shareIndex, share] of lineLabelShares(whole, tx, dimension.dimensionId, input.bookCurrency).entries()) {
        const part = Math.max(0, lineAmount(share.line, tx, input.bookCurrency));
        if (!part) continue;
        lines.push({
          ...base, key: hasSplit ? `${base.transactionId}:${base.lineIndex}:${shareIndex}` : base.key, amountCents: part,
          description: share.line.description || base.description, dimensionValue: share.value, ...(hasSplit ? { splitAllocation: true } : {}),
        });
      }
    }
    const byValue = new Map<string, NonNullable<BudgetActualResult['rows'][number]['dimensions']>[number]>();
    for (const line of lines) {
      const value = line.dimensionValue || UNLABELLED;
      const share = byValue.get(value) || { value, actualCents: 0, lines: [] };
      share.actualCents += line.amountCents;
      share.lines.push(line);
      byValue.set(value, share);
    }
    return {
      ...row, lines,
      dimensions: [...byValue.values()].sort((a, b) => a.value === UNLABELLED ? 1 : b.value === UNLABELLED ? -1 : a.value.localeCompare(b.value)),
      unassignedCents: byValue.get(UNLABELLED)?.actualCents || 0,
    };
  });
  const lines = rows.flatMap(row => row.lines);
  const dimensionScope = dimension?.value
    ? {
      dimensionId: dimension.dimensionId, value: dimension.value,
      actualCents: 0, lines: lines.filter(line => (line.dimensionValue || UNLABELLED) === dimension.value),
      note: 'The budget is for the account, not for this dimension value. This is the value\'s share of actual costs only.',
    }
    : undefined;
  if (dimensionScope) dimensionScope.actualCents = dimensionScope.lines.reduce((sum, line) => sum + line.amountCents, 0);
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
  };
}
