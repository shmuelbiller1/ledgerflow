/**
 * EU-E5: budgets by label. A budget may carry one label value (kept in its `metadata.label`, a field budgets
 * already allow — no database change). Profit by Label then shows each value's budgeted result next to its actual:
 * income budgets add, cost and expense budgets subtract, each for the months the period covers, by the rule every budget
 * report keeps (budgetForMonths): the parts of a quarter or a year add up to exactly its amount.
 */
import type { Budget, ChartAccount, DimensionNode } from '../types';
import { stableLabelValue, valuesSharingName } from './dimensionUtils';
import { isIncomeAccount } from './accountUtils';
import { budgetAccount, budgetForMonths } from './budgetActual';
import { splitReportPeriods } from './reportColumns';

export interface BudgetLabel { dimensionId: string; value: string }

export function budgetLabel(budget: Pick<Budget, never> & { metadata?: unknown }): BudgetLabel | null {
  const label = (budget.metadata as { label?: Partial<BudgetLabel> } | undefined)?.label;
  return label && typeof label.dimensionId === 'string' && typeof label.value === 'string' && label.dimensionId && label.value
    ? { dimensionId: label.dimensionId, value: label.value } : null;
}

/**
 * The one value a budget's label means, as a comparable key — or null when it is a shared name. Then the budget is
 * credited to none of the values sharing it (AI #1 on #1349: a budget saved as "North", P1's name and P3's alias,
 * was P1's budget and variance), and the report lists it as not attributed (unattributedBudgets).
 */
export function budgetValueKey(raw: string, dimensionId: string, nodes: readonly DimensionNode[] = []): string | null {
  if (valuesSharingName(raw, dimensionId, nodes).length) return null;
  return stableLabelValue(raw, dimensionId, nodes).normalize('NFC').toLowerCase();
}

interface BudgetPeriodInput {
  budgets: ReadonlyArray<Budget & { metadata?: unknown }>;
  accounts: readonly ChartAccount[];
  dimensionId: string;
  start: string;
  end: string;
  /** the workspace's label values, so a name and an id of the same value match (stableLabelValue) */
  nodes?: readonly DimensionNode[];
}

/** One account budget's contribution to the budgeted result over start..end (income +, costs −, integer cents). */
function budgetCents(b: Budget, input: BudgetPeriodInput): number {
  if (b.targetType !== 'account') return 0;
  // only the months where the report's period and the budget's own dates overlap
  const own = b as { startDate?: string; endDate?: string };
  const from = own.startDate && own.startDate > input.start ? own.startDate : input.start;
  const to = own.endDate && own.endDate < input.end ? own.endDate : input.end;
  if (from > to) return 0;
  const months = splitReportPeriods(from, to, 'months').map(m => m.startDate.slice(0, 7));
  // the account by id, else by name or code when exactly one matches (as computeBudgetActual resolves it)
  const account = budgetAccount(String(b.targetId || ''), input.accounts);
  const sign = isIncomeAccount(account) ? 1 : account && ['expense', 'cost_of_goods'].includes(account.type) ? -1 : 0;
  return sign === 0 ? 0 : sign * budgetForMonths(b, months);
}

/**
 * The budgeted result (income − costs, integer cents) of one label value over start..end, or null when no budget
 * carries this label at all (then the report shows no budget row). A budget whose label is a shared name counts
 * for no value; so does every budget when the value asked for is itself a shared name.
 */
export function budgetedResult(input: BudgetPeriodInput & { value: string }): number | null {
  const tagged = input.budgets.filter(b => budgetLabel(b)?.dimensionId === input.dimensionId);
  if (!tagged.length) return null;
  const wanted = budgetValueKey(input.value, input.dimensionId, input.nodes);
  let cents = 0;
  for (const b of tagged) {
    const key = budgetValueKey(budgetLabel(b)?.value || '', input.dimensionId, input.nodes);
    if (wanted !== null && key === wanted) cents += budgetCents(b, input);
  }
  return cents;
}

/**
 * The budgets of this label that no value can be credited with, because their label is a name two or more values
 * share — one entry per stored value, with its budgeted result over start..end and the values it could mean.
 */
export function unattributedBudgets(input: BudgetPeriodInput): Array<{ value: string; cents: number; candidates: DimensionNode[] }> {
  const out = new Map<string, { value: string; cents: number; candidates: DimensionNode[] }>();
  for (const b of input.budgets) {
    const label = budgetLabel(b);
    if (label?.dimensionId !== input.dimensionId) continue;
    const candidates = valuesSharingName(label.value, input.dimensionId, input.nodes);
    if (!candidates.length) continue;
    const key = label.value.trim().normalize('NFC').toLowerCase();
    const entry = out.get(key) || { value: label.value.trim(), cents: 0, candidates };
    entry.cents += budgetCents(b, input);
    out.set(key, entry);
  }
  return [...out.values()];
}
