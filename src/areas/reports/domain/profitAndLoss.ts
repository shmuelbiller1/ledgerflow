/**
 * The profit and loss of one period, worked out in the browser from the entries it holds: shown until the server's own
 * answer is there. Every section's total is `calculateNetIncome`'s, the same as every other statement's.
 */
import type { ChartAccount, Transaction } from '../../../types';
import { calculateNetIncome, isPostable, isTransactionInDateRange, lineAmount } from '../../../lib/txFilters';
import { isCostOfGoods } from '../../../lib/costOfGoods';
import { accountGroupLayout, groupSubtotals, hasAccountGroups, visibleGroupRows } from '../../../lib/accountGroups';

/** A P&L line as the report holds it; `parentId` is only for account groups (K-14). */
export interface PLAccount { name: string; code?: string; balance: number; parentId?: string }
export interface PLSection { total: number; accounts: Record<string, PLAccount> }
export interface PLData {
  income: PLSection;
  cogs: PLSection;
  expense: PLSection;
  grossProfit: number;
  netIncome: number;
  orphanedLines?: Array<{ accountId: string; transactionId?: string; date?: string; amountCents: number }>;
  /** N-08: present on the server's cash-basis answer */
  basis?: 'cash';
  /** entries on receivables or payables without cash, left out on cash basis */
  leftOut?: number;
  /** RCC-1: present when the server applied a label filter: the filter in words, and what kind of figure it is */
  labelScope?: { expression: string; description: string; completeness: string; note: string };
}

export const emptyProfitAndLoss = (): PLData => ({
  income: { total: 0, accounts: {} }, cogs: { total: 0, accounts: {} }, expense: { total: 0, accounts: {} }, grossProfit: 0, netIncome: 0,
});

/** Which section an account belongs to, and the sign that makes its usual balance positive; null for the balance sheet's. */
function sectionOf(account: ChartAccount): ['income' | 'cogs' | 'expense', 1 | -1] | null {
  // `revenue` is how some imported charts name income
  if (account.type === 'income' || (account.type as string) === 'revenue') return ['income', -1];
  if (isCostOfGoods(account)) return ['cogs', 1];
  return account.type === 'expense' ? ['expense', 1] : null;
}

export function profitAndLoss(transactions: Transaction[], accounts: ChartAccount[], start: string, end: string, currency: string): PLData {
  const statement = emptyProfitAndLoss();
  if (!Array.isArray(transactions) || !Array.isArray(accounts)) return statement;
  const byId = new Map(accounts.map(account => [account.id, account]));
  for (const entry of transactions) {
    if (!isPostable(entry) || !isTransactionInDateRange(entry, start, end)) continue;
    for (const line of entry.lines || []) {
      const amount = lineAmount(line, entry, currency);
      const account = byId.get(line.accountId);
      if (!account) {
        (statement.orphanedLines ??= []).push({ accountId: line.accountId, transactionId: entry.id, date: entry.date, amountCents: amount });
        continue;
      }
      const section = sectionOf(account);
      if (!section) continue;
      const rows = statement[section[0]].accounts;
      rows[account.id] ??= { name: account.name, code: account.code, balance: 0, parentId: account.parentId };
      rows[account.id].balance += section[1] * amount;
    }
  }
  const totals = calculateNetIncome(transactions, accounts, start, end, currency);
  statement.income.total = totals.income;
  statement.cogs.total = totals.cogs;
  statement.expense.total = totals.expense;
  return { ...statement, grossProfit: totals.grossProfit, netIncome: totals.netIncome };
}

export interface PLOrder { by: 'code' | 'name' | 'balance'; dir: 'asc' | 'desc' }

/**
 * Account groups (K-14): the same P&L lines, a group's children indented under their parent with a subtotal under them.
 * No figure here is the report's own total.
 */
export function groupedPlSection(entries: Record<string, PLAccount> | undefined, type: string, order: PLOrder, collapsed: Set<string>) {
  const members = Object.entries(entries || {}).map(([id, account]) => ({
    id, name: account.name, code: account.code, type, parentId: account.parentId, balance: account.balance || 0,
  }));
  const compare = (a: (typeof members)[number], b: (typeof members)[number]) => {
    const difference = order.by === 'balance' ? a.balance - b.balance : (a[order.by] || '').localeCompare(b[order.by] || '');
    return order.dir === 'asc' ? difference : -difference;
  };
  return {
    rows: visibleGroupRows(accountGroupLayout(members, compare), collapsed),
    subtotals: groupSubtotals(members, member => ({ amount: member.balance })),
    // a hierarchy needs one column, so the two-column cards stay for a chart without groups
    grouped: hasAccountGroups(members),
  };
}
