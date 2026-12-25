import type { Bill, ChartAccount, Transaction } from '../types';
import { resolveAccountRole } from './accountUtils';
import { calculateSafeToSpend } from './algorithms/tax-set-aside';
import { outstandingBaseCents } from './aging';
import { isTransactionInDateRange } from './txFilters';

export interface MoneyToSpendInput {
  accounts: readonly ChartAccount[];
  /** The entries of this fiscal year at least; earlier ones are left out of the profit. */
  transactions: readonly Transaction[];
  bills: readonly Bill[];
  currency: string;
  /** The person's own guess of the tax on profit, in percent. */
  taxRatePercent: number;
  /** An amount the person wants to leave in the bank, in minor units of the books' currency. */
  keepCents: number;
  yearStart: string;
  today: string;
  /** Bills due up to and including this day are money already spoken for. */
  until: string;
}

/** The day a bill is owed: its due date, else its own date, as in the aging report (SF-10). */
export const owedOn = (bill: Pick<Bill, 'dueDate' | 'date'>): string => (bill.dueDate || bill.date || '').slice(0, 10);

/**
 * What can be spent today: the cash in the books, less the tax on this fiscal year's profit so far, the open bills
 * due by a chosen day and an amount to leave in the bank. Every part is read from the books or typed by the person;
 * nothing is assumed for them. A bill in another currency that carries no exchange rate has no amount in the books'
 * currency, so it is returned to be named rather than counted at a rate of one.
 */
export function moneyToSpend(input: MoneyToSpendInput) {
  const { accounts, transactions, bills, currency, taxRatePercent, keepCents, yearStart, today, until } = input;
  const cashCents = accounts.reduce((sum, a) => sum + (resolveAccountRole(a) === 'cash' ? a.balanceCents || 0 : 0), 0);
  const thisYear = transactions.filter(t => isTransactionInDateRange(t, yearStart, today));
  const { netProfitCents: profitCents, estimatedTaxCents: taxCents } = calculateSafeToSpend(thisYear, accounts, { taxRatePercent, homeCurrency: currency });

  const due: Array<{ bill: Bill; cents: number }> = [];
  const withoutRate: Bill[] = [];
  for (const bill of bills) {
    if (owedOn(bill) > until) continue;
    const cents = outstandingBaseCents(bill, 'vendor', currency);
    if (cents <= 0) continue;
    if ((bill.currency || currency) !== currency && !(Number(bill.exchangeRate) > 0)) withoutRate.push(bill);
    else due.push({ bill, cents });
  }
  due.sort((a, b) => owedOn(a.bill).localeCompare(owedOn(b.bill)));
  const billsCents = due.reduce((sum, d) => sum + d.cents, 0);
  const days = Math.max(1, Math.round((Date.parse(until) - Date.parse(today)) / 86_400_000));
  const spendableCents = cashCents - taxCents - billsCents - keepCents;
  return { cashCents, profitCents, taxCents, due, withoutRate, billsCents, days, spendableCents, perDayCents: Math.floor(Math.max(0, spendableCents) / days) };
}
