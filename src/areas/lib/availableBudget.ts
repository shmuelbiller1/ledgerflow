/**
 * Available budget (M-20): when money is about to be spent on an account, how much of its budget is
 * left for the period that date falls in (a month, a quarter or a year, as the budget is set), and
 * whether this amount would go over. Spent is what the books already show on the account in that
 * period (src/lib/budgetActual.ts); the budget is the same amount the Budget vs Actual report uses.
 */
import { monthTitle, shortMonth } from './monthTitle';
import type { ChartAccount, DimensionNode, Transaction } from '../types';
import { budgetAccount, budgetMonthAmount, computeBudgetActual, type SavedBudget } from './budgetActual';
import { budgetLabel } from './budgetByLabel';
import { lineHasLabel } from './dimensionUtils';
import { lineAllocationParts } from './labelShares';
import { lineAmount } from './txFilters';
import { budgetPeriodMonths } from './bookAlerts';
import { naturalNet, sumActivity, withoutReplacedPostings, type ActivityByMonth, type PreviewLock } from './periodActivity';
import { reportWords } from '../locales/areas/report-words';

export interface AvailableBudget {
  name: string;
  /** e.g. "October 2026", "Oct–Dec 2026", "2026" */
  period: string;
  budgetCents: number;
  spentCents: number;
  leftCents: number;
  /** this amount would take spending past the budget */
  wouldExceed: boolean;
}

const short = (month: string) => shortMonth(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1));

function label(months: string[]): string {
  const [y1, m1] = [months[0].slice(0, 4), Number(months[0].slice(5, 7))];
  const last = months[months.length - 1];
  const y2 = last.slice(0, 4);
  if (months.length === 1) return monthTitle(months[0]);
  if (months.length === 12 && m1 === 1) return y1;
  return y1 === y2 ? `${short(months[0])}–${short(last)} ${y1}` : `${short(months[0])} ${y1}–${short(last)} ${y2}`;
}

const lastDay = (month: string) => {
  const [y, m] = [Number(month.slice(0, 4)), Number(month.slice(5, 7))];
  const days = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  return `${month}-${String(days).padStart(2, '0')}`;
};

/** The budget left on `accountId` for the period `date` falls in, or null when it has no budget then. */
export function availableBudget(input: {
  budgets: SavedBudget[]; accounts: ChartAccount[]; transactions: Transaction[];
  accountId: string; date: string; addingCents?: number;
  /** the document being edited: its own posting is not counted as already spent */
  excludeDocumentId?: string;
  /**
   * L-123 step 3e: the activity per month that includes the server's months (useServerActivity), given only when the
   * loaded entries are capped: spent is then the account's net movement in the period from it. That activity already
   * leaves the edited document out, on the server's months too (useServerActivity's excludeDocumentId), so a posting
   * older than the loaded entries is not counted twice. Without it, spent is summed from the loaded entries as before.
   */
  activity?: ActivityByMonth;
  /** #444: the workspace lock, so a posting on a locked day stays in its period and its reversal lands today */
  lock?: PreviewLock;
  /** the books' currency */
  homeCurrency: string | undefined;
}): AvailableBudget | null {
  if (!input.accountId || !/^\d{4}-\d{2}-\d{2}/.test(input.date)) return null;
  const month = input.date.slice(0, 7);
  const account = input.accounts.find(a => a.id === input.accountId);
  if (!account) return null;
  const exclude = input.excludeDocumentId;
  const transactions = exclude ? withoutReplacedPostings(input.transactions, exclude, input.transactions, input.lock, input.homeCurrency) : input.transactions;
  for (const budget of input.budgets) {
    if (budget.targetType !== 'account') continue;
    const target = String(budget.targetId).toLocaleLowerCase();
    if (budget.targetId !== account.id && target !== account.name.toLocaleLowerCase() && target !== String(account.code || '').toLocaleLowerCase()) continue;
    const months = budgetPeriodMonths(budget, month);
    if (!months) continue;
    const budgetCents = months.reduce((sum, m) => sum + budgetMonthAmount(budget, m), 0);
    if (budgetCents <= 0) continue;
    if (input.activity) {
      const [first, last] = [months[0], months[months.length - 1]];
      const spentCents = naturalNet(account, sumActivity(input.activity, first, last, id => id === account.id, a => a.net));
      const leftCents = budgetCents - spentCents;
      return { name: budget.name || account.name, period: label(months), budgetCents, spentCents, leftCents, wouldExceed: (input.addingCents || 0) > leftCents };
    }
    const result = computeBudgetActual(budget, input.accounts, transactions, [{ id: 'period', label: reportWords.t('availableBudget.period'), startDate: `${months[0]}-01`, endDate: lastDay(months[months.length - 1]) }], input.homeCurrency);
    if (!result) continue;
    const spentCents = result.columns[0].actualCents;
    const leftCents = budgetCents - spentCents;
    return { name: budget.name || account.name, period: label(months), budgetCents, spentCents, leftCents, wouldExceed: (input.addingCents || 0) > leftCents };
  }
  return null;
}

export interface BudgetNow { account: ChartAccount; period: string; budgetCents: number; spentCents: number }

/** The months a budget is shown for: its period that holds `today`, or the only (or first) one when today is outside it. */
export function budgetMonthsNow(budget: SavedBudget, today: string): string[] | null {
  const own = /^\d{4}(-\d{2})?$/.test(budget.period) ? `${budget.period.slice(0, 4)}-${budget.period.slice(5, 7) || '01'}` : (budget.startDate || budget.createdAt || '').slice(0, 7);
  return budgetPeriodMonths(budget, today.slice(0, 7)) ?? budgetPeriodMonths(budget, own);
}

/**
 * One saved budget as the Budgets screen shows it: its amount and what the books show on its account in the same period,
 * never over the whole history. A label budget counts only that label's share of each line. `activity` as in
 * `availableBudget`; it knows no labels, so a label budget is always summed from the entries. Null when the account is
 * not found (or two share its name).
 */
export function budgetNow(input: {
  budget: SavedBudget; accounts: ChartAccount[]; transactions: Transaction[]; today: string;
  homeCurrency: string | undefined; nodes?: DimensionNode[]; activity?: ActivityByMonth;
}): BudgetNow | null {
  const { budget, homeCurrency } = input;
  const months = budgetMonthsNow(budget, input.today);
  const account = budget.targetType === 'account' && typeof budget.targetId === 'string' ? budgetAccount(budget.targetId, input.accounts) : undefined;
  if (!months || !account) return null;
  const [first, last] = [months[0], months[months.length - 1]];
  const budgetCents = months.reduce((sum, m) => sum + budgetMonthAmount(budget, m), 0);
  const tag = budgetLabel(budget);
  if (input.activity && !tag) {
    return { account, period: label(months), budgetCents, spentCents: naturalNet(account, sumActivity(input.activity, first, last, id => id === account.id, a => a.net)) };
  }
  const transactions = tag ? input.transactions.map(t => ({ ...t, lines: (t.lines || [])
    .flatMap(l => lineAllocationParts(l, [tag.dimensionId], lineAmount(l, t, homeCurrency)))
    .filter(l => lineHasLabel(l, t, tag, input.nodes || [])) })) : input.transactions;
  const result = computeBudgetActual(budget, input.accounts, transactions, [{ id: 'period', label: '', startDate: `${first}-01`, endDate: lastDay(last) }], homeCurrency);
  return result && { account, period: label(months), budgetCents, spentCents: result.columns[0].actualCents };
}
