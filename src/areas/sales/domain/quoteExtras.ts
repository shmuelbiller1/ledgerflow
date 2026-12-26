/**
 * CC-03: a quote with a letter and optional extras. The extras are lines of their own beside the quote's lines and never
 * part of its total; the ones the customer takes become ordinary lines when the quote is accepted, so the order, its
 * invoices and every report read them like the other lines.
 */
import { fnv64 } from '../../../lib/stockInvariants';
import type { Estimate } from '../../../types';

type Line = Estimate['lines'][number];
type Quote = { lines?: unknown; optionalLines?: unknown; amountCents?: unknown };

export const MAX_EXTRAS = 50;

const linesIn = (value: unknown): Line[] => (Array.isArray(value) ? value as Line[] : []);

/** The extras a quote offers, each with the name it is chosen by: its place in the list and what stands there,
 * so that another line put in the same place is not taken for it. */
export const extrasOf = (quote: Quote): Array<Line & { key: string }> =>
  linesIn(quote.optionalLines).map((line, i) => ({ ...line, key: `extra-${i + 1}-${fnv64(`${line.description}|${line.quantity}|${line.amountCents}`)}` }));

export const extrasCents = (quote: Quote): number => extrasOf(quote).reduce((sum, line) => sum + (Number(line.amountCents) || 0), 0);

/** The quote with the chosen extras among its lines and in its total; null when one of them is not offered (any more).
 * `extra-1` alone, as an outside program may send it, is the first one whatever it says. */
export function withExtras(quote: Quote, chosen: string[]): { lines: Line[]; optionalLines: Line[]; amountCents: number } | null {
  const offered = extrasOf(quote);
  const wanted = new Set(chosen.map(key => (/^extra-\d+$/.test(key) ? offered.find(line => line.key.startsWith(`${key}-`))?.key ?? key : key)));
  if ([...wanted].some(key => !offered.some(line => line.key === key))) return null;
  const pick = (taken: boolean) => offered.filter(line => wanted.has(line.key) === taken).map(({ key: _key, ...line }) => line);
  const taken = pick(true);
  return {
    lines: [...linesIn(quote.lines), ...taken],
    optionalLines: pick(false),
    amountCents: (Number(quote.amountCents) || 0) + taken.reduce((sum, line) => sum + (Number(line.amountCents) || 0), 0),
  };
}
