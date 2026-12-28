import { tradeShared } from '../locales/areas/trade-shared';
import { validCustomReportPeriod } from './reportCustomPeriod';
/**
 * Price lists (M-11): a named list of prices for some customers, e.g. "Wholesale": 10% off every
 * item, and 45.00 for the chair. A customer is on at most one list. On an invoice or estimate for
 * that customer, picking an item fills the list's price for it (its own price there, else the item's
 * price less the list's discount, in whole cents); the price can still be changed on the line.
 * CA-21: a list may also hold for every customer, only between two dates, and lower a price from a certain quantity of
 * one item. When several lists fit, the lowest of their prices is filled.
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
  /** CA-21: for every customer, not only those named. Without a currency its percentages hold in any currency. */
  everyone?: true;
  /** CA-21: the first and the last day (of the invoice or estimate) the list holds; none means no limit */
  from?: string;
  until?: string;
  /** CA-21: percent off when a line has at least this many of one item; the highest one reached counts, instead of the list's discount */
  steps?: PriceStep[];
  /** CA-22: only on an invoice that has this code; capital letters, spaces and hyphens make no difference */
  code?: string;
}
export interface PriceStep { quantity: number; discountPercent: number }

export const MAX_PRICE_LISTS = 50;
export const MAX_LIST_PRICES = 2000;
export const MAX_LIST_CUSTOMERS = 5000;
const MAX_LIST_STEPS = 20;
export const PRICE_LIST_ID = /^pl_[a-z0-9]{6,20}$/;
export const PRICE_LIST_CURRENCY = /^[A-Z]{3}$/;

const norm = (s: string) => s.normalize('NFC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();

/** A-48: the currency a list prices in; a list with none prices in the home currency. */
export const listCurrency = (list: Pick<PriceList, 'currency'>, homeCurrency: string): string => list.currency || homeCurrency;

/** A code as it is compared: "spring-10" is SPRING10. */
const plainCode = (code: string | undefined) => (code || '').normalize('NFKC').replace(/[\s-]+/g, '').toLocaleUpperCase('en');

const isDiscount = (d: unknown): d is number => typeof d === 'number' && Number.isFinite(d) && d > 0 && d < 100 && Math.round(d * 100) / 100 === d;

/** Why a list's days or quantities can't be saved, or null. */
function limitsProblem(list: Partial<PriceList>, name: string): string | null {
  if (list.everyone !== undefined && list.everyone !== true) return tradeShared.t('priceLists.chooseItsCustomers', { name });
  const isDay = (day: unknown) => typeof day === 'string' && validCustomReportPeriod({ startDate: day, endDate: day });
  if ((list.from !== undefined && !isDay(list.from)) || (list.until !== undefined && !isDay(list.until)) || (list.from && list.until && list.from > list.until)) return tradeShared.t('priceLists.lastDayNotBeforeFirst', { name });
  if (list.steps === undefined) return null;
  if (!Array.isArray(list.steps) || list.steps.length > MAX_LIST_STEPS) return tradeShared.t('priceLists.quantitiesMost', { name, maxListSteps: MAX_LIST_STEPS });
  const quantities = new Set<number>();
  for (const step of list.steps as Array<Partial<PriceStep> | null>) {
    const quantity = step?.quantity;
    if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0 || quantity > 1e9) return tradeShared.t('priceLists.quantityAbove0', { name });
    if (!isDiscount(step?.discountPercent)) return tradeShared.t('priceLists.discountPercentageAbove0Below', { name });
    if (quantities.has(quantity)) return tradeShared.t('priceLists.quantityTwice', { name, quantity });
    quantities.add(quantity);
  }
  return null;
}

/** Why these lists can't be saved, or null. Ids may be missing (new lists). */
export function priceListsProblem(lists: unknown, homeCurrency: string): string | null {
  if (!Array.isArray(lists)) return tradeShared.t('priceLists.priceListsMustBeList');
  if (lists.length > MAX_PRICE_LISTS) return tradeShared.t('priceLists.priceListsMost', { maxPriceLists: MAX_PRICE_LISTS });
  const names = new Set<string>(), codes = new Set<string>();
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
      if (!isDiscount(list.discountPercent)) return tradeShared.t('priceLists.discountPercentageAbove0Below', { name });
    }
    if (list.prices !== undefined) {
      if (!list.prices || typeof list.prices !== 'object' || Array.isArray(list.prices)) return tradeShared.t('priceLists.itsPricesPairsItemPrice', { name });
      const entries = Object.entries(list.prices);
      if (entries.length > MAX_LIST_PRICES) return tradeShared.t('priceLists.itemPricesMost', { name, maxListPrices: MAX_LIST_PRICES });
      if (entries.some(([item, cents]) => !item || item.length > 200 || typeof cents !== 'number' || !Number.isSafeInteger(cents) || cents < 0)) return tradeShared.t('priceLists.eachItemsPriceAmount0', { name });
    }
    const limits = limitsProblem(list, name);
    if (limits) return limits;
    if (list.code !== undefined) {
      const code = typeof list.code === 'string' && list.code.length <= 40 ? plainCode(list.code) : '';
      if (code.length < 3) return tradeShared.t('priceLists.codeCharacters', { name });
      if (codes.has(code)) return tradeShared.t('priceLists.codeTwice', { name, code });
      codes.add(code);
    }
    if (!list.discountPercent && !list.steps?.length && Object.keys(list.prices || {}).length === 0) return tradeShared.t('priceLists.giveDiscountLeastOneItems', { name });
    if (list.customerIds !== undefined) {
      if (!Array.isArray(list.customerIds) || list.customerIds.length > MAX_LIST_CUSTOMERS || list.customerIds.some(c => typeof c !== 'string' || !c || c.length > 200)) return tradeShared.t('priceLists.chooseItsCustomers', { name });
      // CA-21: a list for some days, for every customer or with a code stands beside the customer's own
      if (list.everyone || list.from || list.until || list.code) continue;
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

/** What a price is asked for: whose it is, in which currency, and the day of the document. */
export interface PriceFor { customerId?: string; currency?: string; home: string; date?: string; code?: string }

/** The lists that hold for this customer on this day. Without a currency of its own a list prices in the home currency (A-48). */
export function listsFor(lists: PriceList[] | undefined, { customerId, currency, home, date, code }: PriceFor): PriceList[] {
  const day = (date || '').slice(0, 10);
  return (lists || []).filter(list => {
    if (list.code && plainCode(list.code) !== plainCode(code)) return false;
    if (!list.everyone && !(customerId && list.customerIds?.includes(customerId))) return false;
    // a list for some days says nothing about a document without a date
    if ((list.from && !(day >= list.from)) || (list.until && !(day && day <= list.until))) return false;
    return listCurrency(list, home) === (currency || home) || Boolean(list.everyone && !list.currency);
  });
}

const less = (cents: number, percent: number) => Math.round((cents || 0) * (100 - percent) / 100);

/**
 * An item's price on a list, for this many of it: its own price there, else its price less the list's discount. A quantity
 * that is reached takes its percentage off the own price, or counts instead of the discount when it is higher.
 * Undefined: the list says nothing about it.
 */
export function listPrice(list: Pick<PriceList, 'prices' | 'discountPercent' | 'steps'>, item: { id: string; unitPriceCents: number }, quantity = 1, inOwnCurrency = true): number | undefined {
  const reached = Math.max(0, ...(list.steps || []).filter(step => quantity >= step.quantity).map(step => step.discountPercent));
  const own = list.prices?.[item.id];
  if (typeof own === 'number') return inOwnCurrency ? less(own, reached) : undefined;
  const percent = Math.max(reached, list.discountPercent || 0);
  return percent ? less(item.unitPriceCents, percent) : undefined;
}

export interface FoundPrice { cents: number; list?: PriceList }
export type PriceFinder = (item: { id: string; unitPriceCents: number }, quantity?: number) => FoundPrice;

/** The price of an item for this customer on this day, and the list it comes from (none: the item's own price). */
export function priceFinder(lists: PriceList[] | undefined, asked: PriceFor): PriceFinder {
  const fitting = listsFor(lists, asked);
  return (item, quantity = 1) => {
    let found: FoundPrice | undefined;
    for (const list of fitting) {
      const cents = listPrice(list, item, quantity, listCurrency(list, asked.home) === (asked.currency || asked.home));
      if (cents !== undefined && (!found || cents < found.cents)) found = { cents, list };
    }
    return found ?? { cents: item.unitPriceCents || 0 };
  };
}

/** What a typed code does on this document: the list it opens, or why it opens none. */
export function codeAnswer(lists: PriceList[] | undefined, asked: PriceFor): { list: PriceList; holds: boolean } | undefined {
  const list = asked.code?.trim() ? lists?.find(one => one.code && plainCode(one.code) === plainCode(asked.code)) : undefined;
  return list && { list, holds: listsFor([list], asked).length > 0 };
}
