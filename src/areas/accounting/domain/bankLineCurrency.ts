/**
 * AF-001: compare the parts of a bank-line split with the line in one currency only.
 *
 * A bank line holds its amount in its own currency's smallest unit (for example cents of EUR or whole yen).
 * The split parts are ledger lines in the books' currency. Each part is converted to the line's currency at
 * the bank line's day rate (the rate the codebase already reads for a bank line, books' units for one unit
 * of the line's currency), summed as whole minor units of the line's currency, and compared with the line's
 * own amount. No float is used for money, and a missing or unknown rate is never taken as 1.
 */
import { convertMinorUnits } from '../../../lib/currencyMinorUnits';

export interface BankLineAmount {
  /** The line's amount as the bank shows it, in the smallest unit of its currency (negative is money out). */
  amountCents: number;
  currency: string;
}

export interface BankLinePart {
  /** The part's amount in the smallest unit of its currency (a split part is in the books' currency). */
  amountCents: number;
  currency: string;
}

export type BankLinePartsCheck =
  | { ok: true; lineCurrency: string; lineCents: number; totalLineCents: number; partsLineCents: number[] }
  | { ok: false; code: 'MISSING_RATE'; from: string; to: string; date: string; message: string }
  | { ok: false; code: 'AMOUNT_MISMATCH'; lineCurrency: string; lineCents: number; totalLineCents: number };

const code = (value: string | undefined) => String(value || '').trim().toUpperCase();
const usableRate = (rate: unknown): rate is number => typeof rate === 'number' && Number.isFinite(rate) && rate > 0;

/** The refusal a person reads when the day's rate for a bank line is not known. */
export function missingRateMessage(from: string, to: string, date: string): string {
  return `The exchange rate of ${from} to ${to} on ${date} is missing; set the rate before matching this bank line`;
}

export interface BankLinePartsInput {
  line: BankLineAmount;
  parts: readonly BankLinePart[];
  /** The books' currency, which is the currency the split parts are in. */
  booksCurrency: string;
  /**
   * The bank line's day rate: books' units for one unit of the line's currency, as `dayRateOf`
   * returns for the line's date. Undefined when the rate is missing or unknown.
   */
  lineDayRate?: number;
  /** The bank line's date (YYYY-MM-DD), for the missing-rate refusal. */
  date?: string;
}

/**
 * Sum the parts in the line's currency and compare with the line's own amount.
 * Same currency needs no rate. A foreign part is converted with `lineDayRate` (inverted, because the rate
 * is books per line unit), rounded half away from zero to a whole unit of the line's currency.
 */
export function checkBankLineParts(input: BankLinePartsInput): BankLinePartsCheck {
  const home = code(input.booksCurrency);
  const lineCurrency = code(input.line.currency) || home;
  const lineCents = Math.abs(Number(input.line.amountCents));
  if (!Number.isSafeInteger(lineCents)) throw new RangeError('A bank line amount must be whole minor units');
  const date = input.date ? String(input.date).slice(0, 10) : '';
  const partsLineCents: number[] = [];
  for (const part of input.parts) {
    const amount = Number(part.amountCents);
    if (!Number.isSafeInteger(amount)) throw new RangeError('A split part must be whole minor units');
    const partCurrency = code(part.currency) || home;
    if (partCurrency === lineCurrency) {
      partsLineCents.push(amount);
      continue;
    }
    if (partCurrency === home && usableRate(input.lineDayRate)) {
      // lineDayRate is books' major units per one major unit of the line's currency, so the other way is its inverse
      partsLineCents.push(convertMinorUnits(amount, 1 / input.lineDayRate, home, lineCurrency));
      continue;
    }
    const from = partCurrency === home ? lineCurrency : partCurrency;
    const to = partCurrency === home ? home : lineCurrency;
    return { ok: false, code: 'MISSING_RATE', from, to, date, message: missingRateMessage(from, to, date) };
  }
  let totalLineCents = 0;
  for (const cents of partsLineCents) {
    if (!Number.isSafeInteger(totalLineCents + cents)) throw new RangeError('The split total is too large');
    totalLineCents += cents;
  }
  if (totalLineCents !== lineCents) {
    return { ok: false, code: 'AMOUNT_MISMATCH', lineCurrency, lineCents, totalLineCents };
  }
  return { ok: true, lineCurrency, lineCents, totalLineCents, partsLineCents };
}
