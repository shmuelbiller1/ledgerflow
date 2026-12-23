import { booksCurrency } from '../../lib/bookCurrency';
import type { Firestore, Transaction as FirestoreTransaction } from '../db/firestore';
import { budgetLabel } from '../../lib/budgetByLabel';
import type { ChartAccount, Transaction } from '../../types';
import { balancesAsOf, sumEntries } from './balanceService';
import { budgetMonthAmount, type SavedBudget } from '../../lib/budgetActual';
import { budgetPeriodMonths } from '../../lib/bookAlerts';
import { transactionDate } from '../../lib/txFilters';
import { formatMoney as formatCurrency } from '../../lib/moneyFormat';

/**
 * EG-4: the budget check when entries post (a bill, an expense, a journal: POST /transactions, /transactions/bulk and
 * /documents/:type/:id/post). For every account budget (Budgets → BudgetManager: targetType 'account', targetId the
 * account's id, name or code) on an expense or cost-of-goods account the request posts to, over the budget period
 * that holds the entry's date (budgetPeriodMonths, as the S-10 alert): actual = the account's movement over the whole
 * period from balancesAsOf (end of period minus the day before it starts, base currency, debit positive), plus this
 * request's net on the account (a bill's update reverses its old entry in the same request, so only the change
 * counts). Over the budget, and this request adds to it: a warning. The workspace's `budgetControl` decides:
 * 'warn' (the default) answers `budgetWarnings` and posts; 'block' refuses (409 with the first warning's words);
 * 'off' checks nothing. Only an owner changes it (PUT /workspaces/:id/budget-control; not in lf_rules allowed_keys).
 * A hard block must be evaluated on the same serializable connection as the posting.
 */
export type BudgetControl = 'off' | 'warn' | 'block';
export const BUDGET_CONTROLS: BudgetControl[] = ['off', 'warn', 'block'];

export interface BudgetWarning {
  budgetId: string;
  accountId: string;
  accountName: string;
  startDate: string;
  endDate: string;
  budgetCents: number;
  actualCents: number;
  thisCents: number;
  totalCents: number;
  overCents: number;
  message: string;
}

export class BudgetBlocked extends Error {
  readonly status = 409;
  readonly code = 'BUDGET_BLOCKED';
  constructor(readonly warnings: BudgetWarning[]) {
    super(warnings[0].message);
    this.name = 'BudgetBlocked';
  }
}

export function budgetControlOf(workspace: Record<string, unknown> | undefined): BudgetControl {
  const value = workspace?.budgetControl;
  return BUDGET_CONTROLS.includes(value as BudgetControl) ? value as BudgetControl : 'warn';
}

const DAY = 86_400_000;
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
/** the last day of a YYYY-MM month: the day before the next month's first */
const monthEnd = (month: string) => {
  const [y, m] = [Number(month.slice(0, 4)), Number(month.slice(5, 7))];
  return shift(m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`, -1);
};

/**
 * The warnings for these entries (empty when nothing goes over or control is 'off'). Pass the writer transaction
 * for authoritative checks; without it this is an advisory pool read only. Never read through the pool while
 * holding a writer connection.
 */
export async function budgetWarningsFor(db: Firestore, workspaceId: string, workspace: Record<string, unknown> | undefined, entries: Transaction[], transaction?: FirestoreTransaction): Promise<BudgetWarning[]> {
  if (budgetControlOf(workspace) === 'off' || entries.length === 0) return [];
  const budgetsQuery = db.collection('budgets').where('workspaceId', '==', workspaceId);
  const budgetsSnap = transaction ? await transaction.get(budgetsQuery) : await budgetsQuery.get();
  const budgets = budgetsSnap.docs
    .map(d => ({ ...d.data(), id: d.id }) as SavedBudget)
    // EU-E5: a budget for one label value (metadata.label) is not an account-wide limit; it is compared in Profit
    // by Label only, until enforcement can be scoped to the label
    .filter(b => b.targetType === 'account' && typeof b.targetId === 'string' && !budgetLabel(b as { metadata?: unknown }));
  if (budgets.length === 0) return [];
  const touched = new Set(entries.flatMap(tx => (tx.lines || []).map(l => l?.accountId)).filter(Boolean));
  const accountsQuery = db.collection('chartAccounts').where('workspaceId', '==', workspaceId);
  const accountsSnap = transaction ? await transaction.get(accountsQuery) : await accountsQuery.get();
  const accounts = accountsSnap.docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
  const currency = booksCurrency(workspace);
  const warnings: BudgetWarning[] = [];
  for (const budget of budgets) {
    const targetId = typeof budget.targetId === 'string' ? budget.targetId : '';
    if (!targetId) continue;
    const target = targetId.toLocaleLowerCase();
    const matches = accounts.filter(a => a.id === targetId || (typeof a.name === 'string' && a.name.toLocaleLowerCase() === target) || (typeof a.code === 'string' && a.code.toLocaleLowerCase() === target));
    const account = matches.find(a => a.id === budget.targetId) || (matches.length === 1 ? matches[0] : undefined);
    if (!account || !touched.has(account.id) || !['expense', 'cost_of_goods'].includes(account.type)) continue;
    const months = new Set(entries.filter(tx => (tx.lines || []).some(l => l?.accountId === account.id)).map(tx => transactionDate(tx).slice(0, 7)).filter(Boolean));
    const seen = new Set<string>();
    for (const month of months) {
      const span = budgetPeriodMonths(budget, month);
      if (!span || seen.has(span[0])) continue;
      seen.add(span[0]);
      const budgetCents = span.reduce((sum, m) => sum + budgetMonthAmount(budget, m), 0);
      if (budgetCents <= 0) continue;
      const startDate = `${span[0]}-01`, endDate = monthEnd(span[span.length - 1]);
      const inPeriod = entries.filter(tx => { const d = transactionDate(tx); return d >= startDate && d <= endDate; });
      const thisCents = sumEntries(inPeriod, [], currency).accounts[account.id] || 0;
      if (thisCents <= 0) continue;
      let actualCents: number;
      if (transaction) {
        // Read the period's committed postings on the writer's serializable connection. Concurrent postings
        // now conflict/retry instead of both relying on an outside-the-transaction budget snapshot.
        const actualQuery = db.collection('transactions').where('workspaceId', '==', workspaceId)
          .where('date', '>=', startDate).where('date', '<', shift(endDate, 1));
        const actualSnap = await transaction.get(actualQuery);
        actualCents = sumEntries(actualSnap.docs.map(d => ({ ...d.data(), id: d.id } as Transaction)), [], currency).accounts[account.id] || 0;
      } else {
        const [end, before] = await Promise.all([balancesAsOf(db, workspaceId, endDate).then(b => b.accounts), balancesAsOf(db, workspaceId, shift(startDate, -1)).then(b => b.accounts)]);
        actualCents = (end[account.id] || 0) - (before[account.id] || 0);
      }
      const totalCents = actualCents + thisCents;
      if (totalCents <= budgetCents) continue;
      const money = (c: number) => formatCurrency(c, currency);
      warnings.push({
        budgetId: budget.id, accountId: account.id, accountName: account.name, startDate, endDate,
        budgetCents, actualCents, thisCents, totalCents, overCents: totalCents - budgetCents,
        message: `Over the budget for ${account.name} (${startDate} to ${endDate}): budget ${money(budgetCents)}, spent ${money(actualCents)}, this ${money(thisCents)} → ${money(totalCents)}, ${money(totalCents - budgetCents)} over`,
      });
    }
  }
  return warnings;
}

/** Inside the save, with the workspace as the save read it: 'block' refuses (BudgetBlocked), 'off' drops them, 'warn' keeps them. */
export function enforceBudgetControl(workspace: Record<string, unknown> | undefined, warnings: BudgetWarning[]): BudgetWarning[] {
  const control = budgetControlOf(workspace);
  if (control === 'off') return [];
  if (control === 'block' && warnings.length > 0) throw new BudgetBlocked(warnings);
  return warnings;
}
