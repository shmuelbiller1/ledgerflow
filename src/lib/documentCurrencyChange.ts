/**
 * Changing the currency of a form that already has amounts (ANY-7, audit of #1570). Amounts are kept in minor units,
 * so the same stored number means something else in another currency: 10000 is $100.00 but ¥10,000. What the person
 * typed is the number they see, so that number stays: $100.00 becomes ¥100.
 *
 * A currency with fewer decimals cannot hold every number ($100.55 shows as ¥101), and a person often only passes
 * through one (typing a customer's name, looking at another vendor). So each change remembers the amount as it was
 * typed, and works from that until the person types another: back in dollars it is $100.55 again, not $101.00.
 */
import { convertMinorUnits } from './currencyMinorUnits';
import { lineAmountCents } from './invoiceLines';

/** Minor units that read as the same number in another currency (nothing is converted at a rate). */
export const sameNumberIn = (minorUnits: number, from: string, to: string): number => (from === to ? minorUnits : convertMinorUnits(minorUnits, 1, from, to));

/** A rate for one currency on this form, and where it came from (metadata.rateUsed). */
export interface KnownRate { rate: number; used?: Record<string, unknown> }

interface KeptAmount {
  /** the amount as typed, and the currency it was typed in */
  amount: number; currency: string;
  /** what the form shows for it now */
  shown: number; shownIn: string;
  /** a line amount that was its quantity × its price */
  byPrice?: boolean;
}
export type KeptAmounts = Readonly<Record<string, KeptAmount>>;

export interface CurrencyChange {
  from: string; to: string;
  /** what the last change remembered */
  kept?: KeptAmounts;
  /** filled with what this change remembers */
  keep?: Record<string, KeptAmount>;
}

function restate(key: string, amount: number, { from, to, kept }: CurrencyChange): KeptAmount {
  const last = kept?.[key];
  // an amount the person has typed over since is the new original
  const typed: Pick<KeptAmount, 'amount' | 'currency' | 'byPrice'> = last && last.shown === amount && last.shownIn === from ? last : { amount, currency: from };
  return { amount: typed.amount, currency: typed.currency, byPrice: typed.byPrice, shown: sameNumberIn(typed.amount, typed.currency, to), shownIn: to };
}

function shownIn(key: string, amount: number, change: CurrencyChange): number {
  const next = restate(key, amount, change);
  if (change.keep) change.keep[key] = next;
  return next.shown;
}

interface CurrencyDocument {
  currency?: string;
  exchangeRate?: number;
  metadata?: Record<string, unknown>;
  discountCents?: number;
  depositCents?: number;
  retainageCents?: number;
}
/** A new document opened in a form that stays mounted starts without the last one's currency and rate. */
export const NO_CURRENCY = { currency: undefined, exchangeRate: 1, metadata: undefined } as const;

const MONEY = ['discountCents', 'depositCents', 'retainageCents'] as const;

/** The document in another currency: its own amounts read the same, and the last currency's rate does not follow it. */
export function documentInCurrency<D extends CurrencyDocument>(document: D, change: CurrencyChange, known?: KnownRate): D {
  const { rateUsed: _last, ...metadata } = document.metadata || {};
  const money = Object.fromEntries(MONEY.flatMap(field => (typeof document[field] === 'number' ? [[field, shownIn(field, document[field], change)]] : [])));
  return {
    ...document, ...money, currency: change.to, exchangeRate: known?.rate ?? 1,
    metadata: { ...metadata, ...(known?.used ? { rateUsed: known.used } : {}) },
  };
}

/** Invoice or bill lines in another currency: their prices and amounts read the same. */
export function linesInCurrency<L extends { id?: string; amountCents: number; rateCents?: number; quantity?: number }>(lines: L[], change: CurrencyChange): L[] {
  return lines.map((line, index) => {
    const id = line.id || `#${index}`;
    if (typeof line.rateCents !== 'number') return { ...line, amountCents: shownIn(`${id}.amount`, line.amountCents, change) };
    const quantity = line.quantity || 0;
    const rateCents = shownIn(`${id}.rate`, line.rateCents, change);
    // an amount that was not quantity × price (a time entry, an imported or rounded line) stays an amount of its own
    const key = `${id}.amount.${quantity}`;
    const amount = restate(key, line.amountCents, change);
    const byPrice = amount.byPrice ?? lineAmountCents(quantity, line.rateCents) === line.amountCents;
    const shown = byPrice ? lineAmountCents(quantity, rateCents) : amount.shown;
    if (change.keep) change.keep[key] = { ...amount, byPrice, shown };
    return { ...line, rateCents, amountCents: shown };
  });
}

/** Journal lines in another currency. */
export function journalLinesInCurrency<L extends { id?: string; debit: number; credit: number; amountCents: number }>(lines: L[], change: CurrencyChange): L[] {
  return lines.map((line, index) => {
    const id = line.id || `#${index}`;
    const debit = shownIn(`${id}.debit`, line.debit || 0, change), credit = shownIn(`${id}.credit`, line.credit || 0, change);
    return { ...line, debit, credit, amountCents: debit > 0 ? debit : -credit };
  });
}

/**
 * Journal lines in another currency that balance if they did. What rounding leaves over is added to the lighter side,
 * one unit a line and the largest lines first, so no line turns negative or changes side.
 */
export function balancedInCurrency<L extends { id?: string; debit: number; credit: number; amountCents: number }>(lines: L[], change: CurrencyChange): L[] {
  const net = (list: L[]) => list.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0);
  const next = journalLinesInCurrency(lines, change);
  const over = net(next);
  if (over === 0 || net(lines) !== 0) return next;
  const side = over > 0 ? 'credit' : 'debit';
  // by what was typed: a small amount can round to 0 and still belongs to its side
  const lighter = next.map((_, i) => i).filter(i => lines[i][side] > 0).sort((i, j) => lines[j][side] - lines[i][side]);
  for (let left = Math.abs(over), k = 0; left > 0; left--, k++) {
    const i = lighter[k % lighter.length];
    const line = { ...next[i], [side]: next[i][side] + 1 };
    next[i] = { ...line, amountCents: line.debit > 0 ? line.debit : -line.credit };
    // the amount as typed is still remembered: only what is shown for it changed
    const key = `${line.id || `#${i}`}.${side}`;
    if (change.keep?.[key]) change.keep[key] = { ...change.keep[key], shown: line[side] };
  }
  return next;
}

/** A document in one of these has no ledger entry (invoicePosting.ts, billPosting.ts): saving it otherwise books it now. */
const NOT_POSTED = new Set(['draft', 'rejected', 'void', 'cancelled']);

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
  const booked = Boolean(saved?.id) && !NOT_POSTED.has(String(saved?.status))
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

/**
 * What the form took away since it was opened, to send with the save: saving merges the metadata into what is stored, so
 * a rate, a code or a list of catalogue lines that is only left out would still be there.
 */
export function takenAway(saved: Record<string, unknown> | undefined, now: { rateUsed?: unknown; catalogueLines?: unknown; priceCode?: unknown }): Record<string, null> {
  return Object.fromEntries((['rateUsed', 'catalogueLines', 'priceCode'] as const).filter(key => saved?.[key] && !now[key]).map(key => [key, null]));
}

/** Whether the form's rate was typed by the person (a suggested one may still be replaced by a newer suggestion). */
export const rateWasTyped = (document: { metadata?: Record<string, unknown> }): boolean =>
  (document.metadata?.rateUsed as { source?: string } | undefined)?.source === 'typed';
