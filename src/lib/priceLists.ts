import { tradeShared } from '../locales/areas/trade-shared';
/**
 * Price lists (M-11): a named list of prices for some customers, e.g. "Wholesale": 10% off every
 * item, and 45.00 for the chair. A customer is on at most one list. On an invoice or estimate for
 * that customer, picking an item fills the list's price for it (its own price there, else the item's
 * price less the list's discount, in whole cents); the price can still be changed on the line.
 * Owners and accountants keep the lists (saved by the server on the workspace, `priceLists`).
 */
export interface PriceList {
  id: string;
  name: string;
  /** percent off every item's own price, above 0 and below 100, two decimals at most */
  discountPercent?: number;
  /** item id → its price on this list, in whole cents */
  prices?: Record<string, number>;
  /** the customers on this list */
  customerIds?: string[];
  /**
   * A-48: the currency the list's prices are in (a three-letter code, e.g. "EUR"). None means the
   * workspace's home currency, so every list saved before this field keeps its meaning.
   */
  currency?: string;
}

export const MAX_PRICE_LISTS = 50;
export const MAX_LIST_PRICES = 2000;
export const MAX_LIST_CUSTOMERS = 5000;
export const PRICE_LIST_ID = /^pl_[a-z0-9]{6,20}$/;
export const PRICE_LIST_CURRENCY = /^[A-Z]{3}$/;

const norm = (s: string) => s.normalize('NFC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();

/** A-48: the currency a list prices in; a list with none prices in the home currency. */
export const listCurrency = (list: Pick<PriceList, 'currency'>, homeCurrency: string): string => list.currency || homeCurrency;

/** Why these lists can't be saved, or null. Ids may be missing (new lists). */
export function priceListsProblem(lists: unknown, homeCurrency: string): string | null {
  if (!Array.isArray(lists)) return tradeShared.t('priceLists.priceListsMustBeList');
  if (lists.length > MAX_PRICE_LISTS) return tradeShared.t('priceLists.priceListsMost', { maxPriceLists: MAX_PRICE_LISTS });
  const names = new Set<string>();
  const onList = new Map<string, string>();
  for (const raw of lists) {
    const list = (raw || {}) as Partial<PriceList>;
    const name = typeof list.name === 'string' ? list.name.trim() : '';
    if (name.length < 2 || name.length > 80) return tradeShared.t('priceLists.eachPriceListNeedsName');
    if (names.has(norm(name))) return tradeShared.t('priceLists.listTwice', { name });
    names.add(norm(name));
    if (list.id !== undefined && (typeof list.id !== 'string' || !PRICE_LIST_ID.test(list.id))) return tradeShared.t('priceLists.itsIdNotOneWorkspaces', { name });
    if (list.currency !== undefined && (typeof list.currency !== 'string' || !PRICE_LIST_CURRENCY.test(list.currency))) return tradeShared.t('priceLists.itsCurrencyThreeLetterCode', { name });
    if (list.discountPercent !== undefined) {
      const d = list.discountPercent;
      if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0 || d >= 100 || Math.round(d * 100) / 100 !== d) return tradeShared.t('priceLists.discountPercentageAbove0Below', { name });
    }
    if (list.prices !== undefined) {
      if (!list.prices || typeof list.prices !== 'object' || Array.isArray(list.prices)) return tradeShared.t('priceLists.itsPricesPairsItemPrice', { name });
      const entries = Object.entries(list.prices);
      if (entries.length > MAX_LIST_PRICES) return tradeShared.t('priceLists.itemPricesMost', { name, maxListPrices: MAX_LIST_PRICES });
      if (entries.some(([item, cents]) => !item || item.length > 200 || typeof cents !== 'number' || !Number.isSafeInteger(cents) || cents < 0)) return tradeShared.t('priceLists.eachItemsPriceAmount0', { name });
    }
    if (!list.discountPercent && Object.keys(list.prices || {}).length === 0) return tradeShared.t('priceLists.giveDiscountLeastOneItems', { name });
    if (list.customerIds !== undefined) {
      if (!Array.isArray(list.customerIds) || list.customerIds.length > MAX_LIST_CUSTOMERS || list.customerIds.some(c => typeof c !== 'string' || !c || c.length > 200)) return tradeShared.t('priceLists.chooseItsCustomers', { name });
      // A-48: one list per customer per currency; a customer may have a list in each currency.
      const currency = listCurrency(list, homeCurrency);
      for (const c of list.customerIds) {
        const key = `${currency}\u0000${c}`;
        const other = onList.get(key);
        if (other) return tradeShared.t('priceLists.customerBothCustomerOnePrice', { other, name });
        onList.set(key, name);
      }
    }
  }
  return null;
}

/**
 * The list a customer is on, if any. A-48: for an invoice in `currency` (default: the home
 * currency), the list in that currency; a customer can be on one list per currency.
 */
export const listForCustomer = (lists: PriceList[] | undefined, customerId: string | undefined, currency: string | undefined, homeCurrency: string) => {
  if (!customerId) return undefined;
  const want = currency || homeCurrency;
  return (lists || []).find(l => (l.customerIds || []).includes(customerId) && listCurrency(l, homeCurrency) === want);
};

/** An item's price on a list: its own price there, else its price less the list's discount. */
export function listPrice(list: Pick<PriceList, 'prices' | 'discountPercent'>, item: { id: string; unitPriceCents: number }): number {
  const own = list.prices?.[item.id];
  if (typeof own === 'number') return own;
  if (list.discountPercent) return Math.round((item.unitPriceCents || 0) * (100 - list.discountPercent) / 100);
  return item.unitPriceCents || 0;
}

/** For a customer: the price of an item for them (undefined: the item's own price applies). */
export function customerPricer(lists: PriceList[] | undefined, customerId: string | undefined, currency: string | undefined, homeCurrency: string): ((item: { id: string; unitPriceCents: number }) => number) | undefined {
  const list = listForCustomer(lists, customerId, currency, homeCurrency);
  return list ? item => listPrice(list, item) : undefined;
}
