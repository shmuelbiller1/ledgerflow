/**
 * Exchange rates of a day, read before a save and compared inside it (docs/PLAN.md §20 and §21). A rate that is not there
 * is never read as 1: without it nothing in another currency is recorded alone.
 */
import { minorUnitRate } from './currencyMinorUnits';

/** The books' units for one unit of `currency` on `date`; undefined when nobody could say. */
export type RateOf = (currency: string, date: string) => number | undefined;
export const rateKey = (currency: string, date: string) => `${currency}|${date}`;
/** A rate further than this from the day's own is asked about. */
export const RATE_APART = 0.05;

const usable = (rate: unknown): rate is number => typeof rate === 'number' && Number.isFinite(rate) && rate > 0;

export type RateDoubt = 'noRate' | 'rateApart';
/** Why a document in another currency cannot be paid alone on `payDate`, or null when both of its rates are sound. */
export function rateDoubt(document: { currency: string; date?: string; exchangeRate?: number }, payDate: string, rateOf: RateOf | undefined): RateDoubt | null {
  const onPayDay = rateOf?.(document.currency, payDate);
  const onItsDay = document.date ? rateOf?.(document.currency, document.date.slice(0, 10)) : undefined;
  if (!usable(document.exchangeRate) || !usable(onPayDay) || !usable(onItsDay)) return 'noRate';
  return Math.abs(document.exchangeRate / onItsDay - 1) > RATE_APART ? 'rateApart' : null;
}

/** An amount in the books' currency at the highest of the rates, so that a limit is never passed by the lower one. */
export function highestInBooks(cents: number, currency: string, home: string, rates: Array<number | undefined>): number | null {
  if (currency === home) return Math.abs(cents);
  if (!rates.length || !rates.every(usable)) return null;
  return Math.round(Math.abs(cents) * minorUnitRate(Math.max(...rates as number[]), currency, home));
}
