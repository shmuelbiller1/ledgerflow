import { convertMinorUnits } from './currencyMinorUnits';
import { lineAmountCents, type ItemPricer } from './invoiceLines';
import { customerPricer, type PriceList } from './priceLists';

/** The currency of a document, and its rate to the books' currency (0 while it has none). */
export interface DocumentPricing { currency: string; rate: number }

/**
 * The price of a catalogue item on a document. The catalogue is priced in the books' currency, so on a document in
 * another currency it is worked out at the document's rate, unless the customer has a price list in that currency.
 * While there is no rate the price is 0; it is filled in once there is one (useCataloguePrices.ts).
 */
export function cataloguePricer(lists: PriceList[] | undefined, customerId: string | undefined, home: string, { currency, rate }: DocumentPricing): ItemPricer {
  const listed = customerPricer(lists, customerId, currency, home);
  return item => {
    const unitPriceCents = currency === home ? item.unitPriceCents || 0
      : rate > 0 ? convertMinorUnits(item.unitPriceCents || 0, 1 / rate, home, currency) : 0;
    return listed ? listed({ ...item, unitPriceCents }) : unitPriceCents;
  };
}

/** The line at its catalogue price; unchanged when it has no such item (deleted, or the list is not loaded). */
export function atCataloguePrice<L extends { quantity?: number; rateCents?: number; amountCents: number }>(line: L, item: Parameters<ItemPricer>[0] | undefined, priceOf: ItemPricer): L {
  if (!item) return line;
  const rateCents = priceOf(item);
  return rateCents === line.rateCents ? line : { ...line, rateCents, amountCents: lineAmountCents(line.quantity || 0, rateCents) };
}
