/** What a person reads before accepting an invoice or a bill somebody else typed: its total against its lines, and its prices. */
import { formatMoney } from '../../../lib/moneyFormat';
import type { TotalDifference } from '../../../lib/documentItemsCheck';
import type { PriceDifference } from './priceDifferences';

export interface DocumentRemarks {
  totalDifference?: TotalDifference | null;
  priceDifferences?: PriceDifference[];
  /** TB-14: the number this document repeats from another live one */
  numberRepeated?: { documentId: string; number: string };
}
const SHOWN_PRICES = 5;

export function remarkLines({ totalDifference: off, priceDifferences = [], numberRepeated }: DocumentRemarks, currency: string): string[] {
  const money = (cents: number) => formatMoney(cents, currency);
  const more = priceDifferences.length - SHOWN_PRICES;
  const lines = priceDifferences.slice(0, SHOWN_PRICES).map(price =>
    `${price.item} is ${money(price.rateCents)} here; ${price.priceList ? `its price on the list ${price.priceList}` : 'its own price'} is ${money(price.usualCents)}.`);
  if (more > 0) lines.push(`${more} more ${more === 1 ? 'line is' : 'lines are'} not at the usual price.`);
  // TB-14: the number is used by a document that still stands: said out loud, and the save goes on
  if (numberRepeated) lines.push(`The number ${numberRepeated.number} is already used by ${numberRepeated.documentId}; two live documents with one number are hard to tell apart.`);
  if (off) {
    const tax = off.taxCents ? `, the tax ${money(off.taxCents)}` : '', discount = off.discountCents ? `, the discount ${money(off.discountCents)}` : '';
    lines.unshift(`The lines are ${money(off.linesCents)}${tax}${discount}, but the total is ${money(off.totalCents)}: a difference of ${money(off.differenceCents)} that nothing explains. It is recorded at the total.`);
  }
  return lines;
}
