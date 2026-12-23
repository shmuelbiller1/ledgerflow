/**
 * Changing the currency of a form that already has amounts (ANY-7, audit of #1570). Amounts are kept in minor units,
 * so the same stored number means something else in another currency: 10000 is $100.00 but ¥10,000. What the person
 * typed is the number they see, so that number stays: $100.00 becomes ¥100.
 */
import { convertMinorUnits } from './currencyMinorUnits';
import { lineAmountCents } from './invoiceLines';

/** Minor units that read as the same number in another currency (nothing is converted at a rate). */
export const sameNumberIn = (minorUnits: number, from: string, to: string): number => convertMinorUnits(minorUnits, 1, from, to);

/** A rate for one currency on this form, and where it came from (metadata.rateUsed). */
export interface KnownRate { rate: number; used?: Record<string, unknown> }

interface CurrencyDocument {
  currency?: string;
  exchangeRate?: number;
  metadata?: Record<string, unknown>;
  discountCents?: number;
  depositCents?: number;
  retainageCents?: number;
}
const MONEY = ['discountCents', 'depositCents', 'retainageCents'] as const;

/** The document in another currency: its own amounts read the same, and the last currency's rate does not follow it. */
export function documentInCurrency<D extends CurrencyDocument>(document: D, from: string, to: string, known?: KnownRate): D {
  const { rateUsed: _last, ...metadata } = document.metadata || {};
  const money = Object.fromEntries(MONEY.flatMap(field => (typeof document[field] === 'number' ? [[field, sameNumberIn(document[field], from, to)]] : [])));
  return {
    ...document, ...money, currency: to, exchangeRate: known?.rate ?? 1,
    metadata: { ...metadata, ...(known?.used ? { rateUsed: known.used } : {}) },
  };
}

/** An invoice or bill line in another currency: its price and amount read the same. */
export function lineInCurrency<L extends { amountCents: number; rateCents?: number; quantity?: number }>(line: L, from: string, to: string): L {
  if (typeof line.rateCents !== 'number') return { ...line, amountCents: sameNumberIn(line.amountCents, from, to) };
  const rateCents = sameNumberIn(line.rateCents, from, to);
  return { ...line, rateCents, amountCents: lineAmountCents(line.quantity || 0, rateCents) };
}

/** A journal line in another currency. */
export function journalLineInCurrency<L extends { debit: number; credit: number; amountCents: number }>(line: L, from: string, to: string): L {
  const debit = sameNumberIn(line.debit || 0, from, to), credit = sameNumberIn(line.credit || 0, from, to);
  return { ...line, debit, credit, amountCents: debit > 0 ? debit : -credit };
}

/**
 * Whether saving must stop and ask for a rate: a document in another currency with none would be booked one for one.
 * A draft posts nothing yet, and a document already booked keeps the rate it was booked at while that is unchanged.
 */
export function mustAskForRate(input: {
  document: { exchangeRate?: number; metadata?: Record<string, unknown> }; currency: string; home: string; savingAs: string;
  saved?: { id?: string; status?: string; currency?: string; exchangeRate?: number };
}): boolean {
  const { document, currency, home, savingAs, saved } = input;
  if (savingAs === 'draft' || !rateMissing(document, currency, home)) return false;
  const booked = Boolean(saved?.id) && saved?.status !== 'draft'
    && (saved?.currency || home) === currency && (saved?.exchangeRate ?? 1) === (document.exchangeRate ?? 1);
  return !booked;
}

/**
 * Whether a document in another currency still has no rate. A rate of 1 the person typed (or the rate service gave,
 * for a pegged currency) is a rate.
 */
export function rateMissing(document: { exchangeRate?: number; metadata?: Record<string, unknown> }, currency: string, home: string): boolean {
  if (currency === home) return false;
  const rate = Number(document.exchangeRate ?? 1);
  if (rate > 0 && rate !== 1) return false;
  return (document.metadata?.rateUsed as { rate?: number } | undefined)?.rate !== 1;
}
