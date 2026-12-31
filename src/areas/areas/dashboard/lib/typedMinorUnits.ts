/**
 * MU-01 (review on #1070): typed amount text read in a currency's minor units only when it is a plain
 * non-negative amount with no more decimals than the currency has: whole yen, up to three decimals for dinars.
 * The text is never rounded to fit, so "12.5" yen is refused rather than saved as 13. Kept out of the shared money
 * helpers so only the screens that use it load it.
 */
import { currencyDigits } from './currencyMinorUnits';
import { stockWords } from '../locales/areas/stock-words';

export type TypedMinorUnits = { cents: number; problem?: undefined } | { cents?: undefined; problem: string };

export function typedMinorUnits(text: string, currency?: string | null): TypedMinorUnits {
  const digits = currencyDigits(currency);
  const trimmed = String(text ?? '').trim().replace(',', '.');
  const m = /^(\d+)(?:\.(\d*))?$/.exec(trimmed);
  if (!m) return { problem: digits ? stockWords.t('typedMinorUnits.enterAmountSuchAs1250', { padEnd: '5'.padEnd(digits, '0') }) : stockWords.t('typedMinorUnits.enterAmountSuchAs12502') };
  const fraction = m[2] || '';
  if (fraction.length > digits) {
    // the message names the currency it is talking about; with none given it says so instead of saying dollars
    const code = String(currency || '').trim().toUpperCase();
    if (!digits) return { problem: code ? stockWords.t('typedMinorUnits.amountsWholeNumbers', { code }) : stockWords.t('typedMinorUnits.booksAmountsWholeNumbers') };
    return { problem: code ? stockWords.t('typedMinorUnits.amountsHaveMostDecimalPlaces', { code, digits }) : stockWords.t('typedMinorUnits.booksAmountsHaveMostDecimal', { digits }) };
  }
  const cents = Number(m[1]) * 10 ** digits + (digits ? Number(fraction.padEnd(digits, '0')) : 0);
  return Number.isSafeInteger(cents) ? { cents } : { problem: stockWords.t('typedMinorUnits.amountTooLarge') };
}
