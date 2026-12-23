import type { Transaction } from '../types';
import { getAbsoluteTotal, isPostable, isTransactionInDateRange } from './txFilters';
import { normalizeSearchText } from './textNormalization';
import { splitTypedAmount } from './textShape';
import { currencyDigits } from './currencyMinorUnits';

/** The Query screen's filter (the fields of a saved view it uses); browser and server share it. */
export interface EntryQuery {
  searchTerm?: string;
  startDate?: string;
  endDate?: string;
  minAmountCents?: number;
  maxAmountCents?: number;
  accountIds?: string[];
}

/** Whether a posted entry matches the query (date range, any of the accounts, total between the bounds, text). */
export function entryMatches(tx: Transaction, q: EntryQuery, homeCurrency: string | undefined): boolean {
  if (!isPostable(tx)) return false;
  if ((q.startDate || q.endDate) && !isTransactionInDateRange(tx, q.startDate, q.endDate)) return false;
  if (q.accountIds && q.accountIds.length > 0) {
    const ids = (tx.lines || []).map(l => l.accountId);
    if (!q.accountIds.some(id => ids.includes(id))) return false;
  }
  const total = getAbsoluteTotal(tx, homeCurrency);
  if (q.minAmountCents !== undefined && total < q.minAmountCents) return false;
  if (q.maxAmountCents !== undefined && total > q.maxAmountCents) return false;
  if (q.searchTerm) {
    // Hebrew marks and direction controls aside, as everywhere else text is searched (CodeRabbit on #516)
    const term = normalizeSearchText(q.searchTerm);
    const has = (text: string | undefined) => normalizeSearchText(text).includes(term);
    const hit = has(tx.description) || has(tx.payee) || (tx.lines || []).some(l => has(l.accountName) || has(l.description));
    if (!hit) return false;
  }
  return true;
}

/** The most matches the server sends back; `total` still counts them all. */
/** the longest search text the entry query takes (the route refuses longer; QueryView stops the field there) */
export const ENTRY_QUERY_TEXT_MAX = 200;

export const ENTRY_QUERY_LIMIT = 1000;

/**
 * A typed amount ("19.99", "5000000000.004") in cents, from the text itself rather than by multiplying a float by 100,
 * so no float noise reaches the bound: whole cents come back as integers, and any part cent as a half cent
 * (19.994 → 1999.5) for the caller to round toward its bound. Undefined when the text is not a plain amount.
 * MU-01: with a currency, in its own minor units (the bound is compared with an entry's size in the books'
 * currency): "1000" is 1,000 for yen and 1,000,000 fils for dinars; without one, cents.
 */
export function typedAmountCents(text: string, currency?: string | null): number | undefined {
  const m = splitTypedAmount(text);
  if (!m || (!m.whole && !m.fraction)) return undefined;
  const digits = currencyDigits(currency);
  const frac = m.fraction || '';
  const whole = Number(m.whole || '0') * 10 ** digits + (digits ? Number((frac + '0'.repeat(digits)).slice(0, digits)) : 0);
  // a part cent is kept as a half cent, whatever its size: added to a large whole, a tiny fraction would vanish in
  // the float, and only its presence matters to the caller rounding toward its bound (CodeRabbit on #516)
  const rest = /[1-9]/.test(frac.slice(digits)) ? 0.5 : 0;
  // below 2^52 cents (about $45 trillion) a half cent is exact in a float; a larger amount is refused rather than
  // risk losing the part cent (CodeRabbit on #516)
  if (!(whole < 2 ** 52)) return undefined;
  const cents = whole + rest;
  return m.sign ? -cents : cents;
}
