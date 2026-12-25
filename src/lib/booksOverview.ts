import type { ChartAccount, Transaction } from '../types';
import { addDaysYMD, addToDateISO, dayNumber } from './calendarDate';
import { holdsMoney } from './accountUtils';
import { percentOf } from './percentBar';
import { isExpenseAccount, isPostable, isRevenueAccount, lineAmount, transactionDate } from './txFilters';

export interface BooksOverview {
  incomeCents: number;
  costsCents: number;
  profitCents: number;
  /** profit as a percent of income; null without income */
  marginPercent: number | null;
  cashCents: number;
  /** what costs take over income in a month (a month is 30.4375 days); 0 when income covers the costs */
  monthlyLossCents: number;
  /** months the cash lasts at that loss; null when there is no loss, or no cash */
  cashMonths: number | null;
  /** posted entries looked at, and those whose lines do not add up to zero in the entry's own currency */
  entries: number;
  unbalanced: number;
  /** the last 12 calendar months, oldest first */
  months: { id: string; label: string; income: number; costs: number }[];
}

/**
 * The overview's figures, each one counted from the entries: income and costs of the last `days` days up to today,
 * how long the cash lasts, entries that do not add up. A window longer than the books is counted over the days the
 * books have, so a new business is not shown a loss spread over months before it existed.
 */
export function booksOverview({ transactions, accounts, currency, today, days }: {
  transactions: readonly Transaction[]; accounts: readonly ChartAccount[]; currency: string; today: string; days: number;
}): BooksOverview {
  const accountOf = new Map(accounts.map(a => [a.id, a]));
  const from = addDaysYMD(today, 1 - days);
  const months = Array.from({ length: 12 }, (_, i) => {
    const label = addToDateISO(`${today.slice(0, 7)}-01`, { months: i - 11 }).slice(0, 7);
    return { id: label, label, income: 0, costs: 0 };
  });
  const monthOf = new Map(months.map(m => [m.label, m]));
  let incomeCents = 0, costsCents = 0, entries = 0, unbalanced = 0, firstDay = today;
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    entries++;
    let sum = 0;
    const date = transactionDate(tx);
    if (date && date < firstDay) firstDay = date;
    const month = date <= today ? monthOf.get(date.slice(0, 7)) : undefined;
    const inWindow = date >= from && date <= today;
    for (const line of tx.lines || []) {
      sum += line.amountCents || 0;
      if (!month && !inWindow) continue;
      const account = accountOf.get(line.accountId);
      const income = isRevenueAccount(account);
      if (!income && !isExpenseAccount(account)) continue;
      const amount = lineAmount(line, tx, currency), cents = income ? -amount : amount;
      if (month) month[income ? 'income' : 'costs'] += cents;
      if (inWindow && income) incomeCents += cents;
      else if (inWindow) costsCents += cents;
    }
    if (sum !== 0) unbalanced++;
  }
  const profitCents = incomeCents - costsCents;
  const cashCents = accounts.filter(holdsMoney).reduce((total, a) => total + (a.balanceCents || 0), 0);
  const counted = Math.max(1, dayNumber(today) - dayNumber(firstDay > from ? firstDay : from) + 1);
  const monthlyLossCents = profitCents < 0 ? Math.round(-profitCents / Math.max(1, counted / 30.4375)) : 0;
  return {
    incomeCents, costsCents, profitCents,
    marginPercent: incomeCents > 0 ? Math.round(percentOf(profitCents, incomeCents)) : null,
    cashCents, monthlyLossCents,
    cashMonths: monthlyLossCents > 0 && cashCents > 0 ? cashCents / monthlyLossCents : null,
    entries, unbalanced, months,
  };
}
