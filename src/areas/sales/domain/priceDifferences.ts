/**
 * A person who picks an item on an invoice gets the price that customer has. An app, or Flo, that sends an invoice types
 * the price itself, so it is told which lines are not at that price: with what it recorded, and in the words a person
 * reads before accepting its draft. Nothing is changed: a price somebody agreed on is still theirs to give.
 */
import { cataloguePriceFinder } from '../../../lib/cataloguePrice';
import { documentCurrency } from '../../../lib/bookCurrency';
import type { PriceList } from '../../../lib/priceLists';
import type { InventoryItem } from '../../../types';
import { goodsCentsOf, shippingPrice } from './shippingPrice';

export interface PriceDifference { line: number; itemId: string; item: string; rateCents: number; usualCents: number; /** the price list the usual price is from; none is the item's own price */ priceList?: string }
interface Line { id?: string; itemId?: string; description?: string; quantity?: number; rateCents?: number; amountCents: number }
interface Invoice { customerId?: unknown; currency?: string | null; exchangeRate?: unknown; date?: unknown; items?: unknown; metadata?: unknown }

/** The items an invoice names, so that only those are read. */
export const itemIdsOf = (invoice: Invoice): string[] =>
  Array.isArray(invoice.items) ? [...new Set((invoice.items as Line[]).map(line => line?.itemId).filter((id): id is string => typeof id === 'string' && id !== ''))] : [];

export function priceDifferences(invoice: Invoice, items: InventoryItem[], lists: PriceList[] | undefined, books: { currency?: unknown }): PriceDifference[] {
  const home = documentCurrency({}, books), currency = documentCurrency(invoice, books);
  const rate = currency === home ? 1 : Number(invoice.exchangeRate) || 0;
  const lines = (Array.isArray(invoice.items) ? invoice.items : []) as Line[];
  const code = (invoice.metadata as { priceCode?: unknown } | undefined)?.priceCode;
  const asked = { currency, rate, goodsCents: goodsCentsOf(lines, items) };
  const find = cataloguePriceFinder(lists, typeof invoice.customerId === 'string' ? invoice.customerId : undefined, home, {
    ...asked,
    ...(typeof invoice.date === 'string' ? { date: invoice.date } : {}), ...(typeof code === 'string' ? { code } : {}),
  });
  return lines.flatMap((line, index) => {
    const item = line?.itemId ? items.find(one => one.id === line.itemId) : undefined;
    const rateCents = line?.rateCents;
    if (!item || rateCents === undefined || !Number.isSafeInteger(rateCents)) return [];
    // a shipping method in a currency this invoice cannot be worked out in
    if (shippingPrice(item, { ...asked, home })?.pricedIn) return [];
    const { cents: usualCents, list } = find(item, line.quantity);
    // Is the usual price known at all? Either a list names it in this currency, or it is worked out from the item's own.
    const named = list?.prices?.[item.id] !== undefined && (list.currency || home) === currency;
    if (!named && !(rate > 0 && item.unitPriceCents > 0)) return [];
    // a price worked out at a rate may be one smallest unit off
    if (Math.abs(rateCents - usualCents) <= (currency === home || list?.currency === currency ? 0 : 1)) return [];
    return [{ line: index + 1, itemId: item.id, item: item.name, rateCents, usualCents, ...(list ? { priceList: list.name } : {}) }];
  });
}
