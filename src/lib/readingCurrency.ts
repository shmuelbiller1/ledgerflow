import { runCommand } from './runCommand';
import { convertMinorUnits } from './currencyMinorUnits';
import { formatCurrency } from './moneyFormat';
import { keepRate } from './rateFormat';

/**
 * Reading a report in another currency (ANY-9). Only what is printed on the screen changes: every amount in the books'
 * currency is multiplied by one rate, that of the report's last day. One rate for the whole report keeps shares and
 * comparisons as they are in the books. Nothing is stored, and a missing rate is asked for, never guessed.
 */

export type ReportMoney = (cents: number | undefined | null, currency: string | null | undefined) => string;

/** The reports whose figures are all in the books' currency and can be read in another one. */
export const READABLE_REPORTS: ReadonlySet<string> = new Set([
  'pnl', 'balance-sheet', 'cash-flow', 'trial-balance', 'by-label', 'balance-sheet-by-label', 'label-value',
  'expense-by-category', 'income-by-source', 'top-expenses-income', 'monthly-averages', 'account-balances-as-of',
]);

/** Prints the books' amounts in `to`; an amount that already is in another currency stays in its own. */
export function readingFormatter(home: string, to: string, rate: number): ReportMoney {
  return (cents, currency) => (currency || home) === home
    ? formatCurrency(convertMinorUnits(Number(cents) || 0, rate, home, to), to)
    : formatCurrency(cents, currency);
}

/** A rate as typed: a number above zero, or null. */
export function typedRate(text: string): number | null {
  const rate = Number(text.trim());
  return text.trim() && Number.isFinite(rate) && rate > 0 ? keepRate(rate) : null;
}

/** The day whose rate a report is read at: its last day, or today when that is still to come. */
export const rateDay = (asOf: string | undefined, today: string): string => (asOf && asOf < today ? asOf : today);

/** 1 `home` in `to` on a day, or null when the rate service has none. */
export async function fetchReadingRate(home: string, to: string, day: string, today: string): Promise<number | null> {
  try {
    const query = new URLSearchParams({ ...(day === today ? {} : { date: day }), source: home, currencies: to });
    const data = await runCommand<{ quotes?: Record<string, number> }>({ path: `/api/v1/currency/${day === today ? 'live' : 'historical'}?${query}` });
    const rate = Number(data?.quotes?.[`${home}${to}`]);
    return Number.isFinite(rate) && rate > 0 ? keepRate(rate) : null;
  } catch {
    return null;
  }
}
