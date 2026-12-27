import { shippingPrice } from '../areas/sales/domain/shippingPrice';
import { convertMinorUnits } from './currencyMinorUnits';
import { lineAmountCents, type ItemPricer } from './invoiceLines';
import { priceFinder, type FoundPrice, type PriceList } from './priceLists';

/** The currency of a document, its rate to the books' currency (0 while it has none), its day, the code on it, and what its lines other than shipping come to. */
export interface DocumentPricing { currency: string; rate: number; date?: string; code?: string; goodsCents?: number }

/**
 * The price of a catalogue item on a document. The catalogue is priced in the books' currency, so on a document in
 * another currency it is worked out at the document's rate, unless the customer has a price list in that currency.
 * While there is no rate the price is 0; it is filled in once there is one (useCataloguePrices.ts).
 */
export function cataloguePriceFinder(lists: PriceList[] | undefined, customerId: string | undefined, home: string, { currency, rate, date, code, goodsCents }: DocumentPricing): (item: Parameters<ItemPricer>[0], quantity?: number) => FoundPrice {
  const find = priceFinder(lists, { customerId, currency, home, date, code });
  return (item, quantity) => {
    const shipping = shippingPrice(item, { currency, home, rate, goodsCents });
    if (shipping?.cents === 0) return { cents: 0 };
    const unitPriceCents = shipping ? shipping.cents : currency === home ? item.unitPriceCents || 0
      : rate > 0 ? convertMinorUnits(item.unitPriceCents || 0, 1 / rate, home, currency) : 0;
    return find({ ...item, unitPriceCents }, quantity);
  };
}

export function cataloguePricer(...asked: Parameters<typeof cataloguePriceFinder>): ItemPricer {
  const find = cataloguePriceFinder(...asked);
  return (item, quantity) => find(item, quantity).cents;
}

/** The line at its catalogue price; unchanged when it has no such item (deleted, or the list is not loaded). */
export function atCataloguePrice<L extends { quantity?: number; rateCents?: number; amountCents: number }>(line: L, item: Parameters<ItemPricer>[0] | undefined, priceOf: ItemPricer): L {
  if (!item) return line;
  const rateCents = priceOf(item, line.quantity);
  return rateCents === line.rateCents ? line : { ...line, rateCents, amountCents: lineAmountCents(line.quantity || 0, rateCents) };
}
