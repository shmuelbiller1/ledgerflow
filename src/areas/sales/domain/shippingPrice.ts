/**
 * CA-24: what a shipping method costs on an invoice or a quote. A method is a service in the item list with its own
 * currency and, if wanted, an amount from which it is free (src/lib/shippingMethods.ts). The amount that counts is
 * what the other lines come to, before tax and before a discount on the whole document.
 */
import { convertMinorUnits } from '../../../lib/currencyMinorUnits';
import { findInventoryItem } from '../../../lib/invoiceLines';
import type { InventoryItem } from '../../../types';

interface Priced { unitPriceCents: number; metadata?: Record<string, unknown> }
interface Asked { currency: string; home: string; /** books' currency per one of the document's; 0 while there is none */ rate: number; goodsCents?: number }

export interface ShippingPrice {
  cents: number;
  /** the amount it is free from, in the document's currency; only while that amount is reached */
  freeFromCents?: number;
  /** the method's own currency, when its price cannot be worked out in the document's */
  pricedIn?: string;
}

export const isShippingMethod = (item: { metadata?: Record<string, unknown> } | undefined): boolean =>
  Boolean(item?.metadata?.shippingMethod && typeof item.metadata.shippingMethod === 'object');

/** The price of a shipping method on this document; undefined for any other item. */
export function shippingPrice(item: Priced, { currency, home, rate, goodsCents }: Asked): ShippingPrice | undefined {
  if (!isShippingMethod(item)) return undefined;
  const method = item.metadata?.shippingMethod as { currency?: unknown; freeAboveCents?: unknown };
  const own = String(method.currency || home).trim().toUpperCase();
  const here = (cents: number): number | undefined => {
    if (own === currency) return cents;
    return own === home && rate > 0 ? convertMinorUnits(cents, 1 / rate, home, currency) : undefined;
  };
  const cents = here(item.unitPriceCents || 0);
  if (cents === undefined) return { cents: 0, pricedIn: own };
  const from = typeof method.freeAboveCents === 'number' && method.freeAboveCents > 0 ? here(method.freeAboveCents) : undefined;
  return from !== undefined && goodsCents !== undefined && goodsCents >= from ? { cents: 0, freeFromCents: from } : { cents };
}

type Line = { id?: string; itemId?: string; description?: string; amountCents: number };

/**
 * What the lines other than shipping come to; `except` is a line that is being changed into something else. A line that
 * names its item is that item whatever its text says now: a shipping line with words of its own stays shipping.
 */
export function goodsCentsOf(lines: Line[], items: InventoryItem[], except?: string): number {
  if (!items.some(isShippingMethod)) return 0;
  return lines.reduce((sum, line) => ((except !== undefined && line.id === except) || isShippingMethod(items.find(item => item.id === line.itemId) ?? findInventoryItem(items, line.description || '')) ? sum : sum + line.amountCents), 0);
}
