import type { AlgorithmContext } from '../../../lib/algorithms/types';
import { resolveWorkspaceProjectId } from '../../../lib/dimensionNodeActions';
import { resolveDimensionLabel } from '../../../lib/dimensionUtils';
import { UNLABELLED, lineLabelShares } from '../../../lib/labelShares';
import { lineAmount } from '../../../lib/txFilters';

export interface ProjectResult { name: string; incomeCents: number; costCents: number; netCents: number }

/**
 * Income and cost per project, from the lines' own project labels and the accounts they are posted to: a transfer
 * or a loan is neither, and a refund lowers what it refunds. A line without one takes the entry's; with neither it is left out. Best result first.
 */
export function projectResults(ctx: Pick<AlgorithmContext, 'transactions' | 'accounting' | 'reportingCurrency' | 'entities'>): ProjectResult[] {
  const { projects, dimensionNodes = [] } = ctx.entities || {};
  const names = new Map<string, string>();
  // a line may hold the project's id, its name or its label's id: all three are the one project
  const nameOf = (value: string) => {
    const known = names.get(value);
    if (known !== undefined) return known;
    const id = resolveWorkspaceProjectId([value], projects, dimensionNodes);
    const name = projects?.find(p => p.id === id)?.name || resolveDimensionLabel(dimensionNodes, 'project', value) || value;
    names.set(value, name);
    return name;
  };
  const byProject = new Map<string, { incomeCents: number; costCents: number }>();
  for (const tx of ctx.transactions) {
    for (const line of tx.lines || []) {
      const income = ctx.accounting.isRevenue(line.accountId);
      if (!income && !ctx.accounting.isExpense(line.accountId) && !ctx.accounting.isCOGS(line.accountId)) continue;
      for (const share of lineLabelShares(line, tx, 'project', ctx.reportingCurrency)) {
        const value = share.value === UNLABELLED ? tx.project?.trim() : share.value;
        if (!value) continue;
        const name = nameOf(value);
        const cents = lineAmount(share.line, tx, ctx.reportingCurrency);
        const sums = byProject.get(name) || { incomeCents: 0, costCents: 0 };
        if (income) sums.incomeCents -= cents;
        else sums.costCents += cents;
        byProject.set(name, sums);
      }
    }
  }
  return [...byProject]
    .map(([name, sums]) => ({ name, ...sums, netCents: sums.incomeCents - sums.costCents }))
    .sort((a, b) => b.netCents - a.netCents || a.name.localeCompare(b.name));
}
